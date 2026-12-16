// Wesh : stockage du catalogue (étape 1).
// Deux supports : fichier local (DATA_DIR/catalog.json) ou Redis REST (Upstash) en tables de hachage,
// une table par collection (wesh_c_series, wesh_c_entries, ...). Une modification = une commande HSET/HDEL,
// envoyée en lot (pipeline) après un court délai : peu de commandes (quota gratuit : 500 000 par mois).
// Redis est un stockage durable (écriture sur disque) mais sans copie de secours garantie en gratuit :
// la vraie protection est la sauvegarde exportable (voir exportCatalog / replaceCatalog).
'use strict';
const fs = require('fs');
const path = require('path');
const { COLLECTIONS, SCHEMA_VERSION, seedProviders } = require('./catalog-schema');

function createStore(opts) {
  const dir = opts.dir;
  const url = opts.redisUrl || '';
  const token = opts.redisToken || '';
  const useRedis = !!(url && token);
  const prefix = 'wesh_c_';
  const data = {}; COLLECTIONS.forEach((c) => { data[c] = new Map(); });
  const dirty = new Map();          // "col\u0000id" -> {col,id,del}
  let timer = null;
  let flushing = Promise.resolve();
  let stats = { commands: 0 };

  async function call(path_, body) {
    const res = await fetch(url + path_, {
      method: 'POST', headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
      body: JSON.stringify(body), signal: AbortSignal.timeout(10000)
    });
    const out = await res.json().catch(() => ({}));
    if (!res.ok || (out && out.error)) throw new Error((out && out.error) || 'HTTP ' + res.status);
    return out;
  }
  async function cmd(command) { stats.commands++; return (await call('', command)).result; }
  async function pipeline(commands) {
    if (!commands.length) return [];
    stats.commands += commands.length;
    const out = await call('/pipeline', commands);
    const arr = Array.isArray(out) ? out : out.result || [];
    arr.forEach((r) => { if (r && r.error) throw new Error(r.error); });
    return arr;
  }
  function pairs(flat) {
    if (!flat) return [];
    if (Array.isArray(flat)) { const o = []; for (let i = 0; i + 1 < flat.length; i += 2) o.push([flat[i], flat[i + 1]]); return o; }
    return Object.entries(flat);
  }
  const file = () => path.join(dir, 'catalog.json');

  async function loadRaw() {
    if (useRedis) {
      const out = {};
      for (const c of COLLECTIONS) {
        let last;
        for (let i = 0; i < 4; i++) {
          try { out[c] = pairs(await cmd(['HGETALL', prefix + c])); last = null; break; }
          catch (e) { last = e; await new Promise((r) => setTimeout(r, 1500)); }
        }
        if (last) throw new Error('Catalogue injoignable : ' + last.message);   // on ne démarre pas : repartir de zéro écraserait le catalogue
      }
      return out;
    }
    let raw = null;
    try { fs.mkdirSync(dir, { recursive: true }); raw = fs.readFileSync(file(), 'utf8'); } catch (e) { /* première exécution */ }
    if (!raw) return {};
    const j = JSON.parse(raw);                                    // fichier illisible : on lève une erreur, on n'écrase rien
    const out = {};
    COLLECTIONS.forEach((c) => { out[c] = Object.entries((j && j[c]) || {}).map(([k, v]) => [k, JSON.stringify(v)]); });
    return out;
  }

  const api = {
    useRedis, stats,
    get(col, id) { return data[col].get(id); },
    list(col) { return [...data[col].values()]; },
    ids(col) { return [...data[col].keys()]; },
    count(col) { return data[col].size; },
    put(col, id, obj) { data[col].set(id, obj); dirty.set(col + '\u0000' + id, { col, id, del: false }); schedule(); },
    del(col, id) { data[col].delete(id); dirty.set(col + '\u0000' + id, { col, id, del: true }); schedule(); },

    async load() {
      const raw = await loadRaw();
      COLLECTIONS.forEach((c) => { data[c].clear(); (raw[c] || []).forEach(([k, v]) => { try { data[c].set(k, JSON.parse(v)); } catch (e) { throw new Error('Entrée illisible dans ' + c + ' : ' + k); } }); });
      await api.migrate();
    },

    // Migrations versionnées : chacune ne fait qu'AJOUTER (jamais de suppression de données existantes).
    async migrate() {
      const meta = data.meta.get('schema');
      const current = meta ? meta.version : 0;
      if (current > SCHEMA_VERSION) throw new Error('Le catalogue est plus récent que ce programme (version ' + current + ')');
      if (current < 1) {
        // v1 : fournisseurs de départ (ajoutés seulement s'ils n'existent pas), puis marqueur de version.
        seedProviders().forEach((p) => { if (!data.providers.has(p.id)) api.put('providers', p.id, p); });
        api.put('meta', 'schema', { version: 1, migratedAt: Date.now() });
        await api.flush();
      }
    },

    async flush() {
      if (timer) { clearTimeout(timer); timer = null; }
      flushing = flushing.then(async () => {
        if (!dirty.size) return;
        const batch = [...dirty.values()]; dirty.clear();
        try {
          if (useRedis) {
            await pipeline(batch.map((d) => d.del ? ['HDEL', prefix + d.col, d.id] : ['HSET', prefix + d.col, d.id, JSON.stringify(data[d.col].get(d.id))]));
          } else {
            const o = {}; COLLECTIONS.forEach((c) => { o[c] = Object.fromEntries(data[c]); });
            fs.mkdirSync(dir, { recursive: true });
            fs.writeFileSync(file() + '.tmp', JSON.stringify(o)); fs.renameSync(file() + '.tmp', file());
          }
        } catch (e) { batch.forEach((d) => dirty.set(d.col + '\u0000' + d.id, d)); console.error('Sauvegarde du catalogue impossible :', e.message); throw e; }
      });
      return flushing;
    },

    exportCatalog() {
      const o = {}; COLLECTIONS.forEach((c) => { o[c] = Object.fromEntries(data[c]); });
      return o;
    },

    // Remplace tout le catalogue (restauration). L'appelant a déjà validé le contenu.
    async replaceCatalog(cat) {
      await api.flush();
      const next = {}; COLLECTIONS.forEach((c) => { next[c] = new Map(Object.entries((cat && cat[c]) || {})); });
      // Pour Redis on supprime d'abord les champs absents de la nouvelle version.
      COLLECTIONS.forEach((c) => {
        for (const id of data[c].keys()) if (!next[c].has(id)) dirty.set(c + '\u0000' + id, { col: c, id, del: true });
      });
      COLLECTIONS.forEach((c) => { data[c] = next[c]; for (const id of next[c].keys()) dirty.set(c + '\u0000' + id, { col: c, id, del: false }); });
      await api.flush();
    }
  };

  function schedule() { if (!timer) timer = setTimeout(() => { timer = null; api.flush().catch(() => {}); }, useRedis ? 1500 : 300); }
  return api;
}

module.exports = { createStore };
