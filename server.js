// Wesh : serveur sans dépendance (Node 18+).
// - Catalogue réel via l'API publique AniList (affiches, résumés, liens officiels).
// - Comptes (pseudo + mot de passe), sessions par cookie, forfaits gratuit et premium.
// - Temps réel (chat, minuteur partagé) via Server-Sent Events + requêtes POST.
// Les comptes et la communauté sont enregistrés dans DATA_DIR/db.json.
const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { promisify } = require('util');
const scrypt = promisify(crypto.scrypt);
const { createStore } = require('./store');
const schema = require('./catalog-schema');
const sync = require('./catalog-sync');

const PORT = process.env.PORT || 3000;
const ANILIST_URL = process.env.ANILIST_URL || 'https://graphql.anilist.co';
const DATA_DIR = process.env.DATA_DIR || path.join(__dirname, 'data');
// Pseudos administrateurs, séparés par des virgules. Sans valeur, le premier compte créé est administrateur.
// Code de secours du propriétaire : défini par toi dans Render (WESH_RECOVERY_CODE, 16 caractères ou plus).
// Il permet de redonner un mot de passe à un compte administrateur. Retire la variable une fois le problème réglé.
const RECOVERY_CODE = String(process.env.WESH_RECOVERY_CODE || '');
const RECOVERY_ON = RECOVERY_CODE.length >= 16;
const ADMINS = new Set(String(process.env.WESH_ADMINS || '').split(',').map((s) => s.trim().toLowerCase()).filter(Boolean));

const MIME = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8', '.svg': 'image/svg+xml', '.webmanifest': 'application/manifest+json'
};

const CHANNELS = ['general', 'spoilers', 'theories'];
const GENRES = ['Action', 'Adventure', 'Comedy', 'Drama', 'Fantasy', 'Horror', 'Mahou Shoujo', 'Mecha', 'Music', 'Mystery', 'Psychological', 'Romance', 'Sci-Fi', 'Slice of Life', 'Sports', 'Supernatural', 'Thriller'];
const MAX_HISTORY = 100;
const DAY = 86400000;
const SESSION_MS = 30 * DAY;

// Forfaits : null = illimité.
const LIMITS = {
  free: { roomsPerWeek: 3, roomViewers: 5, favorites: 20 },
  premium: { roomsPerWeek: null, roomViewers: 50, favorites: 500 }
};

// ---------- Base de données ----------
// Par défaut : fichier JSON dans DATA_DIR. Sur un hébergement gratuit dont le disque est effacé,
// renseigne UPSTASH_REDIS_REST_URL et UPSTASH_REDIS_REST_TOKEN : les données vont alors dans une base externe.
const REDIS_URL = process.env.UPSTASH_REDIS_REST_URL || '';
const REDIS_TOKEN = process.env.UPSTASH_REDIS_REST_TOKEN || '';
const USE_REDIS = !!(REDIS_URL && REDIS_TOKEN);
const REDIS_KEY = 'wesh_db';

async function redis(command) {
  const res = await fetch(REDIS_URL, {
    method: 'POST', headers: { Authorization: 'Bearer ' + REDIS_TOKEN, 'Content-Type': 'application/json' },
    body: JSON.stringify(command), signal: AbortSignal.timeout(8000)
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok || data.error) throw new Error(data.error || 'HTTP ' + res.status);
  return data.result;
}

let db = { users: {}, names: {}, sessions: {}, requests: [], channels: { general: [], spoilers: [], theories: [] } };

let rawDbAtLoad = null;
async function loadDb() {
  let raw = null;
  if (USE_REDIS) {
    // On refuse de démarrer si la base est injoignable : repartir de zéro écraserait les comptes.
    let lastErr;
    for (let i = 0; i < 4; i++) {
      try { raw = await redis(['GET', REDIS_KEY]); lastErr = null; break; }
      catch (e) { lastErr = e; await new Promise((r) => setTimeout(r, 1500)); }
    }
    if (lastErr) throw new Error('Base de données injoignable : ' + lastErr.message);
  } else {
    try { fs.mkdirSync(DATA_DIR, { recursive: true }); raw = fs.readFileSync(path.join(DATA_DIR, 'db.json'), 'utf8'); } catch (e) { /* première exécution */ }
  }
  rawDbAtLoad = raw;
  if (raw) db = Object.assign(db, JSON.parse(raw));
  CHANNELS.forEach((c) => { if (!Array.isArray(db.channels[c])) db.channels[c] = []; });
}

// ---------- Catalogue indépendant (étape 1 : stockage, sauvegarde, restauration) ----------
const catalog = createStore({ dir: DATA_DIR, redisUrl: REDIS_URL, redisToken: REDIS_TOKEN });

// Filet de sécurité : copie unique de la base des comptes telle qu'elle était avant l'arrivée du catalogue.
async function keepPreCatalogCopy() {
  if (!rawDbAtLoad) return;
  try {
    if (USE_REDIS) await redis(['SET', 'wesh_db_pre_v1', rawDbAtLoad, 'NX']);
    else { const f = path.join(DATA_DIR, 'db.pre-v1.json'); if (!fs.existsSync(f)) fs.writeFileSync(f, rawDbAtLoad); }
  } catch (e) { console.error('Copie de sécurité impossible :', e.message); }
}

const BACKUP_FORMAT = 'wesh-backup';
// La sauvegarde ne contient jamais les sessions. « all » contient les comptes (mots de passe hachés) : à garder privée.
function makeBackup(scope) {
  const b = { format: BACKUP_FORMAT, version: 1, schemaVersion: schema.SCHEMA_VERSION, createdAt: Date.now(), scope, catalog: catalog.exportCatalog() };
  if (scope === 'all') b.app = JSON.parse(JSON.stringify({ users: db.users, names: db.names, requests: db.requests, channels: db.channels }));
  return b;
}
const isObj = (v) => v && typeof v === 'object' && !Array.isArray(v);
function validateBackup(b) {
  if (!isObj(b) || b.format !== BACKUP_FORMAT) throw new Error("Ce fichier n'est pas une sauvegarde Wesh");
  if (!(b.version >= 1) || !(b.schemaVersion >= 1) || b.schemaVersion > schema.SCHEMA_VERSION) throw new Error('Version de sauvegarde non prise en charge');
  if (b.scope !== 'catalog' && b.scope !== 'all') throw new Error('Type de sauvegarde inconnu');
  const cat = b.catalog;
  if (!isObj(cat)) throw new Error('Catalogue absent');
  schema.COLLECTIONS.forEach((c) => { if (cat[c] !== undefined && !isObj(cat[c])) throw new Error('Collection invalide : ' + c); });
  const get = (c) => (isObj(cat[c]) ? cat[c] : {});
  try {
    Object.entries(get('providers')).forEach(([id, p]) => { if (schema.normalizeProvider(p).id !== id) throw new Error('identifiant ' + id); });
    Object.entries(get('series')).forEach(([id, x]) => { if (!isObj(x) || x.id !== id) throw new Error('série ' + id); });
    Object.entries(get('entries')).forEach(([id, x]) => { if (!isObj(x) || schema.normalizeEntry(x).id !== id) throw new Error('entrée ' + id); });
    Object.entries(get('episodes')).forEach(([id, x]) => { if (!isObj(x) || schema.normalizeEpisode(x).id !== id) throw new Error('épisode ' + id); });
    Object.entries(get('sources')).forEach(([id, x]) => { if (!isObj(x) || schema.normalizeSource(x, null, get('providers')).id !== id) throw new Error('source ' + id); });
  } catch (e) { throw new Error('Sauvegarde invalide (' + e.message + ')'); }
  if (b.scope === 'all') {
    const a = b.app;
    if (!isObj(a) || !isObj(a.users) || !isObj(a.names) || !Array.isArray(a.requests) || !isObj(a.channels)) throw new Error('Comptes absents ou invalides');
    for (const [id, u] of Object.entries(a.users)) {
      if (!isObj(u) || u.id !== id || !USERNAME_RE.test(String(u.username || '')) || typeof u.salt !== 'string' || typeof u.hash !== 'string' || !Array.isArray(u.favorites) || !Array.isArray(u.roomsCreated)) throw new Error('compte invalide : ' + id);
      if (a.names[u.username.toLowerCase()] !== id) throw new Error('index des pseudos incohérent : ' + u.username);
    }
    for (const id of Object.values(a.names)) if (!a.users[id]) throw new Error('index des pseudos incohérent');
  }
  const counts = {}; schema.COLLECTIONS.forEach((c) => { counts[c] = Object.keys(get(c)).length; });
  if (b.scope === 'all') counts.users = Object.keys(b.app.users).length;
  return { scope: b.scope, createdAt: b.createdAt, counts };
}
let lastSnapshotAt = null;
async function writeSnapshot() {
  const text = JSON.stringify(makeBackup('all'));
  if (USE_REDIS) await redis(['SET', 'wesh_snapshot_prev', text]);
  else { const f = path.join(DATA_DIR, 'snapshot-prev.json'); fs.writeFileSync(f + '.tmp', text); fs.renameSync(f + '.tmp', f); }
  lastSnapshotAt = Date.now();
}
async function readSnapshot() {
  let raw = null;
  if (USE_REDIS) raw = await redis(['GET', 'wesh_snapshot_prev']);
  else { try { raw = fs.readFileSync(path.join(DATA_DIR, 'snapshot-prev.json'), 'utf8'); } catch (e) { /* aucun */ } }
  return raw ? JSON.parse(raw) : null;
}
async function applyBackup(b) {
  await catalog.replaceCatalog(b.catalog);
  await catalog.migrate();
  if (b.scope === 'all') {
    db.users = b.app.users; db.names = b.app.names; db.requests = b.app.requests;
    CHANNELS.forEach((c) => { db.channels[c] = Array.isArray(b.app.channels[c]) ? b.app.channels[c] : []; });
    for (const k of Object.keys(db.sessions)) if (!db.users[db.sessions[k].uid]) delete db.sessions[k];
    clearTimeout(saveTimer); saveTimer = null;
    await persist();
  }
}

let saveTimer = null;
async function persist() {
  const data = JSON.stringify(db);
  try {
    if (USE_REDIS) await redis(['SET', REDIS_KEY, data]);
    else {
      const file = path.join(DATA_DIR, 'db.json');
      fs.writeFileSync(file + '.tmp', data); fs.renameSync(file + '.tmp', file);
    }
  } catch (e) { console.error('Sauvegarde impossible :', e.message); }
}
function save() {
  if (saveTimer) return;
  saveTimer = setTimeout(() => { saveTimer = null; persist(); }, USE_REDIS ? 2000 : 300);
}
async function shutdown() {
  clearTimeout(saveTimer); saveTimer = null;
  await persist();
  try { await catalog.flush(); } catch (e) { /* déjà signalé */ }
  process.exit(0);
}
process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);

// ---------- Comptes ----------
const sha = (s) => crypto.createHash('sha256').update(String(s)).digest('hex');
const USERNAME_RE = /^[\p{L}\p{N}_.-]{3,20}$/u;

async function hashPassword(pw, saltHex) {
  const salt = saltHex ? Buffer.from(saltHex, 'hex') : crypto.randomBytes(16);
  const key = await scrypt(pw, salt, 64);
  return { salt: salt.toString('hex'), hash: key.toString('hex') };
}
async function checkPassword(user, pw) {
  const { hash } = await hashPassword(pw, user.salt);
  const a = Buffer.from(hash, 'hex'), b = Buffer.from(user.hash, 'hex');
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}
function isPremium(u) { return isAdmin(u) || (u.plan === 'premium' && (!u.premiumUntil || u.premiumUntil > Date.now())); }
function planOf(u) { return isPremium(u) ? 'premium' : 'free'; }
function isAdmin(u) { return ADMINS.size ? ADMINS.has(u.username.toLowerCase()) : u.founder === true; }
function publicUser(u) {
  const plan = planOf(u);
  const weekAgo = Date.now() - 7 * DAY;
  return {
    id: u.id, username: u.username, bio: u.bio || '', plan, premiumUntil: plan === 'premium' && !isAdmin(u) ? u.premiumUntil || null : null,
    isAdmin: isAdmin(u), favorites: u.favorites.length, limits: LIMITS[plan], mustChange: u.mustChange === true,
    roomsThisWeek: u.roomsCreated.filter((t) => t > weekAgo).length, createdAt: u.createdAt
  };
}
const TEMP_ALPHABET = 'abcdefghjkmnpqrstuvwxyz23456789';
function tempPassword() { let o = ''; for (let i = 0; i < 10; i++) o += TEMP_ALPHABET[crypto.randomInt(TEMP_ALPHABET.length)]; return o; }
function revokeSessions(uid, keepHash) { for (const k of Object.keys(db.sessions)) if (db.sessions[k].uid === uid && k !== keepHash) delete db.sessions[k]; }
async function setPassword(user, pw) { const { salt, hash } = await hashPassword(pw); user.salt = salt; user.hash = hash; delete user.mustChange; }
function userByName(name) { const id = db.names[String(name).toLowerCase()]; return id ? db.users[id] : null; }

function cookies(req) {
  const out = {};
  String(req.headers.cookie || '').split(';').forEach((p) => {
    const i = p.indexOf('=');
    if (i > 0) { try { out[p.slice(0, i).trim()] = decodeURIComponent(p.slice(i + 1).trim()); } catch (e) { /* ignoré */ } }
  });
  return out;
}
function currentUser(req) {
  const token = cookies(req).wesh;
  if (!token) return null;
  const s = db.sessions[sha(token)];
  if (!s || s.exp < Date.now()) return null;
  return db.users[s.uid] || null;
}
function cookieHeader(req, token, maxAge) {
  const secure = req.headers['x-forwarded-proto'] === 'https' || req.socket.encrypted ? '; Secure' : '';
  return 'wesh=' + (token || '') + '; HttpOnly; SameSite=Lax; Path=/; Max-Age=' + maxAge + secure;
}
function startSession(req, res, user) {
  const token = crypto.randomBytes(32).toString('hex');
  db.sessions[sha(token)] = { uid: user.id, exp: Date.now() + SESSION_MS };
  save();
  return cookieHeader(req, token, SESSION_MS / 1000);
}

// ---------- Limites de débit ----------
const buckets = new Map();
function allow(key, max, ms) {
  const now = Date.now();
  const arr = (buckets.get(key) || []).filter((t) => now - t < ms);
  if (arr.length >= max) { buckets.set(key, arr); return false; }
  arr.push(now); buckets.set(key, arr);
  return true;
}
setInterval(() => {
  const now = Date.now();
  for (const [k, arr] of buckets) { if (!arr.length || now - arr[arr.length - 1] > 3600000) buckets.delete(k); }
  for (const [k, s] of Object.entries(db.sessions)) if (s.exp < now) delete db.sessions[k];
}, 600000).unref();
function ipOf(req) {
  const f = req.headers['x-forwarded-for'];
  return (f ? String(f).split(',')[0].trim() : req.socket.remoteAddress) || '?';
}

// ---------- Catalogue AniList ----------
const cache = new Map();
const CACHE_MS = 10 * 60 * 1000;

async function anilist(query, variables) {
  const key = JSON.stringify([query, variables]);
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < CACHE_MS) return hit.data;
  let res;
  try {
    res = await fetch(ANILIST_URL, {
      method: 'POST', headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify({ query, variables }), signal: AbortSignal.timeout(8000)
    });
  } catch (e) { const err = new Error('Catalogue indisponible pour le moment'); err.status = 502; throw err; }
  const body = await res.json().catch(() => null);
  if (!res.ok || !body || body.errors || !body.data) {
    const err = new Error(res.status === 404 ? 'Animé introuvable' : 'Catalogue indisponible pour le moment');
    err.status = res.status === 404 ? 404 : 502;
    throw err;
  }
  cache.set(key, { at: Date.now(), data: body.data });
  if (cache.size > 500) cache.delete(cache.keys().next().value);
  return body.data;
}
function cleanText(s) {
  return String(s || '').replace(/<br\s*\/?>/gi, '\n').replace(/<[^>]+>/g, '')
    .replace(/&quot;/g, '"').replace(/&#0?39;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&')
    .replace(/\n{3,}/g, '\n\n').trim();
}
function titleOf(m) { const t = m.title || {}; return t.english || t.romaji || t.native || 'Sans titre'; }
function catalogTitle(id, fallback) {
  const e = catalog.get('entries', 'al-' + id);
  return e ? sync.effectiveView(e).title : fallback;
}
function toCard(m) {
  const kind = sync.kindOf(m.format);
  return {
    id: m.id, title: catalogTitle(m.id, titleOf(m)), kind, kindLabel: sync.kindLabel(kind), cover: (m.coverImage && m.coverImage.large) || null, color: (m.coverImage && m.coverImage.color) || null,
    episodes: m.episodes || null, score: m.averageScore || null, year: m.seasonYear || null, genres: m.genres || [], format: m.format || null, status: m.status || null
  };
}
function toDetail(m) {
  const links = []; const seen = new Set();
  (m.externalLinks || []).forEach((l) => {
    if (l.type !== 'STREAMING' || !/^https:\/\//i.test(l.url || '')) return;
    const k = l.site + '|' + l.url;
    if (seen.has(k)) return;
    seen.add(k); links.push({ site: l.site, url: l.url, language: l.language || null });
  });
  links.sort((a, b) => (/youtube/i.test(a.site) ? 1 : 0) - (/youtube/i.test(b.site) ? 1 : 0));
  const ORDER = { PREQUEL: 0, PARENT: 1, SEQUEL: 2, SIDE_STORY: 3, SPIN_OFF: 4, ALTERNATIVE: 5, SUMMARY: 6 };
  const related = ((m.relations && m.relations.edges) || [])
    .filter((e) => e.node && e.node.type === 'ANIME' && e.relationType in ORDER)
    .sort((a, b) => ORDER[a.relationType] - ORDER[b.relationType] || (a.node.seasonYear || 0) - (b.node.seasonYear || 0))
    .slice(0, 20)
    .map((e) => ({ id: e.node.id, title: catalogTitle(e.node.id, titleOf(e.node)), year: e.node.seasonYear || null, format: e.node.format || null, kind: sync.kindOf(e.node.format), kindLabel: sync.kindLabel(sync.kindOf(e.node.format)), relation: e.relationType }));
  const total = m.episodes || (m.nextAiringEpisode ? m.nextAiringEpisode.episode - 1 : 0) || (m.streamingEpisodes || []).length || 0;
  return Object.assign(toCard(m), {
    romaji: (m.title && m.title.romaji) || null, native: (m.title && m.title.native) || null, banner: m.bannerImage || null,
    cover: (m.coverImage && (m.coverImage.extraLarge || m.coverImage.large)) || null, description: cleanText(m.description),
    duration: m.duration || null, season: m.season || null,
    studio: m.studios && m.studios.nodes && m.studios.nodes[0] ? m.studios.nodes[0].name : null,
    totalEpisodes: total,
    nextEpisode: m.nextAiringEpisode ? { episode: m.nextAiringEpisode.episode, airingAt: m.nextAiringEpisode.airingAt } : null,
    watch: links,
    related
  });
}
const LIST_QUERY = `query ($page: Int, $perPage: Int, $search: String, $genre: String, $sort: [MediaSort]) {
  Page(page: $page, perPage: $perPage) {
    pageInfo { hasNextPage currentPage }
    media(type: ANIME, search: $search, genre: $genre, sort: $sort, isAdult: false) {
      id title { romaji english native } coverImage { large color } episodes averageScore seasonYear genres format status
    }
  }
}`;
const DETAIL_QUERY = `query ($id: Int) {
  Media(id: $id, type: ANIME) {
    id title { romaji english native } coverImage { large extraLarge color } bannerImage description(asHtml: false)
    episodes duration averageScore seasonYear season genres format status synonyms
    studios(isMain: true) { nodes { name } }
    nextAiringEpisode { episode airingAt }
    externalLinks { site url type language }
    streamingEpisodes { title }
    relations { edges { relationType node { id type format seasonYear title { romaji english native } } } }
  }
}`;
async function listAnime(url) {
  const search = String(url.searchParams.get('search') || '').trim().slice(0, 80);
  const genre = url.searchParams.get('genre') || '';
  const page = Math.min(50, Math.max(1, parseInt(url.searchParams.get('page'), 10) || 1));
  const vars = { page, perPage: 24, sort: [search ? 'SEARCH_MATCH' : 'POPULARITY_DESC'] };
  if (search) vars.search = search;
  const useGenre = GENRES.includes(genre);
  if (useGenre) vars.genre = genre;
  // Recherche dans notre propre catalogue d'abord (titres français corrigés, synonymes), sans accents.
  const local = search && page === 1 && !useGenre ? sync.searchLocal(catalog, search, 8).map(sync.localCard) : [];
  let data;
  try { data = await anilist(LIST_QUERY, vars); }
  catch (e) { if (local.length) return { page: 1, hasNext: false, items: local }; throw e; }
  const ids = new Set(local.map((c) => c.id));
  const items = local.concat(data.Page.media.filter((m) => !ids.has(m.id)).map(toCard));
  return { page: data.Page.pageInfo.currentPage, hasNext: !!data.Page.pageInfo.hasNextPage, items };
}
async function getAnime(id) {
  const m = (await anilist(DETAIL_QUERY, { id })).Media;
  const d = toDetail(m);
  const relIds = ((m.relations && m.relations.edges) || []).filter((e) => e.node && e.node.type === 'ANIME').map((e) => e.node.id);
  let entry = null;
  try { entry = sync.upsertFromMedia(catalog, m, relIds); } catch (e) { console.error('Fiche du catalogue non enregistrée :', e.message); }
  const announced = Number.isInteger(m.episodes) ? m.episodes : null;
  d.kind = sync.kindOf(m.format); d.kindLabel = sync.kindLabel(d.kind);
  d.titles = { en: (m.title && m.title.english) || null, romaji: (m.title && m.title.romaji) || null, ja: (m.title && m.title.native) || null };
  d.episodesInfo = { announced, verifiedCount: 0, unverifiedCount: announced, episodes: [], sourceCount: 0 };
  d.catalog = { stored: !!entry, seriesId: entry ? entry.seriesId : null, manualFields: [] };
  if (entry) {
    const v = sync.effectiveView(entry);
    d.title = v.title; d.titles = Object.assign({ en: null, romaji: null, ja: null }, v.titles); d.native = v.titles.ja || null; d.romaji = v.titles.romaji || null;
    if (v.description) d.description = v.description;
    ['cover', 'banner', 'genres', 'year', 'duration'].forEach((k) => { if (v.manualFields.includes(k) && v[k] != null) d[k] = v[k]; });
    d.episodesInfo = sync.episodesView(catalog, entry);
    d.seasonNumber = entry.seasonNumber;
    // Les fiches rangées dans la même série (même rattachées à la main) s'ajoutent aux relations d'AniList.
    const known = new Set(d.related.map((r) => r.id));
    sync.seriesMembers(catalog, entry).forEach((mbr) => { if (!known.has(mbr.id)) d.related.push({ id: mbr.id, title: mbr.title, year: mbr.year, format: null, kind: mbr.kind, kindLabel: mbr.kindLabel, relation: 'LINKED' }); });
    d.related.forEach((r) => { const e = catalog.get('entries', 'al-' + r.id); if (e && e.seasonNumber != null) r.seasonNumber = e.seasonNumber; });
    d.catalog = { stored: true, seriesId: entry.seriesId, manualFields: v.manualFields };
  }
  return d;
}

// ---------- Salons ----------
const clients = new Set(); // { res, room, uid, name }
const rooms = new Map();   // id -> { id, animeId, ep, ownerId, cap, playing, position, at, chat, emptySince }

function parseRoomId(id) {
  const m = /^(\d{1,7})-(\d{1,5})$/.exec(String(id));
  if (!m || Number(m[1]) < 1 || Number(m[2]) < 1) return null;
  return { animeId: Number(m[1]), ep: Number(m[2]) };
}
function currentPosition(r) { return r.position + (r.playing ? (Date.now() - r.at) / 1000 : 0); }
function playbackPayload(r, by) { return { room: r.id, playing: r.playing, position: currentPosition(r), by: by || null }; }
function viewersOf(roomId) { return [...new Set([...clients].filter((c) => c.room === roomId).map((c) => c.name))]; }
function inRoom(uid, roomId) { return [...clients].some((c) => c.uid === uid && c.room === roomId); }
function sse(res, event, data) { res.write('event: ' + event + '\ndata: ' + JSON.stringify(data) + '\n\n'); }
function broadcast(filter, event, data) { for (const c of clients) if (filter(c)) sse(c.res, event, data); }
function sendPresence(roomId) { broadcast((c) => c.room === roomId, 'presence', { room: roomId, names: viewersOf(roomId) }); }

function clean(str, max) { return String(str == null ? '' : str).replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, max); }
function json(res, status, body, headers) {
  res.writeHead(status, Object.assign({ 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' }, headers || {}));
  res.end(JSON.stringify(body));
}
function fail(res, status, error, code) { return json(res, status, code ? { error, code } : { error }); }
function readBody(req, max) {
  return new Promise((resolve, reject) => {
    let raw = '';
    req.on('data', (c) => { raw += c; if (raw.length > (max || 10000)) { reject(new Error('too large')); req.destroy(); } });
    req.on('end', () => { try { resolve(JSON.parse(raw || '{}')); } catch (e) { reject(e); } });
    req.on('error', reject);
  });
}

// ---------- Routes API ----------
async function handleApi(req, res, url) {
  const method = req.method;
  const p = url.pathname;

  // Protection CSRF : les requêtes qui modifient quelque chose doivent porter cet en-tête personnalisé.
  if (method !== 'GET' && req.headers['x-requested-with'] !== 'wesh') return fail(res, 403, 'Requête refusée');

  // --- Public ---
  if (method === 'GET' && p === '/api/genres') return json(res, 200, GENRES);
  if (method === 'GET' && p === '/api/plans') return json(res, 200, LIMITS);

  if (method === 'GET' && (p === '/api/anime' || /^\/api\/anime\/\d{1,8}$/.test(p))) {
    if (!allow('cat:' + ipOf(req), 120, 60000)) return fail(res, 429, 'Trop de requêtes, patiente un instant');
    try {
      if (p === '/api/anime') return json(res, 200, await listAnime(url));
      return json(res, 200, await getAnime(Number(p.split('/').pop())));
    } catch (e) { return fail(res, e.status || 502, e.message); }
  }

  if (method === 'POST' && p === '/api/auth/register') {
    if (!allow('reg:' + ipOf(req), 5, 3600000)) return fail(res, 429, 'Trop de créations de compte. Réessaie plus tard.');
    const b = await readBody(req);
    const username = String(b.username || '').trim();
    const password = String(b.password || '');
    if (!USERNAME_RE.test(username)) return fail(res, 400, 'Pseudo de 3 à 20 caractères : lettres, chiffres, point, tiret ou tiret bas.');
    if (password.length < 8 || password.length > 100) return fail(res, 400, 'Le mot de passe doit contenir au moins 8 caractères.');
    if (db.names[username.toLowerCase()]) return fail(res, 409, 'Ce pseudo est déjà pris.');
    const { salt, hash } = await hashPassword(password);
    const user = {
      id: crypto.randomBytes(8).toString('hex'), username, salt, hash, plan: 'free', premiumUntil: null, bio: '',
      favorites: [], roomsCreated: [], createdAt: Date.now(), founder: Object.keys(db.users).length === 0
    };
    db.users[user.id] = user; db.names[username.toLowerCase()] = user.id;
    const cookie = startSession(req, res, user);
    save();
    return json(res, 200, { user: publicUser(user) }, { 'Set-Cookie': cookie });
  }

  if (method === 'POST' && p === '/api/auth/login') {
    const b = await readBody(req);
    const username = String(b.username || '').trim().slice(0, 40);
    if (!allow('login:' + ipOf(req) + ':' + username.toLowerCase(), 8, 600000)) return fail(res, 429, 'Trop d\'essais. Réessaie dans quelques minutes.');
    const user = userByName(username);
    const ok = user ? await checkPassword(user, String(b.password || '').slice(0, 100)) : (await hashPassword('x'), false);
    if (!ok) return fail(res, 401, 'Pseudo ou mot de passe incorrect.');
    return json(res, 200, { user: publicUser(user) }, { 'Set-Cookie': startSession(req, res, user) });
  }

  // Récupération du propriétaire : il prouve qu'il contrôle Render en donnant le code qu'il y a lui-même défini.
  if (method === 'POST' && p === '/api/auth/recover-owner') {
    if (!RECOVERY_ON) return fail(res, 403, "La récupération n'est pas activée. Ajoute la variable WESH_RECOVERY_CODE (16 caractères ou plus) dans Render.");
    if (!allow('recover:' + ipOf(req), 5, 3600000) || !allow('recover:all', 20, 3600000)) return fail(res, 429, 'Trop d\'essais. Réessaie plus tard.');
    const b = await readBody(req);
    const password = String(b.password || '');
    if (password.length < 8 || password.length > 100) return fail(res, 400, 'Le nouveau mot de passe doit contenir au moins 8 caractères.');
    const a = crypto.createHash('sha256').update(String(b.code || '')).digest(), c = crypto.createHash('sha256').update(RECOVERY_CODE).digest();
    const user = userByName(String(b.username || '').trim());
    if (!crypto.timingSafeEqual(a, c) || !user || !isAdmin(user)) return fail(res, 401, 'Pseudo administrateur ou code incorrect.');
    await setPassword(user, password);
    revokeSessions(user.id);
    const cookie = startSession(req, res, user);
    save();
    return json(res, 200, { user: publicUser(user) }, { 'Set-Cookie': cookie });
  }

  if (method === 'POST' && p === '/api/auth/logout') {
    const token = cookies(req).wesh;
    if (token) { delete db.sessions[sha(token)]; save(); }
    return json(res, 200, { ok: true }, { 'Set-Cookie': cookieHeader(req, '', 0) });
  }

  // --- Connecté ---
  const me = currentUser(req);
  if (p === '/api/me' && method === 'GET') return me ? json(res, 200, { user: publicUser(me) }) : fail(res, 401, 'Non connecté');
  if (p === '/api/rooms' && method === 'GET') {
    const live = [...rooms.values()].map((r) => ({ id: r.id, animeId: r.animeId, ep: r.ep, viewers: viewersOf(r.id).length }))
      .filter((r) => r.viewers > 0).sort((a, b) => b.viewers - a.viewers).slice(0, 8);
    await Promise.all(live.map(async (r) => {
      try { const a = await getAnime(r.animeId); r.title = a.title; r.cover = a.cover; r.color = a.color; } catch (e) { r.title = 'Animé n°' + r.animeId; }
    }));
    return json(res, 200, live);
  }
  if (!me) return fail(res, 401, 'Connecte-toi pour continuer.', 'login');

  if (p === '/api/me' && method === 'PATCH') {
    const b = await readBody(req);
    if (typeof b.bio === 'string') me.bio = clean(b.bio, 160);
    save();
    return json(res, 200, { user: publicUser(me) });
  }

  if (p === '/api/me/password' && method === 'POST') {
    if (!allow('pw:' + me.id, 8, 600000)) return fail(res, 429, 'Trop d\'essais. Réessaie dans quelques minutes.');
    const b = await readBody(req);
    const password = String(b.password || '');
    if (password.length < 8 || password.length > 100) return fail(res, 400, 'Le nouveau mot de passe doit contenir au moins 8 caractères.');
    if (!(await checkPassword(me, String(b.current || '').slice(0, 100)))) return fail(res, 401, 'Mot de passe actuel incorrect.');
    await setPassword(me, password);
    const keep = sha(cookies(req).wesh || '');
    revokeSessions(me.id, keep);
    save();
    return json(res, 200, { user: publicUser(me) });
  }

  if (p === '/api/me/favorites' && method === 'GET') return json(res, 200, me.favorites);
  if (p === '/api/me/favorites' && method === 'POST') {
    const b = await readBody(req);
    const id = parseInt(b.id, 10);
    if (!(id > 0 && id < 100000000)) return fail(res, 400, 'Animé invalide');
    if (me.favorites.some((f) => f.id === id)) return json(res, 200, { favorites: me.favorites });
    const limit = LIMITS[planOf(me)].favorites;
    if (limit != null && me.favorites.length >= limit) return fail(res, 403, 'Ta liste est pleine (' + limit + ' animés avec le forfait gratuit). Passe premium pour en ajouter plus.', 'plan_limit');
    let card;
    try { card = toCard((await anilist(DETAIL_QUERY, { id })).Media); } catch (e) { return fail(res, e.status || 502, e.message); }
    me.favorites.unshift({ id: card.id, title: card.title, cover: card.cover, color: card.color });
    save();
    return json(res, 200, { favorites: me.favorites });
  }
  const favDel = /^\/api\/me\/favorites\/(\d{1,8})$/.exec(p);
  if (favDel && method === 'DELETE') {
    me.favorites = me.favorites.filter((f) => f.id !== Number(favDel[1]));
    save();
    return json(res, 200, { favorites: me.favorites });
  }

  if (p === '/api/me/premium-request' && method === 'POST') {
    const b = await readBody(req);
    if (!db.requests.some((r) => r.uid === me.id && r.status === 'open')) {
      db.requests.push({ id: crypto.randomBytes(6).toString('hex'), uid: me.id, username: me.username, message: clean(b.message, 200), at: Date.now(), status: 'open' });
      save();
    }
    return json(res, 200, { ok: true });
  }

  // Ouvrir ou créer un salon (applique les limites du forfait).
  if (p === '/api/rooms/join' && method === 'POST') {
    const b = await readBody(req);
    const id = String(b.room || '');
    const parsed = parseRoomId(id);
    if (!parsed) return fail(res, 400, 'Salon invalide');
    let room = rooms.get(id);
    if (!room) {
      const plan = planOf(me);
      const limit = LIMITS[plan].roomsPerWeek;
      const weekAgo = Date.now() - 7 * DAY;
      me.roomsCreated = me.roomsCreated.filter((t) => t > weekAgo);
      if (limit != null && me.roomsCreated.length >= limit) {
        return fail(res, 403, 'Limite du forfait gratuit : ' + limit + ' salons créés par semaine. Rejoins un salon déjà ouvert ou passe premium.', 'plan_limit');
      }
      me.roomsCreated.push(Date.now());
      room = { id, animeId: parsed.animeId, ep: parsed.ep, ownerId: me.id, cap: LIMITS[plan].roomViewers, playing: false, position: 0, at: Date.now(), chat: [], emptySince: Date.now() };
      rooms.set(id, room);
      save();
    }
    const names = viewersOf(id);
    if (!names.includes(me.username) && names.length >= room.cap) {
      return fail(res, 403, 'Ce salon est complet (' + room.cap + ' personnes).', 'room_full');
    }
    return json(res, 200, { room: { id, cap: room.cap, viewers: names.length } });
  }

  if (p === '/api/stream' && method === 'GET') {
    const roomId = url.searchParams.get('room');
    const room = roomId ? rooms.get(roomId) : null;
    if (roomId && !room) return fail(res, 404, 'Salon introuvable');
    if (room) {
      const names = viewersOf(room.id);
      if (!names.includes(me.username) && names.length >= room.cap) return fail(res, 403, 'Salon complet', 'room_full');
    }
    res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache, no-transform', Connection: 'keep-alive', 'X-Accel-Buffering': 'no' });
    const client = { res, room: room ? room.id : null, uid: me.id, name: me.username };
    clients.add(client);
    if (room) room.emptySince = null;
    sse(res, 'init', {
      channels: db.channels,
      room: room ? { id: room.id, animeId: room.animeId, ep: room.ep, cap: room.cap, chat: room.chat, playback: playbackPayload(room) } : null,
      names: room ? viewersOf(room.id) : []
    });
    if (room) sendPresence(room.id);
    const beat = setInterval(() => res.write(': ping\n\n'), 25000);
    req.on('close', () => {
      clearInterval(beat); clients.delete(client);
      if (client.room) { sendPresence(client.room); if (!viewersOf(client.room).length && rooms.get(client.room)) rooms.get(client.room).emptySince = Date.now(); }
    });
    return;
  }

  if (p === '/api/chat' && method === 'POST') {
    const b = await readBody(req);
    const text = clean(b.text, 500);
    const topic = String(b.topic || '');
    if (!text) return fail(res, 400, 'Message vide');
    if (!allow('msg:' + me.id, 5, 5000)) return fail(res, 429, 'Doucement, trop de messages');
    const msg = { name: me.username, text, at: Date.now() };
    if (topic.startsWith('c:') && CHANNELS.includes(topic.slice(2))) {
      const list = db.channels[topic.slice(2)];
      list.push(msg); if (list.length > MAX_HISTORY) list.shift();
      save();
      broadcast(() => true, 'chat', { topic, msg });
      return json(res, 200, { ok: true });
    }
    if (topic.startsWith('r:')) {
      const room = rooms.get(topic.slice(2));
      if (!room) return fail(res, 404, 'Salon introuvable');
      if (!inRoom(me.id, room.id)) return fail(res, 403, 'Rejoins le salon pour écrire');
      room.chat.push(msg); if (room.chat.length > MAX_HISTORY) room.chat.shift();
      broadcast((c) => c.room === room.id, 'chat', { topic, msg });
      return json(res, 200, { ok: true });
    }
    return fail(res, 400, 'Salon de discussion inconnu');
  }

  if (p === '/api/playback' && method === 'POST') {
    const b = await readBody(req);
    const room = rooms.get(String(b.room || ''));
    if (!room) return fail(res, 404, 'Salon introuvable');
    if (!inRoom(me.id, room.id)) return fail(res, 403, 'Rejoins le salon pour le contrôler');
    if (!allow('pb:' + me.id, 6, 5000)) return fail(res, 429, 'Doucement');
    const position = Math.min(86400, Math.max(-30, Number(b.position) || 0));
    if (b.action === 'play') room.playing = true;
    else if (b.action === 'pause') room.playing = false;
    else if (b.action !== 'seek') return fail(res, 400, 'Action inconnue');
    room.position = position; room.at = Date.now();
    broadcast((c) => c.room === room.id, 'playback', playbackPayload(room, me.username));
    return json(res, 200, { ok: true });
  }

  // --- Administration ---
  if (p.startsWith('/api/admin/')) {
    if (!isAdmin(me)) return fail(res, 403, 'Réservé aux administrateurs');
    if (p === '/api/admin/storage' && method === 'GET') {
      const counts = {}; schema.COLLECTIONS.forEach((c) => { counts[c] = catalog.count(c); });
      const meta = catalog.get('meta', 'schema');
      return json(res, 200, { backend: USE_REDIS ? 'redis' : 'fichier', schemaVersion: meta ? meta.version : 0, counts, accounts: Object.keys(db.users).length, lastSnapshotAt });
    }
    if (p === '/api/admin/backup' && method === 'GET') {
      const scope = url.searchParams.get('scope') === 'all' ? 'all' : 'catalog';
      const day = new Date().toISOString().slice(0, 10);
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', 'Content-Disposition': 'attachment; filename="wesh-sauvegarde-' + scope + '-' + day + '.json"' });
      return res.end(JSON.stringify(makeBackup(scope)));
    }
    if (p === '/api/admin/restore' && method === 'POST') {
      let b;
      try { b = await readBody(req, 25000000); } catch (e) { return fail(res, 413, 'Fichier trop gros ou illisible'); }
      // Vérifier un fichier est léger ; restaurer vraiment est limité plus strictement.
      if (!allow((b.dryRun === true ? 'restore-check:' : 'restore:') + me.id, b.dryRun === true ? 30 : 5, 600000)) return fail(res, 429, 'Doucement, réessaie dans quelques minutes');
      let backup = b.backup;
      try {
        if (b.from === 'snapshot') { backup = await readSnapshot(); if (!backup) return fail(res, 404, 'Aucun instantané disponible'); }
        const summary = validateBackup(backup);
        if (b.dryRun === true) return json(res, 200, { ok: true, dryRun: true, summary });
        if (b.confirm !== 'RESTAURER') return fail(res, 400, 'Confirmation manquante : écris RESTAURER');
        try { await writeSnapshot(); } catch (e) { return fail(res, 500, "Restauration annulée : impossible d'enregistrer l'instantané de sécurité (" + e.message + ')'); }
        await applyBackup(backup);
        return json(res, 200, { ok: true, restored: summary });
      } catch (e) { return fail(res, 400, e.message); }
    }
    // Éditeur de fiche (étape 4) : corrections manuelles, séries, saison.
    const entryIdFrom = (x) => { const n = Number(x); return Number.isInteger(n) && n >= 1 && n <= 99999999 ? 'al-' + n : null; };
    if (p === '/api/admin/entry' && method === 'GET') {
      const id = entryIdFrom(url.searchParams.get('anime'));
      const entry = id ? catalog.get('entries', id) : null;
      if (!entry) return fail(res, 404, 'Fiche introuvable dans le catalogue');
      return json(res, 200, sync.adminView(catalog, entry));
    }
    if (p === '/api/admin/entry' && method === 'POST') {
      if (!allow('edit:' + me.id, 60, 600000)) return fail(res, 429, 'Doucement');
      let b; try { b = await readBody(req, 60000); } catch (e) { return fail(res, 400, 'Requête invalide'); }
      const id = entryIdFrom(b.anilistId); if (!id) return fail(res, 400, "Numéro d'animé invalide");
      try { const e = sync.editEntry(catalog, id, b); return json(res, 200, sync.adminView(catalog, e)); }
      catch (e) { return fail(res, e.status || 400, e.message); }
    }
    if (p === '/api/admin/series' && method === 'POST') {
      if (!allow('edit:' + me.id, 60, 600000)) return fail(res, 429, 'Doucement');
      let b; try { b = await readBody(req); } catch (e) { return fail(res, 400, 'Requête invalide'); }
      const id = entryIdFrom(b.anilistId); if (!id) return fail(res, 400, "Numéro d'animé invalide");
      try {
        let e;
        if (b.action === 'attach') { const t = entryIdFrom(b.targetAnilistId); if (!t) return fail(res, 400, "Numéro de l'animé cible invalide"); e = sync.attachToSeries(catalog, id, t); }
        else if (b.action === 'split') e = sync.splitFromSeries(catalog, id);
        else return fail(res, 400, 'Action inconnue');
        return json(res, 200, sync.adminView(catalog, e));
      } catch (e) { return fail(res, e.status || 400, e.message); }
    }
    // Épisodes vérifiés : seul l'administrateur en déclare, toujours avec une justification.
    if (p === '/api/admin/episodes' && method === 'GET') {
      const id = String(url.searchParams.get('anime') || '').replace(/\D/g, '').slice(0, 8);
      const entry = id ? catalog.get('entries', 'al-' + id) : null;
      if (!entry) return fail(res, 404, 'Fiche introuvable dans le catalogue');
      return json(res, 200, { entry: entry.id, episodes: catalog.list('episodes').filter((e) => e.entryId === entry.id).sort((a, b) => a.number - b.number) });
    }
    if (p === '/api/admin/episodes' && method === 'POST') {
      if (!allow('eps:' + me.id, 60, 600000)) return fail(res, 429, 'Doucement');
      let b; try { b = await readBody(req); } catch (e) { return fail(res, 400, 'Requête invalide'); }
      const aid = Number(b.anilistId);
      if (!Number.isInteger(aid) || aid < 1) return fail(res, 400, "Numéro d'animé invalide");
      try { const n = sync.addEpisodes(catalog, 'al-' + aid, b, me.username); return json(res, 200, { ok: true, added: n }); }
      catch (e) { return fail(res, e.status || 400, e.message); }
    }
    if (p === '/api/admin/episodes/delete' && method === 'POST') {
      let b; try { b = await readBody(req); } catch (e) { return fail(res, 400, 'Requête invalide'); }
      const aid = Number(b.anilistId), num = Number(b.number);
      if (!Number.isInteger(aid) || aid < 1 || !Number.isInteger(num) || num < 0) return fail(res, 400, 'Paramètres invalides');
      try { sync.removeEpisode(catalog, 'al-' + aid, num); return json(res, 200, { ok: true }); }
      catch (e) { return fail(res, e.status || 400, e.message); }
    }
    if (p === '/api/admin/requests' && method === 'GET') {
      return json(res, 200, db.requests.filter((r) => r.status === 'open').map((r) => Object.assign({}, r, { already: db.users[r.uid] ? planOf(db.users[r.uid]) : null })));
    }
    if (p === '/api/admin/premium' && method === 'POST') {
      const b = await readBody(req);
      const user = userByName(String(b.username || ''));
      if (!user) return fail(res, 404, 'Pseudo introuvable');
      const days = Math.max(0, Math.min(3650, parseInt(b.days, 10) || 0));
      if (days === 0) { user.plan = 'free'; user.premiumUntil = null; }
      else { user.plan = 'premium'; user.premiumUntil = Math.max(Date.now(), isPremium(user) && user.premiumUntil ? user.premiumUntil : 0) + days * DAY; }
      db.requests.forEach((r) => { if (r.uid === user.id && r.status === 'open') r.status = 'done'; });
      save();
      return json(res, 200, { user: publicUser(user) });
    }
    // Mot de passe oublié d'un membre : l'administrateur lui donne un mot de passe temporaire (affiché une seule fois).
    if (p === '/api/admin/reset-password' && method === 'POST') {
      if (!allow('reset:' + me.id, 10, 600000)) return fail(res, 429, 'Doucement');
      const b = await readBody(req);
      const user = userByName(String(b.username || '').trim());
      if (!user) return fail(res, 404, 'Pseudo introuvable');
      if (isAdmin(user)) return fail(res, 403, 'Un administrateur ne peut pas être réinitialisé ici. Utilise le code de secours du propriétaire.');
      const temp = tempPassword();
      await setPassword(user, temp);
      user.mustChange = true;
      revokeSessions(user.id);
      save();
      return json(res, 200, { username: user.username, temporaryPassword: temp });
    }
  }

  return fail(res, 404, 'Introuvable');
}

// ---------- Fichiers statiques ----------
const SECURITY = {
  'Content-Security-Policy': "default-src 'self'; img-src 'self' https: data:; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; font-src https://fonts.gstatic.com; script-src 'self'; connect-src 'self'; frame-ancestors 'none'; base-uri 'self'; form-action 'self'",
  'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'strict-origin-when-cross-origin'
};
const STATIC_FILES = new Set(['index.html', 'app.js', 'style.css', 'icon.svg', 'manifest.webmanifest']);
function serveStatic(req, res, url) {
  let rel;
  try { rel = decodeURIComponent(url.pathname); } catch (e) { res.writeHead(400); return res.end(); }
  if (rel === '/') rel = '/index.html';
  const name = rel.slice(1);
  if (!STATIC_FILES.has(name)) { res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' }); return res.end('Page introuvable'); }
  fs.readFile(path.join(__dirname, name), (err, data) => {
    if (err) { res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' }); return res.end('Page introuvable'); }
    res.writeHead(200, Object.assign({ 'Content-Type': MIME[path.extname(name)] || 'application/octet-stream' }, SECURITY));
    res.end(data);
  });
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://localhost');
  try {
    if (url.pathname === '/healthz') { res.writeHead(200); return res.end('ok'); }
    if (url.pathname.startsWith('/api/')) await handleApi(req, res, url);
    else serveStatic(req, res, url);
  } catch (e) {
    if (!res.headersSent) fail(res, 400, 'Requête invalide');
  }
});

setInterval(() => {
  for (const r of rooms.values()) if (r.playing) broadcast((c) => c.room === r.id, 'playback', Object.assign(playbackPayload(r), { heartbeat: true }));
  // Les salons vides depuis plus de 10 minutes sont supprimés.
  for (const [id, r] of rooms) if (!viewersOf(id).length && r.emptySince && Date.now() - r.emptySince > 600000) rooms.delete(id);
}, 10000).unref();

loadDb().then(keepPreCatalogCopy).then(() => catalog.load()).then(() => {
  server.listen(PORT, () => console.log('Wesh tourne sur http://localhost:' + PORT + (USE_REDIS ? ' (base externe)' : ' (fichier local)')));
}).catch((e) => { console.error(e.message); process.exit(1); });
