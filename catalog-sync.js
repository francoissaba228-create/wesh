// Wesh : étape 2. Fiches du catalogue indépendant, créées À LA DEMANDE depuis AniList.
// Règles :
//  - Une fiche n'est enregistrée que lorsqu'un utilisateur ouvre l'animé (aucune collecte en masse).
//  - Les champs « auto » viennent d'AniList et sont mis à jour ; les champs « manual » ne sont JAMAIS touchés ici.
//  - Le nombre d'épisodes d'AniList est un nombre ANNONCÉ : il ne crée aucun épisode.
'use strict';
const schema = require('./catalog-schema');

const MAX_ENTRIES = 5000;                    // garde-fou : au-delà, on affiche sans enregistrer
const REFRESH_MS = 24 * 3600 * 1000;         // on ne ré-écrit pas une fiche inchangée plus d'une fois par jour

const KIND_OF_FORMAT = { TV: 'tv', TV_SHORT: 'tv', MOVIE: 'movie', OVA: 'ova', ONA: 'ona', SPECIAL: 'special', MUSIC: 'music' };
const KIND_LABEL = { tv: 'Série TV', movie: 'Film', ova: 'OAV', ona: 'ONA', special: 'Spécial', music: 'Clip musical' };

function kindOf(format) { return KIND_OF_FORMAT[format] || 'tv'; }
function kindLabel(kind) { return KIND_LABEL[kind] || KIND_LABEL.tv; }

// Pour la recherche : minuscules, sans accents, sans ponctuation.
function fold(s) {
  return String(s || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
}

function cleanText(s) {
  return String(s || '').replace(/<br\s*\/?>/gi, '\n').replace(/<[^>]+>/g, '')
    .replace(/&quot;/g, '"').replace(/&#0?39;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&')
    .replace(/\n{3,}/g, '\n\n').trim();
}

// Données « auto » d'une fiche AniList. Le français n'existe pas chez AniList : il ne vient que de corrections manuelles.
function autoFromMedia(m) {
  const t = m.title || {};
  const announced = Number.isInteger(m.episodes) && m.episodes >= 0 ? m.episodes : null;
  return {
    titles: { en: t.english || '', romaji: t.romaji || '', ja: t.native || '' },
    synonyms: Array.isArray(m.synonyms) ? m.synonyms : [],
    description: { en: cleanText(m.description) },
    cover: (m.coverImage && (m.coverImage.extraLarge || m.coverImage.large)) || null,
    banner: m.bannerImage || null,
    genres: m.genres || [],
    year: m.seasonYear || null,
    status: m.status || null,
    duration: m.duration || null,
    episodesAnnounced: announced
  };
}

function pickTitle(titles) {
  const t = titles || {};
  return t.fr || t.en || t.romaji || t.ja || 'Sans titre';
}

function sameJson(a, b) { return JSON.stringify(a) === JSON.stringify(b); }

// Crée ou met à jour la fiche, puis la rattache à une série. Ne modifie jamais « manual ».
function upsertFromMedia(catalog, m, relatedIds) {
  const id = 'al-' + m.id;
  const prev = catalog.get('entries', id);
  const auto = schema.normalizeEntry({ auto: autoFromMedia(m) }, null).auto;
  const kind = kindOf(m.format);
  const t = Date.now();

  if (!prev && catalog.count('entries') >= MAX_ENTRIES) return null;

  let entry;
  if (!prev) {
    entry = schema.normalizeEntry({ id, kind, anilistId: m.id, auto, manual: {}, fetchedAt: t }, null);
  } else {
    const changed = !sameJson(prev.auto, auto) || prev.kind !== kind;
    if (!changed && prev.fetchedAt && t - prev.fetchedAt < REFRESH_MS) { entry = prev; }
    else {
      // Les corrections manuelles et le rattachement à une série sont conservés tels quels.
      entry = schema.normalizeEntry({ id, seriesId: prev.seriesId, kind: prev.manualKind || kind, order: prev.order, seasonNumber: prev.seasonNumber,
        anilistId: m.id, malId: prev.malId, auto, manual: prev.manual, fetchedAt: t }, prev);
      entry.createdAt = prev.createdAt;
      catalog.put('entries', id, entry);
    }
  }
  if (!prev) catalog.put('entries', id, entry);

  linkSeries(catalog, entry, relatedIds || []);
  return catalog.get('entries', id);
}

// Rattache l'entrée à la série d'une entrée voisine déjà connue ; sinon crée une série. Ne déplace jamais une entrée déjà classée.
function linkSeries(catalog, entry, relatedIds) {
  const neighbours = relatedIds.map((rid) => catalog.get('entries', 'al-' + rid)).filter(Boolean);
  let series = entry.seriesId ? catalog.get('series', entry.seriesId) : null;
  if (!series) {
    const host = neighbours.find((n) => n.seriesId && catalog.get('series', n.seriesId));
    series = host ? catalog.get('series', host.seriesId) : null;
    if (!series) {
      const eff = schema.effectiveEntry(entry);
      series = schema.normalizeSeries({ titles: eff.titles || {}, synonyms: eff.synonyms || [], entryIds: [] }, null);
    }
  }
  let changed = false;
  const ids = series.entryIds.slice();
  const add = (e) => { if (!ids.includes(e.id)) { ids.push(e.id); changed = true; } };
  add(entry);
  // Les voisins connus qui n'ont pas encore de série rejoignent celle-ci (jamais ceux déjà classés ailleurs).
  neighbours.forEach((n) => {
    if (!n.seriesId) { add(n); catalog.put('entries', n.id, Object.assign({}, n, { seriesId: series.id })); }
  });
  if (changed || !catalog.get('series', series.id)) catalog.put('series', series.id, Object.assign({}, series, { entryIds: ids, updatedAt: Date.now() }));
  if (entry.seriesId !== series.id) catalog.put('entries', entry.id, Object.assign({}, catalog.get('entries', entry.id), { seriesId: series.id }));
}

// Vue d'une entrée du catalogue pour l'application (valeurs effectives : corrections manuelles incluses).
function effectiveView(entry) {
  const eff = schema.effectiveEntry(entry);
  const titles = eff.titles || {};
  return {
    titles, title: pickTitle(titles), kind: entry.kind, kindLabel: kindLabel(entry.kind),
    description: (eff.description && (eff.description.fr || eff.description.en)) || '',
    cover: eff.cover || null, banner: eff.banner || null, genres: eff.genres || [], year: eff.year || null,
    status: eff.status || null, duration: eff.duration || null, episodesAnnounced: eff.episodesAnnounced == null ? null : eff.episodesAnnounced,
    manualFields: Object.keys(entry.manual || {})
  };
}

// Recherche locale (titres FR / EN / romaji / japonais et synonymes, sans accents).
function searchLocal(catalog, query, limit) {
  const q = fold(query);
  if (q.length < 2) return [];
  const words = q.split(' ');
  const out = [];
  for (const e of catalog.list('entries')) {
    const eff = schema.effectiveEntry(e);
    const names = Object.values(eff.titles || {}).concat(eff.synonyms || []).map(fold);
    // Le titre doit contenir tous les mots de la requête ; plus le titre est court, mieux c'est classé.
    const hit = names.filter((n) => words.every((w) => n.includes(w)));
    if (!hit.length) continue;
    out.push({ e, rank: Math.min(...hit.map((n) => (n === q ? 0 : n.startsWith(q) ? 1 : 2) * 1000 + n.length)) });
  }
  out.sort((a, b) => a.rank - b.rank);
  return out.slice(0, limit || 10).map((x) => x.e);
}

function localCard(entry) {
  const v = effectiveView(entry);
  return { id: entry.anilistId, title: v.title, cover: v.cover, color: null, episodes: v.episodesAnnounced || null, score: null,
    year: v.year, genres: v.genres, format: entry.kind, kind: entry.kind, kindLabel: v.kindLabel, status: v.status, fromCatalog: true };
}

// ---------- Épisodes vérifiés et sources (étape 3) ----------
const MAX_RANGE = 500;

// Sources que le public peut voir : activée + droits vérifiés + fournisseur approuvé + simple lien https.
// Un fournisseur repassé en « bloqué » fait disparaître ses sources immédiatement.
function visibleSources(catalog, entryId, number) {
  return catalog.list('sources')
    .filter((s) => s.entryId === entryId && s.episodeNumber === number && s.enabled === true && s.rights && s.rights.status === 'verified' && s.kind === 'external' && /^https:\/\//i.test(s.ref || ''))
    .map((s) => ({ s, p: catalog.get('providers', s.providerId) }))
    .filter((x) => x.p && x.p.status === 'approved')
    .map((x) => ({ providerId: x.s.providerId, label: x.p.label, url: x.s.ref, language: x.s.language || null, subtitles: x.s.subtitles || null, quality: x.s.quality || null }));
}

// Ce que la fiche affiche : annoncé / vérifié séparés, et pour chaque épisode vérifié ses sources (ou « aucune »).
function episodesView(catalog, entry) {
  const base = schema.describeEpisodes(entry, catalog.list('episodes'), catalog.list('sources'));
  const eps = base.episodes.map((e) => {
    const sources = visibleSources(catalog, entry.id, e.number);
    return { number: e.number, title: e.title, airedAt: e.airedAt, hasSource: sources.length > 0, sources };
  });
  return { announced: base.announced, verifiedCount: base.verifiedCount, unverifiedCount: base.unverifiedCount, episodes: eps, sourceCount: eps.filter((e) => e.hasSource).length };
}

// L'admin déclare des épisodes vérifiés (un numéro ou une plage) avec une justification obligatoire.
function addEpisodes(catalog, entryId, opts, adminName) {
  const entry = catalog.get('entries', entryId);
  if (!entry) { const e = new Error("Cette fiche n'est pas dans le catalogue : ouvre d'abord l'animé dans l'application."); e.status = 404; throw e; }
  const from = Number(opts.from != null ? opts.from : opts.number), to = Number(opts.to != null ? opts.to : from);
  if (!Number.isInteger(from) || !Number.isInteger(to) || from < 0 || to < from || to > 20000) { const e = new Error('Numéros d\'épisodes invalides'); e.status = 400; throw e; }
  if (to - from + 1 > MAX_RANGE) { const e = new Error('Maximum ' + MAX_RANGE + ' épisodes à la fois'); e.status = 400; throw e; }
  const basis = String(opts.basis || '').trim();
  if (!basis) { const e = new Error('Justification obligatoire : d\'où vient cette liste d\'épisodes ?'); e.status = 400; throw e; }
  const eps = [];
  for (let n = from; n <= to; n++) {
    const prev = catalog.get('episodes', entryId + ':' + n);
    try { eps.push(schema.normalizeEpisode({ entryId, number: n, origin: 'admin', basis: (basis + ' (par ' + adminName + ')').slice(0, 300), title: n === from && from === to ? opts.title : undefined, airedAt: n === from && from === to ? opts.airedAt : undefined }, prev)); }
    catch (err) { err.status = 400; throw err; }
  }
  eps.forEach((ep) => catalog.put('episodes', ep.id, ep));
  return eps.length;
}

function removeEpisode(catalog, entryId, number) {
  const id = entryId + ':' + number;
  if (!catalog.get('episodes', id)) { const e = new Error('Épisode introuvable'); e.status = 404; throw e; }
  catalog.del('episodes', id);
  // Sans épisode vérifié, ses sources n'ont plus de raison d'être.
  catalog.list('sources').filter((s) => s.entryId === entryId && s.episodeNumber === number).forEach((s) => catalog.del('sources', s.id));
}

// ---------- Éditeur administrateur (étape 4) ----------
const bad = (msg, status) => { const e = new Error(msg); e.status = status || 400; return e; };
const clean = (v, max) => String(v == null ? '' : v).replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, max);

function needEntry(catalog, entryId) {
  const entry = catalog.get('entries', entryId);
  if (!entry) throw bad("Cette fiche n'est pas dans le catalogue : ouvre d'abord l'animé dans l'application.", 404);
  return entry;
}

// Corrections manuelles. Un champ vide RETIRE la correction (la valeur AniList revient). Les données AniList ne sont jamais modifiées.
function editEntry(catalog, entryId, body) {
  const entry = needEntry(catalog, entryId);
  const m = body && body.manual && typeof body.manual === 'object' ? body.manual : {};
  const manual = JSON.parse(JSON.stringify(entry.manual || {}));
  const setLangs = (key, langs, max, input) => {
    if (input === undefined) return;
    if (!input || typeof input !== 'object') throw bad('Format invalide : ' + key);
    const cur = Object.assign({}, manual[key]);
    langs.forEach((l) => {
      if (input[l] === undefined) return;
      const v = clean(input[l], max);
      if (v) cur[l] = v; else delete cur[l];
    });
    if (Object.keys(cur).length) manual[key] = cur; else delete manual[key];
  };
  setLangs('titles', ['fr', 'en', 'ja', 'romaji'], 200, m.titles);
  setLangs('description', ['fr', 'en'], 4000, m.description);
  ['cover', 'banner'].forEach((k) => {
    if (m[k] === undefined) return;
    const v = clean(m[k], 600);
    if (!v) delete manual[k];
    else if (/^https:\/\/[^\s]+$/i.test(v)) manual[k] = v;
    else throw bad('Adresse d\'image invalide : elle doit commencer par https://');
  });
  if (m.year !== undefined) {
    const v = clean(m.year, 6);
    if (!v) delete manual.year;
    else { const n = Number(v); if (!Number.isInteger(n) || n < 1900 || n > 2100) throw bad('Année invalide (1900 à 2100)'); manual.year = n; }
  }
  let seasonNumber = entry.seasonNumber;
  if (body.seasonNumber !== undefined) {
    const v = clean(body.seasonNumber, 3);
    if (!v) seasonNumber = null;
    else { const n = Number(v); if (!Number.isInteger(n) || n < 0 || n > 99) throw bad('Numéro de saison invalide (0 à 99)'); seasonNumber = n; }
  }
  const next = schema.normalizeEntry(Object.assign({}, entry, { manual, seasonNumber }), entry);
  catalog.put('entries', entryId, next);
  return next;
}

function removeFromSeries(catalog, entry) {
  const old = entry.seriesId ? catalog.get('series', entry.seriesId) : null;
  if (!old) return;
  const ids = old.entryIds.filter((x) => x !== entry.id);
  if (ids.length) catalog.put('series', old.id, Object.assign({}, old, { entryIds: ids, updatedAt: Date.now() }));
  else catalog.del('series', old.id);
}

// Rattache la fiche à la série d'une autre fiche du catalogue (corrige une erreur de regroupement).
function attachToSeries(catalog, entryId, targetEntryId) {
  const entry = needEntry(catalog, entryId);
  if (entryId === targetEntryId) throw bad('Choisis une autre fiche');
  const target = catalog.get('entries', targetEntryId);
  if (!target || !target.seriesId || !catalog.get('series', target.seriesId)) throw bad("La fiche cible n'est pas dans le catalogue : ouvre d'abord cet animé dans l'application.", 404);
  if (entry.seriesId === target.seriesId) return entry;
  removeFromSeries(catalog, entry);
  const series = catalog.get('series', target.seriesId);
  catalog.put('series', series.id, Object.assign({}, series, { entryIds: series.entryIds.concat(entry.id), updatedAt: Date.now() }));
  const next = Object.assign({}, entry, { seriesId: series.id, updatedAt: Date.now() });
  catalog.put('entries', entry.id, next);
  return next;
}

// Sépare la fiche dans une nouvelle série à elle seule.
function splitFromSeries(catalog, entryId) {
  const entry = needEntry(catalog, entryId);
  const old = entry.seriesId ? catalog.get('series', entry.seriesId) : null;
  if (old && old.entryIds.length <= 1) return entry;   // déjà seule
  removeFromSeries(catalog, entry);
  const eff = schema.effectiveEntry(entry);
  const series = schema.normalizeSeries({ titles: eff.titles || {}, synonyms: eff.synonyms || [], entryIds: [entry.id] }, null);
  catalog.put('series', series.id, series);
  const next = Object.assign({}, entry, { seriesId: series.id, updatedAt: Date.now() });
  catalog.put('entries', entry.id, next);
  return next;
}

// Les autres fiches de la même série, pour l'affichage public.
function seriesMembers(catalog, entry) {
  const series = entry.seriesId ? catalog.get('series', entry.seriesId) : null;
  if (!series) return [];
  return series.entryIds.filter((id) => id !== entry.id).map((id) => catalog.get('entries', id)).filter((e) => e && e.anilistId).map((e) => {
    const v = effectiveView(e);
    return { id: e.anilistId, title: v.title, year: v.year, kind: e.kind, kindLabel: v.kindLabel, seasonNumber: e.seasonNumber };
  });
}

// Vue complète pour l'éditeur : valeurs AniList (auto), corrections (manual), série, épisodes vérifiés avec justification.
function adminView(catalog, entry) {
  const v = effectiveView(entry);
  return {
    entry: entry.id, anilistId: entry.anilistId, kind: entry.kind, seasonNumber: entry.seasonNumber,
    auto: entry.auto, manual: entry.manual || {}, effective: { title: v.title, titles: v.titles },
    seriesId: entry.seriesId, members: seriesMembers(catalog, entry),
    episodes: catalog.list('episodes').filter((e) => e.entryId === entry.id).sort((a, b) => a.number - b.number)
  };
}

module.exports = { editEntry, attachToSeries, splitFromSeries, seriesMembers, adminView, visibleSources, episodesView, addEpisodes, removeEpisode, MAX_RANGE, MAX_ENTRIES, kindOf, kindLabel, fold, autoFromMedia, pickTitle, upsertFromMedia, linkSeries, effectiveView, searchLocal, localCard };
