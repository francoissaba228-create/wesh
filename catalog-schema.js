// Wesh : modèle de données du catalogue indépendant (étape 1).
// Règles de fond :
//  - Une fiche (entrée) n'est PAS une preuve que des épisodes vidéo existent.
//  - Le nombre d'épisodes annoncé n'est qu'une information annoncée : il ne crée aucun épisode.
//  - Un épisode n'existe que s'il est vérifié (source de métadonnées ou saisie admin avec justification).
//  - Les données de la source (auto) et les corrections manuelles (manual) sont séparées :
//    une mise à jour automatique n'efface jamais une correction manuelle.
//  - Une source vidéo ne peut être activée que si ses droits sont « verified » ET que son fournisseur est « approved ».
'use strict';

const SCHEMA_VERSION = 1;

const KINDS = ['tv', 'movie', 'ova', 'ona', 'special', 'music'];
const RIGHTS = ['verified', 'declared', 'unknown'];
const PROVIDER_STATUS = ['approved', 'pending', 'blocked'];
const COLLECTIONS = ['meta', 'series', 'entries', 'episodes', 'sources', 'providers'];
const LANGS = ['fr', 'en', 'ja', 'romaji'];

const str = (v, max) => String(v == null ? '' : v).replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, max);
const int = (v, min, max) => { const n = Number(v); return Number.isInteger(n) && n >= min && n <= max ? n : null; };
const httpsUrl = (v) => { const s = str(v, 600); return /^https:\/\/[^\s]+$/i.test(s) ? s : null; };
const now = () => Date.now();
const rid = (p) => p + '_' + require('crypto').randomBytes(6).toString('hex');

function titles(t) {
  const o = {}; t = t && typeof t === 'object' ? t : {};
  LANGS.forEach((l) => { const s = str(t[l], 200); if (s) o[l] = s; });
  return o;
}
function list(a, max, len) { return (Array.isArray(a) ? a : []).map((x) => str(x, len)).filter(Boolean).slice(0, max); }
function texts(t) { const o = {}; t = t && typeof t === 'object' ? t : {}; ['fr', 'en'].forEach((l) => { const s = str(t[l], 4000); if (s) o[l] = s; }); return o; }

// Champs descriptifs communs à « auto » (venant d'une source) et à « manual » (corrections).
// Dans « manual », seuls les champs présents remplacent la valeur automatique.
function fields(f, partial) {
  f = f && typeof f === 'object' ? f : {};
  const o = {};
  const set = (k, v, ok) => { if (!partial || f[k] !== undefined) if (ok(v)) o[k] = v; };
  set('titles', titles(f.titles), (v) => partial ? f.titles !== undefined : Object.keys(v).length > 0);
  set('synonyms', list(f.synonyms, 30, 200), () => true);
  set('description', texts(f.description), () => true);
  set('cover', httpsUrl(f.cover), (v) => v !== null);
  set('banner', httpsUrl(f.banner), (v) => v !== null);
  set('genres', list(f.genres, 12, 40), () => true);
  set('year', int(f.year, 1900, 2100), (v) => v !== null);
  set('status', str(f.status, 30) || null, (v) => v !== null);
  set('duration', int(f.duration, 1, 1000), (v) => v !== null);
  // Nombre ANNONCÉ : à ne jamais utiliser pour fabriquer des épisodes.
  set('episodesAnnounced', int(f.episodesAnnounced, 0, 20000), (v) => v !== null);
  return o;
}

function normalizeSeries(s, prev) {
  s = s || {};
  const t = now();
  return {
    id: prev ? prev.id : str(s.id, 60) || rid('s'),
    titles: titles(s.titles),
    synonyms: list(s.synonyms, 30, 200),
    entryIds: list(s.entryIds, 200, 80),   // ordre d'affichage : saisons, films, OAV, spéciaux
    note: str(s.note, 1000),
    createdAt: prev ? prev.createdAt : t,
    updatedAt: t
  };
}

function normalizeEntry(e, prev) {
  e = e || {};
  const t = now();
  const kind = KINDS.includes(e.kind) ? e.kind : 'tv';
  const anilistId = int(e.anilistId, 1, 99999999);
  const id = prev ? prev.id : str(e.id, 80) || (anilistId ? 'al-' + anilistId : rid('m'));
  return {
    id,
    seriesId: e.seriesId ? str(e.seriesId, 60) : null,
    kind,
    order: int(e.order, 0, 9999) == null ? 0 : int(e.order, 0, 9999),
    seasonNumber: int(e.seasonNumber, 0, 99),
    anilistId,
    malId: int(e.malId, 1, 99999999),      // conservé pour de futures sources de métadonnées, aucune requête n'est faite
    auto: fields(e.auto, false),
    manual: fields(e.manual, true),
    fetchedAt: int(e.fetchedAt, 0, 8.64e15) || null,
    createdAt: prev ? prev.createdAt : t,
    updatedAt: t
  };
}

// Valeur affichée = automatique, remplacée champ par champ par les corrections manuelles.
function effectiveEntry(e) {
  const out = Object.assign({}, e.auto);
  Object.keys(e.manual || {}).forEach((k) => {
    if (k === 'titles') out.titles = Object.assign({}, e.auto.titles, e.manual.titles);
    else if (k === 'description') out.description = Object.assign({}, e.auto.description, e.manual.description);
    else out[k] = e.manual[k];
  });
  return Object.assign({ id: e.id, seriesId: e.seriesId, kind: e.kind, order: e.order, seasonNumber: e.seasonNumber, anilistId: e.anilistId, malId: e.malId }, out);
}

// Un épisode n'est créé que s'il est justifié : origine (provider:<nom> ou admin) + note.
function normalizeEpisode(ep, prev) {
  ep = ep || {};
  const t = now();
  const entryId = str(ep.entryId, 80);
  const number = int(ep.number, 0, 20000);
  if (!entryId) throw new Error('entryId manquant');
  if (number === null) throw new Error("numéro d'épisode invalide");
  const origin = str(ep.origin, 60);
  if (!/^(admin|provider:[a-z0-9_-]{2,30})$/.test(origin)) throw new Error("origine de l'épisode obligatoire (admin ou provider:nom)");
  const basis = str(ep.basis, 300);
  if (!basis) throw new Error("justification obligatoire : d'où vient cet épisode ?");
  return {
    id: entryId + ':' + number,
    entryId, number,
    title: titles(ep.title),
    airedAt: int(ep.airedAt, 0, 8.64e15),
    origin, basis,
    verifiedAt: prev && prev.verifiedAt ? prev.verifiedAt : t,
    createdAt: prev ? prev.createdAt : t,
    updatedAt: t
  };
}

function normalizeSource(s, prev, providers) {
  s = s || {};
  const t = now();
  const entryId = str(s.entryId, 80);
  const episodeNumber = int(s.episodeNumber, 0, 20000);
  const providerId = str(s.providerId, 30);
  if (!entryId || episodeNumber === null) throw new Error('entrée ou épisode invalide');
  if (!/^[a-z0-9_-]{2,30}$/.test(providerId)) throw new Error('fournisseur invalide');
  const rights = s.rights && typeof s.rights === 'object' ? s.rights : {};
  const out = {
    id: prev ? prev.id : str(s.id, 60) || rid('src'),
    entryId, episodeNumber, providerId,
    kind: s.kind === 'embed' ? 'embed' : 'external',
    ref: str(s.ref, 600),                      // identifiant ou adresse https ; construit/validé par le fournisseur
    language: str(s.language, 20), subtitles: str(s.subtitles, 20), quality: str(s.quality, 20),
    rights: { status: RIGHTS.includes(rights.status) ? rights.status : 'unknown', note: str(rights.note, 500), proofUrl: httpsUrl(rights.proofUrl) },
    enabled: s.enabled === true,
    addedBy: prev ? prev.addedBy : str(s.addedBy, 60),
    createdAt: prev ? prev.createdAt : t,
    updatedAt: t
  };
  if (out.enabled) {
    if (out.rights.status !== 'verified') throw new Error("Impossible d'activer : les droits ne sont pas « verified »");
    const prov = providers && providers[providerId];
    if (!prov || prov.status !== 'approved') throw new Error("Impossible d'activer : le fournisseur n'est pas approuvé");
  }
  return out;
}

const CHECKS = ['officialIntegration', 'thirdPartyAllowed', 'commercialAllowed', 'syncPossible', 'rightsOk'];
function normalizeProvider(p, prev) {
  p = p || {};
  const id = prev ? prev.id : str(p.id, 30);
  if (!/^[a-z0-9_-]{2,30}$/.test(id)) throw new Error('identifiant de fournisseur invalide');
  const checklist = {};
  const c = p.checklist && typeof p.checklist === 'object' ? p.checklist : {};
  CHECKS.forEach((k) => { checklist[k] = c[k] === true ? true : c[k] === false ? false : null; });
  const out = {
    id, label: str(p.label, 60) || id,
    kind: p.kind === 'embed' ? 'embed' : 'link',
    status: PROVIDER_STATUS.includes(p.status) ? p.status : 'pending',
    termsUrl: httpsUrl(p.termsUrl), note: str(p.note, 500), checklist,
    checkedAt: int(p.checkedAt, 0, 8.64e15)
  };
  // Un fournisseur ne peut être « approved » qu'après vérification explicite des trois points légaux.
  if (out.status === 'approved' && !(checklist.officialIntegration && checklist.thirdPartyAllowed && checklist.commercialAllowed)) {
    throw new Error('Approbation refusée : intégration officielle, intégration tierce et usage commercial doivent être confirmés');
  }
  return out;
}

// Fournisseurs de départ. Aucun hébergeur « non vérifié » n'est actif.
const BLOCKED_NOTE = 'Conditions d\'intégration, usage commercial et droits des contenus non vérifiés. Ne pas activer.';
function seedProviders() {
  const t = now();
  const blocked = (id, label) => ({ id, label, kind: 'embed', status: 'blocked', termsUrl: null, note: BLOCKED_NOTE, checklist: {}, checkedAt: null });
  return [
    { id: 'external', label: 'Lien externe', kind: 'link', status: 'approved', termsUrl: null,
      note: 'Simple lien sortant vers une plateforme autorisée. Wesh n\'héberge ni ne lit aucune vidéo.',
      checklist: { officialIntegration: true, thirdPartyAllowed: true, commercialAllowed: true, syncPossible: false, rightsOk: null }, checkedAt: t },
    { id: 'youtube', label: 'YouTube officiel', kind: 'embed', status: 'pending', termsUrl: 'https://developers.google.com/youtube/terms/api-services-terms-of-service',
      note: 'Lecteur intégré et API officielle. À approuver après lecture des conditions (étape 5).',
      checklist: {}, checkedAt: null },
    blocked('vidmoly', 'Vidmoly'), blocked('yourupload', 'YourUpload'), blocked('sibnet', 'Sibnet'),
    blocked('streamwish', 'Streamwish'), blocked('uqload', 'Uqload'), blocked('sendvid', 'Sendvid')
  ].map((p) => normalizeProvider(p));
}

// Un épisode annoncé mais non vérifié n'a pas de ligne : cette fonction décrit ce qu'on peut afficher.
function describeEpisodes(entry, episodes, sources) {
  const eff = effectiveEntry(entry);
  const verified = episodes.filter((e) => e.entryId === entry.id).sort((a, b) => a.number - b.number);
  const withSource = new Set(sources.filter((s) => s.entryId === entry.id && s.enabled).map((s) => s.episodeNumber));
  return {
    announced: eff.episodesAnnounced == null ? null : eff.episodesAnnounced,
    verifiedCount: verified.length,
    unverifiedCount: eff.episodesAnnounced == null ? null : Math.max(0, eff.episodesAnnounced - verified.length),
    episodes: verified.map((e) => ({ number: e.number, title: e.title, airedAt: e.airedAt, hasSource: withSource.has(e.number) }))
  };
}

module.exports = {
  SCHEMA_VERSION, KINDS, RIGHTS, PROVIDER_STATUS, COLLECTIONS, CHECKS,
  normalizeSeries, normalizeEntry, normalizeEpisode, normalizeSource, normalizeProvider,
  effectiveEntry, seedProviders, describeEpisodes
};
