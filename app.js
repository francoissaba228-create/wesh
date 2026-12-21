// Wesh : interface (JavaScript pur, aucune dépendance).
(function () {
  'use strict';

  const view = document.getElementById('view');
  const state = { me: null, favIds: new Set(), es: null, cleanups: [], genres: [], next: '#/' };

  // ---------- Petits outils ----------
  function h(tag, attrs, ...kids) {
    const el = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs || {})) {
      if (k === 'class') el.className = v;
      else if (k === 'style') el.style.cssText = v;
      else if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
      else if (v !== false && v != null) el.setAttribute(k, v === true ? '' : v);
    }
    for (const kid of kids.flat()) {
      if (kid == null || kid === false) continue;
      el.append(kid.nodeType ? kid : document.createTextNode(String(kid)));
    }
    return el;
  }
  const ICONS = {
    search: '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="11" cy="11" r="7"/><path d="M20 20l-3.5-3.5"/></svg>',
    send: '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 3L10 14M21 3l-7 18-4-7-7-4z"/></svg>',
    play: '<svg width="16" height="16" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M7 4l13 8-13 8z"/></svg>',
    ext: '<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M14 4h6v6M20 4l-9 9M18 14v5a1 1 0 01-1 1H5a1 1 0 01-1-1V7a1 1 0 011-1h5"/></svg>'
  };
  function icon(name) {
    const s = document.createElement('span');
    s.style.display = 'inline-flex';
    s.innerHTML = ICONS[name]; // constantes internes uniquement
    return s;
  }
  const AVATAR_COLORS = ['#FFB86B', '#7CE0C3', '#FF8FA8', '#8EB8FF', '#C9A7FF', '#FFD66B', '#9BE08A'];
  function colorFor(name) { let n = 0; for (const ch of name) n = (n * 31 + ch.charCodeAt(0)) >>> 0; return AVATAR_COLORS[n % AVATAR_COLORS.length]; }
  function initials(name) { return name.replace(/[^\p{L}\p{N}]/gu, '').slice(0, 2).toUpperCase() || '?'; }
  function clock(ts) { return new Date(ts).toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' }); }
  function dateFr(ts) { return new Date(ts).toLocaleDateString('fr-FR', { day: 'numeric', month: 'long', year: 'numeric' }); }
  function safeUrl(u) { return typeof u === 'string' && /^https:\/\//i.test(u) ? u : null; }
  function mount(node) { view.replaceChildren(node); }
  function addCleanup(fn) { state.cleanups.push(fn); }
  function cleanup() {
    state.cleanups.splice(0).forEach((fn) => { try { fn(); } catch (e) { /* rien */ } });
    if (state.es) { state.es.close(); state.es = null; }
  }
  function mmss(s) { s = Math.max(0, Math.floor(s)); return String(Math.floor(s / 60)).padStart(2, '0') + ':' + String(s % 60).padStart(2, '0'); }
  function go(hash) { if (location.hash === hash) router(); else location.hash = hash; }

  async function api(path, method, body) {
    const opts = { method: method || 'GET', headers: { 'X-Requested-With': 'wesh' } };
    if (body !== undefined) { opts.headers['Content-Type'] = 'application/json'; opts.body = JSON.stringify(body); }
    const res = await fetch(path, opts);
    const data = await res.json().catch(() => ({}));
    if (!res.ok) { const err = new Error(data.error || 'Erreur'); err.code = data.code; err.status = res.status; throw err; }
    return data;
  }

  // Affiche : vraie image si disponible, sinon couleur et initiale.
  function poster(a, withTag) {
    const color = /^#[0-9a-f]{6}$/i.test(a.color || '') ? a.color : '#3A3560';
    const box = h('span', { class: 'poster', style: 'background:' + color }, h('span', { class: 'big', 'aria-hidden': 'true' }, (a.title || '?').charAt(0)));
    const src = safeUrl(a.cover);
    if (src) box.append(h('img', { src, alt: '', loading: 'lazy', onerror: (e) => e.target.remove() }));
    if (withTag && a.genres && a.genres[0]) box.append(h('span', { class: 'tag' }, a.genres[0]));
    return box;
  }
  function meta(a) {
    const parts = [];
    if (a.kindLabel) parts.push(a.kindLabel);
    if (a.episodes) parts.push(a.episodes + ' épisodes'); else if (a.status === 'RELEASING') parts.push('En cours');
    if (a.score) parts.push((a.score / 20).toFixed(1).replace('.', ',') + ' sur 5');
    return parts.join(' · ');
  }
  function cardLink(a) {
    return h('a', { class: 'card', href: '#/anime/' + a.id }, poster(a, true), h('span', { class: 't' }, a.title), h('span', { class: 'muted', style: 'font-size:12px' }, meta(a)));
  }
  function planBadge(u) { return h('span', { class: 'plan-badge' + (u.plan === 'premium' ? ' premium' : '') }, u.isAdmin ? 'ADMIN' : u.plan === 'premium' ? 'PREMIUM' : 'GRATUIT'); }

  // ---------- Compte ----------
  function updateNav() {
    document.getElementById('who-label').textContent = state.me ? state.me.username : 'Connexion';
    document.querySelector('[data-nav="profile"]').setAttribute('href', state.me ? '#/profil' : '#/connexion');
  }
  async function loadMe() {
    try {
      state.me = (await api('/api/me')).user;
      state.favIds = new Set((await api('/api/me/favorites')).map((f) => f.id));
    } catch (e) { state.me = null; state.favIds = new Set(); }
    updateNav();
  }
  function needLogin() {
    state.next = location.hash || '#/';
    location.hash = '#/connexion';
  }

  function viewAuth(mode) {
    const isNew = mode === 'register';
    const err = h('div', { class: 'alert', role: 'alert' });
    const user = h('input', { id: 'f-user', name: 'username', autocomplete: 'username', maxlength: '20', required: true, autocapitalize: 'none' });
    const pass = h('input', { id: 'f-pass', name: 'password', type: 'password', autocomplete: isNew ? 'new-password' : 'current-password', maxlength: '100', required: true });
    const submit = h('button', { class: 'btn primary', type: 'submit' }, isNew ? 'Créer mon compte' : 'Me connecter');
    const form = h('form', { class: 'panel auth', novalidate: true },
      h('h1', { style: 'font-size:26px' }, isNew ? 'Créer un compte' : 'Connexion'),
      h('p', { class: 'muted', style: 'margin:0' }, isNew ? 'Gratuit. Il te faut un compte pour rejoindre les salons et discuter.' : 'Content de te revoir.'),
      h('div', { class: 'field' }, h('label', { for: 'f-user' }, 'Pseudo'), user, isNew ? h('span', { class: 'hint' }, '3 à 20 caractères : lettres, chiffres, point, tiret.') : null),
      h('div', { class: 'field' }, h('label', { for: 'f-pass' }, 'Mot de passe'), pass, isNew ? h('span', { class: 'hint' }, 'Au moins 8 caractères.') : null),
      err, submit,
      h('a', { class: 'btn', href: isNew ? '#/connexion' : '#/inscription' }, isNew ? 'J\'ai déjà un compte' : 'Créer un compte'),
      isNew ? null : h('a', { class: 'btn', href: '#/mot-de-passe-oublie' }, 'Mot de passe oublié ?'));
    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      err.textContent = '';
      submit.disabled = true;
      try {
        const data = await api(isNew ? '/api/auth/register' : '/api/auth/login', 'POST', { username: user.value.trim(), password: pass.value });
        state.me = data.user;
        state.favIds = new Set((await api('/api/me/favorites')).map((f) => f.id));
        updateNav();
        const next = state.next || '#/';
        state.next = '#/';
        go(next === '#/connexion' || next === '#/inscription' ? '#/' : next);
      } catch (ex) { err.textContent = ex.message; submit.disabled = false; }
    });
    mount(form);
    user.focus();
  }

  // ---------- Accueil ----------
  function viewHome() {
    const hello = state.me
      ? h('div', { class: 'hello' }, h('h1', { style: 'font-size:30px' }, 'Salut ' + state.me.username),
        h('div', { class: 'row' }, planBadge(state.me), h('span', { class: 'muted' }, state.me.favorites + ' dans ma liste')))
      : h('div', { class: 'panel' }, h('h1', { style: 'font-size:28px' }, 'Regarde des animés avec ta communauté'),
        h('p', { class: 'muted', style: 'margin:0' }, 'Choisis un animé, ouvre un salon, et discute en direct avec les autres fans.'),
        h('div', { class: 'row' }, h('a', { class: 'btn primary', href: '#/inscription' }, 'Créer un compte'), h('a', { class: 'btn', href: '#/connexion' }, 'Connexion')));
    const liveBox = h('section', { class: 'stack', style: 'gap:10px', hidden: true });
    const favBox = h('section', { class: 'stack', style: 'gap:10px', hidden: true });
    const trendBox = h('section', { class: 'stack', style: 'gap:10px' }, h('h2', { style: 'font-size:20px' }, 'Tendance'), h('div', { class: 'empty', role: 'status' }, 'Chargement…'));
    mount(h('div', { class: 'stack' }, hello, liveBox, favBox, trendBox));

    api('/api/rooms').then((rooms) => {
      if (!rooms.length) return;
      liveBox.hidden = false;
      liveBox.replaceChildren(h('h2', { style: 'font-size:20px' }, 'Salons en direct'), ...rooms.map((r) => h('a', { class: 'live-item', href: '#/salon/' + r.id },
        h('span', { class: 'mini', style: 'background:' + (/^#[0-9a-f]{6}$/i.test(r.color || '') ? r.color : '#3A3560') }),
        h('span', { style: 'flex:1;min-width:0' }, h('span', { style: 'display:block;font-weight:600' }, r.title + ' · ép. ' + r.ep),
          h('span', { class: 'muted', style: 'font-size:12px' }, r.viewers + ' spectateur' + (r.viewers > 1 ? 's' : ''))),
        h('span', { class: 'badge-live' }, 'LIVE'))));
    }).catch(() => { /* rien */ });

    if (state.me && state.me.favorites) {
      api('/api/me/favorites').then((favs) => {
        if (!favs.length) return;
        favBox.hidden = false;
        favBox.replaceChildren(h('h2', { style: 'font-size:20px' }, 'Ma liste'),
          h('div', { class: 'rowx' }, favs.map((a) => h('a', { class: 'card', href: '#/anime/' + a.id }, poster(a, false), h('span', { class: 't' }, a.title)))));
      }).catch(() => { /* rien */ });
    }

    api('/api/anime?page=1').then((data) => {
      trendBox.replaceChildren(h('div', { class: 'row', style: 'justify-content:space-between' }, h('h2', { style: 'font-size:20px' }, 'Tendance'), h('a', { class: 'muted', href: '#/catalogue', style: 'min-height:44px;display:inline-flex;align-items:center' }, 'Tout le catalogue →')),
        h('div', { class: 'grid' }, data.items.slice(0, 12).map(cardLink)));
    }).catch((e) => {
      trendBox.replaceChildren(h('h2', { style: 'font-size:20px' }, 'Tendance'), h('div', { class: 'empty' }, e.message + '. ', h('button', { class: 'btn', type: 'button', onclick: router }, 'Réessayer')));
    });
  }

  // ---------- Catalogue ----------
  const catalog = { search: '', genre: '', items: [], page: 0, hasNext: false, token: 0 };

  function viewCatalog() {
    const gridBox = h('div');
    const more = h('button', { class: 'btn', type: 'button', hidden: true }, 'Voir plus');
    const status = h('div', { class: 'empty', role: 'status' });
    const chipsBox = h('div', { class: 'chips', role: 'group', 'aria-label': 'Filtrer par genre' });
    const input = h('input', { 'aria-label': 'Rechercher un animé', placeholder: 'Rechercher : One Piece, Naruto, 進撃の巨人…', value: catalog.search });
    let timer = null;

    function renderChips() {
      chipsBox.replaceChildren(...[''].concat(state.genres).map((g) => h('button', {
        class: 'chip', type: 'button', 'aria-pressed': String(g === catalog.genre),
        onclick: () => { catalog.genre = g; renderChips(); load(true); }
      }, g || 'Tous')));
    }
    function renderGrid() { gridBox.replaceChildren(h('div', { class: 'grid' }, catalog.items.map(cardLink))); more.hidden = !catalog.hasNext; }
    async function load(reset) {
      const token = ++catalog.token;
      if (reset) { catalog.items = []; catalog.page = 0; gridBox.replaceChildren(); more.hidden = true; }
      status.textContent = 'Chargement…';
      more.disabled = true;
      try {
        const qs = new URLSearchParams({ page: String(catalog.page + 1) });
        if (catalog.search) qs.set('search', catalog.search);
        if (catalog.genre) qs.set('genre', catalog.genre);
        const data = await api('/api/anime?' + qs.toString());
        if (token !== catalog.token) return;
        catalog.items = catalog.items.concat(data.items); catalog.page = data.page; catalog.hasNext = data.hasNext;
        status.textContent = catalog.items.length ? '' : 'Aucun animé ne correspond à cette recherche.';
        renderGrid();
      } catch (e) {
        if (token !== catalog.token) return;
        status.textContent = e.message + '. ';
        status.append(h('button', { class: 'btn', type: 'button', onclick: () => load(reset) }, 'Réessayer'));
      } finally { more.disabled = false; }
    }
    more.addEventListener('click', () => load(false));
    input.addEventListener('input', () => { clearTimeout(timer); timer = setTimeout(() => { catalog.search = input.value.trim(); load(true); }, 350); });
    addCleanup(() => clearTimeout(timer));
    mount(h('div', { class: 'stack' }, h('h1', { style: 'font-size:30px' }, 'Catalogue'), h('label', { class: 'search' }, icon('search'), input), chipsBox, gridBox, status, h('div', { style: 'text-align:center' }, more)));
    renderChips();
    if (catalog.items.length) { status.textContent = ''; renderGrid(); } else { load(true); }
  }

  // ---------- Fiche ----------
  // ---------- Éditeur de fiche (administrateur) ----------
  let editorOpen = false;
  function adminEditor(a, id, rerender, notice) {
    const box = h('section', { class: 'panel', id: 'ed-box', 'aria-label': 'Éditeur de la fiche' });
    const toggle = h('button', { class: 'btn', type: 'button' }, editorOpen ? 'Fermer l\'éditeur' : 'Modifier la fiche (administrateur)');
    const body = h('div', { class: 'stack', style: 'gap:16px' });
    if (!editorOpen) body.hidden = true;
    let loaded = false;
    toggle.addEventListener('click', () => {
      editorOpen = !editorOpen; body.hidden = !editorOpen; toggle.textContent = editorOpen ? 'Fermer l\'éditeur' : 'Modifier la fiche (administrateur)';
      if (editorOpen && !loaded) load();
    });
    const field = (label, input, hint) => h('div', { class: 'field' }, h('label', { for: input.id }, label), input, hint ? h('div', { class: 'muted', style: 'font-size:12px' }, hint) : null);
    const text = (idn, val, ph) => h('input', { id: idn, type: 'text', value: val || '', placeholder: ph || '', autocomplete: 'off', maxlength: '300' });
    const num = (idn, val, ph) => h('input', { id: idn, type: 'number', inputmode: 'numeric', value: val == null ? '' : val, placeholder: ph || '' });
    const area = (idn, val, ph) => { const t = h('textarea', { id: idn, placeholder: ph || '', maxlength: '4000', style: 'height:auto;min-height:120px;padding:12px 14px;line-height:1.4' }); t.value = val || ''; return t; };
    const toast = () => h('div', { class: 'toast', role: 'status' });
    async function send(path, payload, m, okTxt) {
      m.textContent = 'Enregistrement…';
      try { await api(path, 'POST', payload); editorOpen = true; await rerender(okTxt); }
      catch (e) { m.textContent = e.message; }
    }
    async function load() {
      body.replaceChildren(h('div', { class: 'muted' }, 'Chargement…'));
      let v;
      try { v = await api('/api/admin/entry?anime=' + id); } catch (e) { body.replaceChildren(h('div', { class: 'muted' }, e.message)); return; }
      loaded = true;
      const au = v.auto || {}, ma = v.manual || {};
      const at = au.titles || {}, mt = ma.titles || {}, ad = (au.description || {}), md = (ma.description || {});
      // 1. Corrections
      const mC = toast();
      const f = { fr: text('ed-fr', mt.fr, 'Ex. L\'Attaque des Titans'), en: text('ed-en', mt.en, at.en || ''), romaji: text('ed-ro', mt.romaji, at.romaji || ''), ja: text('ed-ja', mt.ja, at.ja || ''),
        desc: area('ed-desc', md.fr, 'Résumé en français'), cover: text('ed-cover', ma.cover, 'https://… (laisser vide : image AniList)'), year: num('ed-year', ma.year, au.year ? String(au.year) : ''), season: num('ed-season', v.seasonNumber, 'Ex. 2') };
      const saveBtn = h('button', { class: 'btn primary', type: 'button' }, 'Enregistrer les corrections');
      saveBtn.addEventListener('click', () => send('/api/admin/entry', { anilistId: a.id, seasonNumber: f.season.value,
        manual: { titles: { fr: f.fr.value, en: f.en.value, romaji: f.romaji.value, ja: f.ja.value }, description: { fr: f.desc.value }, cover: f.cover.value, year: f.year.value } }, mC, 'Corrections enregistrées.'));
      const sec1 = h('div', { class: 'stack', style: 'gap:10px' }, h('h3', { style: 'font-size:16px' }, 'Corrections manuelles'),
        h('div', { class: 'muted', style: 'font-size:13px' }, 'Un champ rempli remplace la valeur d\'AniList. Un champ vide retire la correction. Une mise à jour AniList ne l\'efface jamais.'),
        field('Titre en français', f.fr), field('Titre en anglais', f.en, 'AniList : ' + (at.en || '—')), field('Titre romaji', f.romaji, 'AniList : ' + (at.romaji || '—')), field('Titre japonais', f.ja, 'AniList : ' + (at.ja || '—')),
        field('Résumé en français', f.desc), field('Image (adresse https)', f.cover), field('Année', f.year, 'AniList : ' + (au.year || '—')), field('Numéro de saison', f.season, 'Laisse vide si ce n\'est pas une saison numérotée.'), saveBtn, mC);
      // 2. Série
      const mS = toast();
      const tgt = num('ed-target', '', 'Numéro AniList de l\'autre animé');
      const attach = h('button', { class: 'btn', type: 'button' }, 'Rattacher à sa série');
      attach.addEventListener('click', () => send('/api/admin/series', { anilistId: a.id, action: 'attach', targetAnilistId: tgt.value }, mS, 'Fiche rattachée à la série.'));
      let armSplit = false;
      const split = h('button', { class: 'btn', type: 'button' }, 'Séparer dans une nouvelle série');
      split.addEventListener('click', () => { if (!armSplit) { armSplit = true; split.textContent = 'Confirmer la séparation'; return; } send('/api/admin/series', { anilistId: a.id, action: 'split' }, mS, 'Fiche séparée dans une nouvelle série.'); });
      const members = (v.members || []).length ? v.members.map((m) => h('li', {}, m.title + ' (n°' + m.id + ', ' + m.kindLabel + (m.seasonNumber != null ? ', saison ' + m.seasonNumber : '') + ')')) : [h('li', { class: 'muted' }, 'Aucune autre fiche dans cette série.')];
      const sec2 = h('div', { class: 'stack', style: 'gap:10px' }, h('h3', { style: 'font-size:16px' }, 'Série et saisons'),
        h('div', { class: 'muted', style: 'font-size:13px' }, 'Fiches de la même série dans ton catalogue (numéro AniList = le nombre à la fin de l\'adresse de la fiche) :'), h('ul', { style: 'margin:0;padding-left:20px' }, members),
        field('Rattacher cette fiche à la série d\'un autre animé', tgt, 'Cet autre animé doit déjà avoir été ouvert dans l\'application.'), attach, split, mS);
      // 3. Épisodes vérifiés
      const mE = toast();
      const from = num('ed-from', '', 'De'), to = num('ed-to', '', 'À (facultatif)'), basis = text('ed-basis', '', 'Ex. liste officielle sur la page de l\'éditeur');
      const add = h('button', { class: 'btn primary', type: 'button' }, 'Déclarer ces épisodes vérifiés');
      add.addEventListener('click', () => send('/api/admin/episodes', { anilistId: a.id, from: from.value, to: to.value || from.value, basis: basis.value }, mE, 'Épisodes vérifiés ajoutés.'));
      const epList = (v.episodes || []).map((e) => {
        let armed = false;
        const del = h('button', { class: 'btn', type: 'button' }, 'Supprimer');
        del.addEventListener('click', () => { if (!armed) { armed = true; del.textContent = 'Confirmer'; return; } send('/api/admin/episodes/delete', { anilistId: a.id, number: e.number }, mE, 'Épisode ' + e.number + ' supprimé.'); });
        return h('div', { class: 'row', style: 'justify-content:space-between;align-items:center;gap:8px' },
          h('span', { style: 'min-width:0;font-size:13px' }, h('b', {}, 'Épisode ' + e.number), ' · ' + e.basis), del);
      });
      const sec3 = h('div', { class: 'stack', style: 'gap:10px' }, h('h3', { style: 'font-size:16px' }, 'Épisodes vérifiés'),
        h('div', { class: 'muted', style: 'font-size:13px' }, 'Déclare seulement des épisodes dont tu as vérifié l\'existence. La justification est obligatoire et reste visible uniquement des administrateurs.'),
        field('Du numéro', from), field('Au numéro', to), field('Justification', basis), add, mE,
        epList.length ? h('div', { class: 'stack', style: 'gap:8px' }, epList) : h('div', { class: 'muted', style: 'font-size:13px' }, 'Aucun épisode vérifié pour le moment.'));
      body.replaceChildren(sec1, sec2, sec3);
    }
    if (editorOpen) load();
    box.append(...[h('h2', { style: 'font-size:18px' }, 'Administration de la fiche'), notice ? h('div', { class: 'toast', role: 'status', style: 'color:var(--text);font-weight:600' }, '✓ ' + notice) : null, toggle, body].filter(Boolean));
    return box;
  }

  async function viewAnime(id, notice) {
    mount(h('div', { class: 'empty', role: 'status' }, 'Chargement…'));
    let a;
    try { a = await api('/api/anime/' + id); }
    catch (e) { mount(h('div', { class: 'empty' }, h('p', {}, e.message), h('a', { class: 'btn primary', href: '#/catalogue' }, 'Retour au catalogue'))); return; }
    try { await loadMe(); } catch (e) { /* visiteur */ }
    const isAdm = !!(state.me && state.me.isAdmin);
    const total = a.totalEpisodes || 0;
    const ei = a.episodesInfo || {};
    const verified = new Map((ei.episodes || []).map((e) => [e.number, e]));
    const badge = (txt, tone) => h('span', { style: 'font-size:12px;font-weight:600;border-radius:999px;padding:3px 10px;white-space:nowrap;' + (tone === 'ok' ? 'background:#1f4d3a;color:#bdf5d8' : tone === 'warn' ? 'background:var(--line);color:var(--text)' : 'border:1px dashed var(--line);color:var(--muted)') }, txt);
    function epRow(i) {
      const v = verified.get(i);
      const row = h('a', { class: 'ep', href: '#/salon/' + a.id + '-' + i }, h('span', { class: 'n' }, i),
        h('span', { style: 'flex:1;min-width:0' }, (v && v.title && (v.title.fr || v.title.en || v.title.romaji)) || 'Épisode ' + i),
        v ? (v.hasSource ? badge('Source disponible', 'ok') : badge('Aucune source vidéo', 'warn')) : badge('Non vérifié', 'none'));
      if (v && v.hasSource) {
        return h('div', { class: 'stack', style: 'gap:6px' }, row,
          h('div', { class: 'row' }, v.sources.map((s) => h('a', { class: 'btn', href: safeUrl(s.url), target: '_blank', rel: 'noopener noreferrer' }, s.label + (s.language ? ' · ' + s.language : ''), icon('ext')))));
      }
      return row;
    }
    function listBox(numbers) {
      let shown = 50;
      const box = h('div', { class: 'eps' });
      const more = h('button', { class: 'btn', type: 'button', onclick: () => { shown += 100; paint(); } }, "Afficher plus d'épisodes");
      function paint() {
        const n = Math.min(shown, numbers.length);
        box.replaceChildren(...numbers.slice(0, n).map(epRow), ...(n < numbers.length ? [more] : []));
      }
      paint();
      return box;
    }
    const verifiedNums = [...verified.keys()].sort((x, y) => x - y);
    const unverifiedNums = []; for (let i = 1; i <= total; i++) if (!verified.has(i)) unverifiedNums.push(i);
    const unverBox = h('div', { class: 'stack', style: 'gap:10px' });
    function showUnver() { unverBox.replaceChildren(listBox(unverifiedNums)); }
    const unverToggle = h('button', { class: 'btn', type: 'button', onclick: () => { unverToggle.remove(); showUnver(); } }, 'Voir les ' + unverifiedNums.length + ' épisodes annoncés (non vérifiés)');
    if (!verifiedNums.length) showUnver(); else unverBox.append(unverToggle);
    const sourceLine = ei.sourceCount > 0
      ? h('span', { class: 'pill', style: 'background:#1f4d3a;color:#bdf5d8' }, ei.sourceCount + ' épisode' + (ei.sourceCount > 1 ? 's' : '') + ' avec source')
      : h('span', { class: 'pill', style: 'border:1px dashed var(--muted);background:transparent;color:var(--muted)' }, 'Aucune source vidéo');
    const epNote = ei.announced != null
      ? 'Nombre annoncé : ' + ei.announced + ' · épisodes vérifiés : ' + (ei.verifiedCount || 0) + '. Seuls les épisodes « vérifiés » ont été contrôlés par l\'administrateur. Les autres suivent le nombre annoncé : ils ne prouvent pas qu\'une vidéo existe.'
      : 'Nombre d\'épisodes non annoncé : aucune liste vérifiée pour le moment.';
    const links = a.watch.length
      ? a.watch.map((l) => h('a', { class: 'btn', href: safeUrl(l.url), target: '_blank', rel: 'noopener noreferrer' }, l.site, icon('ext')))
      : [h('span', { class: 'muted' }, "Aucune plateforme officielle n'est indiquée pour cet animé.")];

    const q = encodeURIComponent(a.title);
    const SEARCH = [
      ['Crunchyroll', 'https://www.crunchyroll.com/search?q=' + q],
      ['Netflix', 'https://www.netflix.com/search?q=' + q],
      ['Prime Video', 'https://www.primevideo.com/search/?phrase=' + q],
      ['YouTube', 'https://www.youtube.com/results?search_query=' + q + '+anime+officiel']
    ];
    const searchLinks = h('div', { class: 'stack', style: 'gap:8px' }, h('h2', { style: 'font-size:18px' }, 'Chercher sur les plateformes'),
      h('div', { class: 'row' }, SEARCH.map(([n, u]) => h('a', { class: 'btn', href: u, target: '_blank', rel: 'noopener noreferrer' }, n, icon('ext')))),
      h('div', { class: 'muted', style: 'font-size:12px' }, "Ouvre la recherche de cet animé sur chaque plateforme. Selon ton pays et ton abonnement, il peut ne pas y être."));
    const REL = { PREQUEL: 'Avant', PARENT: 'Série principale', LINKED: 'Même série', SEQUEL: 'Après', SIDE_STORY: 'Histoire parallèle', SPIN_OFF: 'Dérivé', ALTERNATIVE: 'Autre version', SUMMARY: 'Résumé' };
    const SIDE = ['SPIN_OFF', 'SIDE_STORY', 'ALTERNATIVE', 'SUMMARY'];
    const GROUPS = [['Saisons et séries', (r) => r.kind === 'tv' && !SIDE.includes(r.relation)], ['Films', (r) => r.kind === 'movie'], ['OAV et ONA', (r) => r.kind === 'ova' || r.kind === 'ona'],
      ['Spéciaux et clips', (r) => r.kind === 'special' || r.kind === 'music'], ['Dérivés et histoires parallèles', (r) => r.kind === 'tv' && SIDE.includes(r.relation)]];
    const relBlocks = GROUPS.map(([label, test]) => {
      const list = (a.related || []).filter(test).sort((x, y) => (x.year || 0) - (y.year || 0));
      if (!list.length) return null;
      return h('div', { class: 'stack', style: 'gap:6px' }, h('div', { class: 'muted', style: 'font-size:13px' }, label),
        h('div', { class: 'row' }, list.map((r) => h('a', { class: 'btn', href: '#/anime/' + r.id }, r.title + (r.year ? ' (' + r.year + ')' : '') + ' · ' + (r.seasonNumber != null ? 'Saison ' + r.seasonNumber : (REL[r.relation] || ''))))));
    }).filter(Boolean);
    const seasons = relBlocks.length ? h('div', { class: 'stack', style: 'gap:8px' }, h('h2', { style: 'font-size:18px' }, 'Saisons, films et suites'), ...relBlocks) : null;
    const ti = a.titles || {};
    const otherTitles = [['Français', ti.fr], ['Anglais', ti.en], ['Romaji', ti.romaji], ['Japonais', ti.ja]].filter(([, v]) => v && v !== a.title);
    const titlesBox = otherTitles.length ? h('div', { class: 'muted', style: 'font-size:13px' }, otherTitles.map(([l, v], i) => h('div', {}, l + ' : ' + v))) : null;
    const favMsg = h('div', { class: 'alert', role: 'alert' });
    const favBtn = h('button', { class: 'btn', type: 'button' });
    function paintFav() { favBtn.textContent = state.favIds.has(a.id) ? 'Dans ma liste ✓' : 'Ajouter à ma liste'; favBtn.setAttribute('aria-pressed', String(state.favIds.has(a.id))); }
    favBtn.addEventListener('click', async () => {
      if (!state.me) { needLogin(); return; }
      favMsg.textContent = ''; favMsg.replaceChildren();
      try {
        const on = state.favIds.has(a.id);
        const data = on ? await api('/api/me/favorites/' + a.id, 'DELETE') : await api('/api/me/favorites', 'POST', { id: a.id });
        state.favIds = new Set(data.favorites.map((f) => f.id));
        state.me.favorites = data.favorites.length;
        paintFav();
      } catch (e) {
        if (e.code === 'login') { needLogin(); return; }
        favMsg.append(e.message + ' ');
        if (e.code === 'plan_limit') favMsg.append(h('a', { href: '#/premium', style: 'text-decoration:underline' }, 'Voir le premium'));
      }
    });
    paintFav();

    const epNum = h('input', { type: 'number', min: '1', value: '1', 'aria-label': "Numéro d'épisode", style: 'width:96px;height:44px;padding:0 12px;border:1px solid var(--line);border-radius:12px;background:var(--bg-deep);color:var(--text);font:inherit' });
    const pills = [];
    a.genres.slice(0, 4).forEach((g) => pills.push(h('span', { class: 'pill' }, g)));
    if (a.kindLabel) pills.push(h('span', { class: 'pill' }, a.kindLabel));
    pills.push(sourceLine);
    if (a.year) pills.push(h('span', { class: 'pill' }, a.year));
    if (a.studio) pills.push(h('span', { class: 'pill' }, a.studio));
    const rest = meta(a).replace(a.kindLabel || '', '').replace(/^ · /, ''); if (rest) pills.push(h('span', { class: 'pill' }, rest));

    mount(h('div', { class: 'stack' },
      h('a', { href: '#/catalogue', class: 'muted', style: 'min-height:44px;display:inline-flex;align-items:center' }, '← Catalogue'),
      h('div', { class: 'detail' }, poster(a, false),
        h('div', { class: 'info' },
          h('h1', { style: 'font-size:34px' }, a.title),
          titlesBox,
          h('div', { class: 'row', style: 'gap:8px' }, pills),
          h('p', { class: 'desc' }, a.description || 'Pas de résumé disponible.'),
          a.nextEpisode ? h('div', { class: 'muted' }, 'Prochain épisode (n°' + a.nextEpisode.episode + ') : ' + new Date(a.nextEpisode.airingAt * 1000).toLocaleString('fr-FR', { dateStyle: 'long', timeStyle: 'short' })) : null,
          h('div', { class: 'row' }, favBtn), favMsg, seasons,
          searchLinks,
          h('div', { class: 'stack', style: 'gap:8px' }, h('h2', { style: 'font-size:18px' }, 'Où regarder'), h('div', { class: 'row' }, links),
            h('div', { class: 'muted', style: 'font-size:12px' }, 'Liens vers les plateformes officielles. YouTube propose souvent des extraits ou bandes-annonces, pas l’animé complet. Wesh ne diffuse pas les épisodes : chacun les regarde sur sa plateforme, et le salon garde tout le monde au même moment.')),
          total ? h('div', { class: 'row' }, h('a', { class: 'btn primary', href: '#/salon/' + a.id + '-1' }, icon('play'), 'Ouvrir un salon (épisode 1)'))
            : h('form', { class: 'row', onsubmit: (e) => { e.preventDefault(); location.hash = '#/salon/' + a.id + '-' + Math.max(1, Math.min(99999, parseInt(epNum.value, 10) || 1)); } },
              h('label', { class: 'muted' }, 'Épisode '), epNum, h('button', { class: 'btn primary', type: 'submit' }, icon('play'), 'Ouvrir un salon')))),
      (total || verifiedNums.length) ? h('section', { class: 'stack', style: 'gap:12px' },
        h('h2', { style: 'font-size:20px' }, 'Épisodes'),
        h('div', { class: 'muted', style: 'font-size:13px' }, epNote),
        verifiedNums.length ? h('div', { class: 'stack', style: 'gap:8px' }, h('h3', { style: 'font-size:16px' }, 'Épisodes vérifiés (' + verifiedNums.length + ')'), listBox(verifiedNums)) : null,
        unverifiedNums.length ? h('div', { class: 'stack', style: 'gap:8px' }, h('h3', { style: 'font-size:16px' }, 'Annoncés, non vérifiés (' + unverifiedNums.length + ')'), unverBox) : null) : null,
      isAdm ? adminEditor(a, id, (okMsg) => viewAnime(id, okMsg), notice) : null));
    if (notice) { const eb = document.getElementById('ed-box'); if (eb) eb.scrollIntoView(); }
  }

  // ---------- Temps réel et chat ----------
  function connect(roomId, on) {
    if (state.es) state.es.close();
    const qs = new URLSearchParams();
    if (roomId) qs.set('room', roomId);
    const es = new EventSource('/api/stream?' + qs.toString());
    state.es = es;
    for (const [evt, fn] of Object.entries(on)) es.addEventListener(evt, (e) => fn(JSON.parse(e.data)));
  }
  function chatPanel(getTopic, label) {
    const log = h('div', { class: 'chat-log', role: 'log', 'aria-live': 'polite', 'aria-label': label });
    const input = h('input', { 'aria-label': 'Écrire un message', placeholder: 'Écrire un message', maxlength: '500', autocomplete: 'off' });
    const error = h('div', { class: 'toast', style: 'padding:0 14px', role: 'status' });
    const form = h('form', { class: 'chat-form' }, input, h('button', { type: 'submit', 'aria-label': 'Envoyer' }, icon('send')));
    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      const text = input.value.trim();
      if (!text) return;
      input.value = ''; error.textContent = '';
      try { await api('/api/chat', 'POST', { topic: getTopic(), text }); } catch (err) { error.textContent = err.message; input.value = text; }
    });
    function line(m) {
      return h('div', { class: 'msg' }, h('span', { class: 'avatar', 'aria-hidden': 'true', style: 'background:' + colorFor(m.name) }, initials(m.name)),
        h('div', { style: 'min-width:0' }, h('div', {}, h('span', { class: 'who' }, m.name), h('span', { class: 'time' }, clock(m.at))), h('div', { class: 'text' }, m.text)));
    }
    return {
      el: h('div', { class: 'chat' }, log, error, form),
      set(list) { log.replaceChildren(...(list.length ? list.map(line) : [h('div', { class: 'empty' }, 'Aucun message pour le moment. Lance la discussion !')])); log.scrollTop = log.scrollHeight; },
      add(m) { if (log.querySelector('.empty')) log.replaceChildren(); const near = log.scrollHeight - log.scrollTop - log.clientHeight < 80; log.append(line(m)); if (near) log.scrollTop = log.scrollHeight; }
    };
  }

  // ---------- Salon ----------
  async function viewRoom(roomId) {
    const m = /^(\d+)-(\d+)$/.exec(roomId || '');
    if (!m) return viewNotFound();
    const animeId = Number(m[1]); const ep = Number(m[2]);
    mount(h('div', { class: 'empty', role: 'status' }, 'Ouverture du salon…'));
    let a, info;
    try { a = await api('/api/anime/' + animeId); } catch (e) { return viewNotFound(); }
    try { info = (await api('/api/rooms/join', 'POST', { room: roomId })).room; }
    catch (e) {
      if (e.code === 'login') { needLogin(); return; }
      mount(h('div', { class: 'panel auth' }, h('h1', { style: 'font-size:24px' }, e.code === 'room_full' ? 'Salon complet' : 'Salon indisponible'), h('p', { style: 'margin:0' }, e.message),
        h('div', { class: 'row' }, e.code === 'plan_limit' || e.code === 'room_full' ? h('a', { class: 'btn primary', href: '#/premium' }, 'Voir le premium') : null, h('a', { class: 'btn', href: '#/anime/' + a.id }, 'Retour'))));
      return;
    }

    const clockEl = h('div', { class: 'big-clock', 'aria-live': 'off' }, '00:00');
    const sub = h('div', { class: 'muted' }, 'Prêt');
    const toast = h('div', { class: 'toast', role: 'status' }, 'Connexion au salon…');
    const viewers = h('div', { class: 'viewers', 'aria-label': 'Spectateurs dans le salon' });
    const count = h('span', { class: 'pill' }, '1/' + info.cap);
    const chat = chatPanel(() => 'r:' + roomId, 'Chat du salon');
    const playBtn = h('button', { class: 'btn primary', type: 'button' });
    let st = { playing: false, position: 0, receivedAt: Date.now() };

    function pos() { return st.position + (st.playing ? (Date.now() - st.receivedAt) / 1000 : 0); }
    function tick() {
      const p = pos();
      if (p < 0) { clockEl.textContent = String(Math.ceil(-p)); sub.textContent = 'À zéro, appuyez sur lecture sur votre plateforme'; }
      else { clockEl.textContent = mmss(p); sub.textContent = st.playing ? 'En lecture : tout le salon est au même point' : (p === 0 ? 'Prêt : lance le décompte' : 'En pause'); }
      playBtn.replaceChildren(st.playing ? 'Pause pour tous' : (p > 0 ? 'Reprendre pour tous' : 'Lancer pour tous'));
    }
    function send(action, position) { api('/api/playback', 'POST', { room: roomId, action, position }).catch((e) => { toast.textContent = e.message; }); }
    playBtn.addEventListener('click', () => { const p = pos(); if (st.playing) send('pause', Math.max(0, p)); else if (p > 0) send('play', p); else send('play', -10); });
    function showViewers(names) { count.textContent = names.length + '/' + info.cap; viewers.replaceChildren(...names.map((n) => h('span', { class: 'pill' }, n))); }
    function apply(p) {
      st = { playing: p.playing, position: p.position, receivedAt: Date.now() };
      if (p.by && !p.heartbeat) toast.textContent = p.by + (p.playing ? ' a lancé le minuteur.' : ' a mis en pause.');
      tick();
    }
    const links = a.watch.length
      ? a.watch.map((l) => h('a', { class: 'btn', href: safeUrl(l.url), target: '_blank', rel: 'noopener noreferrer' }, l.site, icon('ext')))
      : [h('span', { class: 'muted' }, 'Aucune plateforme officielle indiquée.')];

    mount(h('div', { class: 'room' }, h('div', { class: 'main' },
      h('div', { class: 'timer-card' }, h('div', { class: 'row' }, h('span', { class: 'badge-live' }, 'SALON'), count), h('h1', { style: 'font-size:24px' }, a.title + ' · Épisode ' + ep),
        clockEl, sub, h('div', { class: 'row' }, playBtn, h('button', { class: 'btn', type: 'button', onclick: () => send('seek', 0) }, 'Remettre à zéro')), toast),
      h('div', { class: 'stack', style: 'gap:8px' }, h('h2', { style: 'font-size:18px' }, 'Comment regarder ensemble'),
        h('ol', { class: 'steps' }, h('li', {}, "Chacun ouvre l'épisode " + ep + ' sur sa plateforme officielle (liens ci-dessous).'),
          h('li', {}, 'Quelqu\'un lance le décompte. À zéro, tout le monde appuie sur lecture.'), h('li', {}, "Si on met en pause, le minuteur du salon s'arrête pour tous.")),
        h('div', { class: 'row' }, links)),
      viewers,
      h('div', { class: 'row' }, ep > 1 ? h('a', { class: 'btn', href: '#/salon/' + a.id + '-' + (ep - 1) }, 'Épisode précédent') : null,
        (!a.totalEpisodes || ep < a.totalEpisodes) ? h('a', { class: 'btn', href: '#/salon/' + a.id + '-' + (ep + 1) }, 'Épisode suivant') : null,
        h('a', { class: 'btn', href: '#/anime/' + a.id }, 'Quitter le salon'))),
      chat.el));

    connect(roomId, {
      init(data) { chat.set(data.room.chat); showViewers(data.names); apply(data.room.playback); toast.textContent = 'Connecté. Tout le salon voit le même minuteur.'; },
      chat(data) { if (data.topic === 'r:' + roomId) chat.add(data.msg); },
      playback(p) { apply(p); },
      presence(data) { showViewers(data.names); }
    });
    const timer = setInterval(tick, 250);
    addCleanup(() => clearInterval(timer));
    tick();
  }

  // ---------- Communauté ----------
  function viewCommunity() {
    const names = { general: 'général', spoilers: 'spoilers', theories: 'théories' };
    const blurb = {
      general: "Salon général : parle d'animés, organise des soirées, partage tes coups de coeur.",
      spoilers: 'Zone spoilers : ici on peut tout dire. Tu es prévenu.',
      theories: 'Théories : devine la suite, débats, et défends ton avis.'
    };
    const store = { general: [], spoilers: [], theories: [] };
    let current = 'general';
    const chat = chatPanel(() => 'c:' + current, 'Discussion de la communauté');
    const tabs = h('div', { class: 'chips', role: 'group', 'aria-label': 'Salons textuels' });
    const intro = h('p', { class: 'muted', style: 'margin:0' }, blurb.general);
    function renderTabs() {
      tabs.replaceChildren(...Object.keys(names).map((k) => h('button', { class: 'chip', type: 'button', 'aria-pressed': String(k === current),
        onclick: () => { current = k; renderTabs(); chat.set(store[k]); intro.textContent = blurb[k]; } }, '# ' + names[k])));
    }
    renderTabs();
    mount(h('div', { class: 'stack community-chat' }, h('div', {}, h('h1', { style: 'font-size:30px' }, 'Communauté'), h('div', { class: 'muted' }, 'Discute avec les autres fans')), tabs, intro, chat.el));
    connect(null, {
      init(data) { Object.assign(store, data.channels); chat.set(store[current]); },
      chat(data) { if (!data.topic.startsWith('c:')) return; const k = data.topic.slice(2); store[k].push(data.msg); if (k === current) chat.add(data.msg); }
    });
  }

  // ---------- Profil ----------
  async function viewProfile() {
    await loadMe();
    const u = state.me;
    if (!u) { needLogin(); return; }
    const bioInput = h('input', { id: 'f-bio', maxlength: '160', value: u.bio, placeholder: 'Ton animé préféré, ta devise…' });
    const bioMsg = h('div', { class: 'toast', role: 'status' });
    const bioForm = h('form', { class: 'field', onsubmit: async (e) => {
      e.preventDefault();
      try { state.me = (await api('/api/me', 'PATCH', { bio: bioInput.value })).user; bioMsg.textContent = 'Enregistré.'; } catch (ex) { bioMsg.textContent = ex.message; }
    } }, h('label', { for: 'f-bio' }, 'Ma phrase de profil'), bioInput, h('div', { class: 'row' }, h('button', { class: 'btn', type: 'submit' }, 'Enregistrer'), bioMsg));
    const mustBanner = u.mustChange ? h('div', { class: 'notice' }, 'Tu utilises un mot de passe temporaire. Change-le ci-dessous.') : null;
    const pwCur = h('input', { id: 'pw-cur', type: 'password', autocomplete: 'current-password', maxlength: '100' });
    const pwNew = h('input', { id: 'pw-new', type: 'password', autocomplete: 'new-password', maxlength: '100' });
    const pwMsg = h('div', { class: 'toast', role: 'status' });
    const pwForm = h('form', { class: 'stack', style: 'gap:10px', novalidate: true, onsubmit: async (e) => {
      e.preventDefault(); pwMsg.textContent = '';
      try { state.me = (await api('/api/me/password', 'POST', { current: pwCur.value, password: pwNew.value })).user; pwCur.value = ''; pwNew.value = ''; pwMsg.textContent = 'Mot de passe changé.'; if (mustBanner) mustBanner.remove(); }
      catch (ex) { pwMsg.textContent = ex.message; }
    } }, h('h2', { style: 'font-size:18px' }, 'Changer mon mot de passe'),
      h('div', { class: 'field' }, h('label', { for: 'pw-cur' }, 'Mot de passe actuel'), pwCur),
      h('div', { class: 'field' }, h('label', { for: 'pw-new' }, 'Nouveau mot de passe'), pwNew, h('span', { class: 'hint' }, 'Au moins 8 caractères.')),
      h('div', { class: 'row' }, h('button', { class: 'btn', type: 'submit' }, 'Changer'), pwMsg));
    const lim = u.limits;
    const usage = [
      'Salons créés cette semaine : ' + u.roomsThisWeek + (lim.roomsPerWeek == null ? ' (illimité)' : ' sur ' + lim.roomsPerWeek),
      'Places par salon : ' + lim.roomViewers,
      'Ma liste : ' + u.favorites + ' sur ' + lim.favorites
    ];
    const favBox = h('section', { class: 'stack', style: 'gap:10px' });
    mount(h('div', { class: 'stack' },
      h('div', { class: 'profile-head' }, h('span', { class: 'avatar', 'aria-hidden': 'true', style: 'background:' + colorFor(u.username) }, initials(u.username)),
        h('div', {}, h('h1', { style: 'font-size:26px' }, u.username), h('div', { class: 'row', style: 'gap:8px' }, planBadge(u), h('span', { class: 'muted', style: 'font-size:13px' }, 'Membre depuis le ' + dateFr(u.createdAt))))),
      mustBanner,
      u.bio ? h('p', { style: 'margin:0' }, u.bio) : null,
      h('section', { class: 'panel' }, h('h2', { style: 'font-size:18px' }, u.isAdmin ? 'Forfait administrateur' : u.plan === 'premium' ? 'Forfait premium' : 'Forfait gratuit'),
        u.plan === 'premium' && u.premiumUntil ? h('div', { class: 'muted' }, 'Actif jusqu\'au ' + dateFr(u.premiumUntil)) : null,
        h('ul', { style: 'margin:0;padding-left:20px' }, usage.map((t) => h('li', {}, t))),
        u.plan === 'premium' ? null : h('div', { class: 'row' }, h('a', { class: 'btn primary', href: '#/premium' }, 'Passer premium'))),
      h('section', { class: 'panel' }, bioForm),
      h('section', { class: 'panel' }, pwForm),
      favBox,
      h('div', { class: 'row' }, u.isAdmin ? h('a', { class: 'btn', href: '#/admin' }, 'Administration') : null,
        h('button', { class: 'btn', type: 'button', onclick: async () => { try { await api('/api/auth/logout', 'POST', {}); } catch (e) { /* rien */ } state.me = null; state.favIds = new Set(); updateNav(); go('#/'); } }, 'Me déconnecter'))));
    api('/api/me/favorites').then((favs) => {
      favBox.replaceChildren(h('h2', { style: 'font-size:20px' }, 'Ma liste (' + favs.length + ')'),
        favs.length ? h('div', { class: 'grid' }, favs.map((a) => h('a', { class: 'card', href: '#/anime/' + a.id }, poster(a, false), h('span', { class: 't' }, a.title))))
          : h('div', { class: 'muted' }, 'Ta liste est vide. Ouvre la fiche d\'un animé et appuie sur « Ajouter à ma liste ».'));
    }).catch(() => { /* rien */ });
  }

  // ---------- Premium ----------
  async function viewPremium() {
    let plans = { free: { roomsPerWeek: 3, roomViewers: 5, favorites: 20 }, premium: { roomsPerWeek: null, roomViewers: 50, favorites: 500 } };
    try { plans = await api('/api/plans'); } catch (e) { /* valeurs par défaut */ }
    const val = (n) => n == null ? 'Illimités' : String(n);
    const rows = [['Salons créés par semaine', val(plans.free.roomsPerWeek), val(plans.premium.roomsPerWeek)], ['Personnes par salon', plans.free.roomViewers, plans.premium.roomViewers], ['Animés dans ma liste', plans.free.favorites, plans.premium.favorites], ['Badge premium', 'Non', 'Oui']];
    const msg = h('div', { class: 'toast', role: 'status' });
    const ask = h('button', { class: 'btn primary', type: 'button' }, 'Demander le premium');
    ask.addEventListener('click', async () => {
      if (!state.me) { needLogin(); return; }
      ask.disabled = true;
      try { await api('/api/me/premium-request', 'POST', {}); msg.textContent = 'Demande envoyée. Nous activons ton premium dès que possible.'; } catch (e) { msg.textContent = e.message; ask.disabled = false; }
    });
    mount(h('div', { class: 'stack auth', style: 'max-width:640px' },
      h('h1', { style: 'font-size:30px' }, 'Wesh Premium'), h('p', { class: 'muted', style: 'margin:0' }, 'Plus de salons, plus de places, une liste plus grande.'),
      h('div', { class: 'scroll-x' }, h('table', { class: 'compare' }, h('thead', {}, h('tr', {}, h('th', { scope: 'col' }, ''), h('th', { scope: 'col' }, 'Gratuit'), h('th', { scope: 'col', class: 'prem' }, 'Premium'))),
        h('tbody', {}, rows.map((r) => h('tr', {}, h('th', { scope: 'row', style: 'font-weight:500' }, r[0]), h('td', {}, r[1]), h('td', { class: 'prem' }, r[2])))))),
      h('div', { class: 'notice' }, 'Le paiement en ligne (mobile money) n\'est pas encore branché. Envoie une demande : l\'administrateur active ton premium à la main.'),
      h('div', { class: 'row' }, ask, msg)));
  }

  // ---------- Administration ----------
  async function viewAdmin() {
    await loadMe();
    if (!state.me || !state.me.isAdmin) { mount(h('div', { class: 'empty' }, h('p', {}, 'Cette page est réservée aux administrateurs.'), h('a', { class: 'btn primary', href: '#/' }, 'Retour'))); return; }
    const list = h('div', { class: 'stack', style: 'gap:8px' });
    const msg = h('div', { class: 'toast', role: 'status' });
    async function grant(username, days) {
      try { const r = await api('/api/admin/premium', 'POST', { username, days }); msg.textContent = r.user.username + ' : ' + (r.user.plan === 'premium' ? 'premium jusqu\'au ' + dateFr(r.user.premiumUntil) : 'forfait gratuit'); load(); }
      catch (e) { msg.textContent = e.message; }
    }
    async function load() {
      try {
        const reqs = await api('/api/admin/requests');
        list.replaceChildren(...(reqs.length ? reqs.map((r) => h('div', { class: 'req' }, h('span', {}, h('b', {}, r.username), ' · ', dateFr(r.at), r.message ? ' · ' + r.message : ''),
          h('button', { class: 'btn primary', type: 'button', onclick: () => grant(r.username, 30) }, 'Activer 30 jours'))) : [h('div', { class: 'muted' }, 'Aucune demande en attente.')]));
      } catch (e) { list.textContent = e.message; }
    }
    const nameIn = h('input', { id: 'a-user', placeholder: 'Pseudo', autocapitalize: 'none' });
    const daysIn = h('input', { id: 'a-days', type: 'number', min: '0', value: '30' });
    // --- Mot de passe oublié d'un membre ---
    const rpUser = h('input', { id: 'rp-user', placeholder: 'Pseudo du membre', autocomplete: 'off', autocapitalize: 'none' });
    const rpMsg = h('div', { class: 'toast', role: 'status' });
    const rpBtn = h('button', { class: 'btn', type: 'button' }, 'Donner un mot de passe temporaire');
    rpBtn.addEventListener('click', async () => {
      rpMsg.textContent = '';
      try { const r = await api('/api/admin/reset-password', 'POST', { username: rpUser.value.trim() }); rpMsg.textContent = r.username + ' : mot de passe temporaire « ' + r.temporaryPassword + ' ». Envoie-le-lui en privé. Il ne sera plus affiché.'; rpUser.value = ''; }
      catch (e) { rpMsg.textContent = e.message; }
    });
    // --- Sauvegarde et restauration ---
    const bkInfo = h('div', { class: 'muted', style: 'font-size:13px' }, 'Chargement…');
    const bkMsg = h('div', { class: 'toast', role: 'status' });
    async function loadStorage() {
      try {
        const s = await api('/api/admin/storage');
        bkInfo.textContent = 'Stockage : ' + (s.backend === 'redis' ? 'Redis (base externe)' : 'fichier local') + ' · comptes : ' + s.accounts + ' · séries : ' + s.counts.series + ' · fiches : ' + s.counts.entries + ' · épisodes vérifiés : ' + s.counts.episodes + ' · sources vidéo : ' + s.counts.sources;
      } catch (e) { bkInfo.textContent = e.message; }
    }
    async function download(scope) {
      bkMsg.textContent = 'Préparation…';
      try {
        const r = await fetch('/api/admin/backup?scope=' + scope, { credentials: 'same-origin' });
        if (!r.ok) throw new Error('Téléchargement impossible');
        const blob = await r.blob();
        const a = document.createElement('a');
        a.href = URL.createObjectURL(blob);
        a.download = 'wesh-sauvegarde-' + scope + '-' + new Date().toISOString().slice(0, 10) + '.json';
        document.body.appendChild(a); a.click(); a.remove();
        setTimeout(() => URL.revokeObjectURL(a.href), 10000);
        bkMsg.textContent = 'Sauvegarde téléchargée. Garde-la en lieu sûr.';
      } catch (e) { bkMsg.textContent = e.message; }
    }
    const fileIn = h('input', { id: 'bk-file', type: 'file', accept: 'application/json,.json' });
    const confirmIn = h('input', { id: 'bk-confirm', placeholder: 'Écris RESTAURER pour confirmer', autocomplete: 'off' });
    const restoreBtn = h('button', { class: 'btn', type: 'button', disabled: 'true' }, 'Restaurer');
    let pending = null;
    fileIn.addEventListener('change', async () => {
      pending = null; restoreBtn.disabled = true; bkMsg.textContent = '';
      const f = fileIn.files && fileIn.files[0];
      if (!f) return;
      try {
        const backup = JSON.parse(await f.text());
        const r = await api('/api/admin/restore', 'POST', { backup, dryRun: true });
        pending = backup; restoreBtn.disabled = false;
        const c = r.summary.counts;
        bkMsg.textContent = 'Fichier valide (' + (r.summary.scope === 'all' ? 'complet, comptes inclus' : 'catalogue') + ', ' + dateFr(r.summary.createdAt) + ') : séries ' + c.series + ', fiches ' + c.entries + ', épisodes ' + c.episodes + ', sources ' + c.sources + (c.users != null ? ', comptes ' + c.users : '') + '. Le contenu actuel sera remplacé (un instantané de sécurité est gardé).';
      } catch (e) { bkMsg.textContent = e.message || 'Fichier illisible'; }
    });
    restoreBtn.addEventListener('click', async () => {
      if (!pending) return;
      try {
        await api('/api/admin/restore', 'POST', { backup: pending, confirm: confirmIn.value.trim() });
        bkMsg.textContent = 'Restauration terminée.'; pending = null; restoreBtn.disabled = true; confirmIn.value = ''; loadStorage();
      } catch (e) { bkMsg.textContent = e.message; }
    });
    const rollbackBtn = h('button', { class: 'btn', type: 'button' }, "Revenir à l'instantané précédent");
    rollbackBtn.addEventListener('click', async () => {
      try {
        await api('/api/admin/restore', 'POST', { from: 'snapshot', confirm: confirmIn.value.trim() });
        bkMsg.textContent = 'Retour à l\'instantané effectué.'; loadStorage();
      } catch (e) { bkMsg.textContent = e.message; }
    });
    mount(h('div', { class: 'stack auth', style: 'max-width:640px' }, h('h1', { style: 'font-size:28px' }, 'Administration'),
      h('section', { class: 'stack', style: 'gap:8px' }, h('h2', { style: 'font-size:18px' }, 'Demandes premium'), list),
      h('section', { class: 'panel stack', style: 'gap:10px' }, h('h2', { style: 'font-size:18px' }, 'Mot de passe oublié d\'un membre'),
        h('div', { class: 'field' }, h('label', { for: 'rp-user' }, 'Pseudo'), rpUser), h('div', { class: 'row' }, rpBtn), rpMsg),
      h('section', { class: 'panel stack', style: 'gap:10px' }, h('h2', { style: 'font-size:18px' }, 'Sauvegarde et restauration'), bkInfo,
        h('div', { class: 'notice' }, 'Télécharge régulièrement une sauvegarde. La sauvegarde complète contient les comptes (mots de passe hachés) : ne la partage avec personne.'),
        h('div', { class: 'row' }, h('button', { class: 'btn primary', type: 'button', onclick: () => download('catalog') }, 'Sauvegarder le catalogue'),
          h('button', { class: 'btn', type: 'button', onclick: () => download('all') }, 'Sauvegarde complète')),
        h('div', { class: 'field' }, h('label', { for: 'bk-file' }, 'Restaurer depuis un fichier'), fileIn),
        h('div', { class: 'field' }, h('label', { for: 'bk-confirm' }, 'Confirmation'), confirmIn),
        h('div', { class: 'row' }, restoreBtn, rollbackBtn), bkMsg),
      h('form', { class: 'panel', onsubmit: (e) => { e.preventDefault(); grant(nameIn.value.trim(), parseInt(daysIn.value, 10) || 0); } },
        h('h2', { style: 'font-size:18px' }, 'Gérer un membre'),
        h('div', { class: 'field' }, h('label', { for: 'a-user' }, 'Pseudo'), nameIn),
        h('div', { class: 'field' }, h('label', { for: 'a-days' }, 'Jours de premium à ajouter (0 = retirer le premium)'), daysIn),
        h('div', { class: 'row' }, h('button', { class: 'btn primary', type: 'submit' }, 'Appliquer'), msg))));
    load(); loadStorage();
  }

  function viewForgot() {
    const msg = h('div', { class: 'alert', role: 'alert' });
    const u = h('input', { id: 'r-user', autocomplete: 'username', maxlength: '20', autocapitalize: 'none', required: true });
    const code = h('input', { id: 'r-code', type: 'password', autocomplete: 'off', maxlength: '200', required: true });
    const pw = h('input', { id: 'r-pass', type: 'password', autocomplete: 'new-password', maxlength: '100', required: true });
    const btn = h('button', { class: 'btn primary', type: 'submit' }, 'Redonner un mot de passe');
    const form = h('form', { class: 'stack', style: 'gap:10px', novalidate: true },
      h('div', { class: 'field' }, h('label', { for: 'r-user' }, 'Pseudo administrateur'), u),
      h('div', { class: 'field' }, h('label', { for: 'r-code' }, 'Code de secours'), code),
      h('div', { class: 'field' }, h('label', { for: 'r-pass' }, 'Nouveau mot de passe'), pw, h('span', { class: 'hint' }, 'Au moins 8 caractères.')),
      msg, btn);
    form.addEventListener('submit', async (e) => {
      e.preventDefault(); msg.textContent = ''; btn.disabled = true;
      try {
        const data = await api('/api/auth/recover-owner', 'POST', { username: u.value.trim(), code: code.value, password: pw.value });
        state.me = data.user; state.favIds = new Set((await api('/api/me/favorites')).map((f) => f.id)); updateNav(); go('#/profil');
      } catch (ex) { msg.textContent = ex.message; btn.disabled = false; }
    });
    mount(h('div', { class: 'stack auth', style: 'max-width:520px' }, h('h1', { style: 'font-size:28px' }, 'Mot de passe oublié'),
      h('section', { class: 'panel stack', style: 'gap:8px' }, h('h2', { style: 'font-size:18px' }, 'Je suis un membre'),
        h('p', { style: 'margin:0' }, 'Écris à l\'administrateur de Wesh. Il te donne un mot de passe temporaire. Connecte-toi avec, puis change-le dans ton profil.')),
      h('section', { class: 'panel stack', style: 'gap:8px' }, h('h2', { style: 'font-size:18px' }, 'Je suis le propriétaire'),
        h('p', { style: 'margin:0' }, 'Dans Render, onglet Environment, ajoute une variable WESH_RECOVERY_CODE avec une phrase secrète d\'au moins 16 caractères que tu inventes. Quand elle est enregistrée, remplis ce formulaire. Retire la variable ensuite.'),
        h('p', { class: 'muted', style: 'margin:0;font-size:13px' }, 'Si ton pseudo administrateur n\'existe pas encore, crée simplement le compte avec ce pseudo.'),
        form),
      h('a', { class: 'btn', href: '#/connexion' }, 'Retour à la connexion')));
    u.focus();
  }

  function viewNotFound() {
    mount(h('div', { class: 'empty' }, h('p', {}, "Cette page n'existe pas."), h('a', { class: 'btn primary', href: '#/' }, 'Retour à l\'accueil')));
  }

  // ---------- Routeur ----------
  function setActive(name) { document.querySelectorAll('[data-nav]').forEach((l) => l.classList.toggle('active', l.dataset.nav === name)); }
  function router() {
    cleanup();
    const parts = (location.hash.replace(/^#/, '') || '/').split('/').filter(Boolean);
    const page = parts[0] || '';
    const needsAccount = page === 'salon' || page === 'communaute';
    if (needsAccount && !state.me) { needLogin(); return; }
    if (page === '') { setActive('home'); viewHome(); }
    else if (page === 'catalogue') { setActive('catalog'); viewCatalog(); }
    else if (page === 'anime' && /^\d+$/.test(parts[1] || '')) { setActive('catalog'); viewAnime(Number(parts[1])); }
    else if (page === 'salon') { setActive('catalog'); viewRoom(parts[1]); }
    else if (page === 'communaute') { setActive('community'); viewCommunity(); }
    else if (page === 'connexion' || page === 'inscription') { setActive('profile'); if (state.me) { go('#/profil'); return; } viewAuth(page === 'inscription' ? 'register' : 'login'); }
    else if (page === 'mot-de-passe-oublie') { setActive('profile'); viewForgot(); }
    else if (page === 'profil') { setActive('profile'); viewProfile(); }
    else if (page === 'premium') { setActive('profile'); viewPremium(); }
    else if (page === 'admin') { setActive('profile'); viewAdmin(); }
    else { setActive('home'); viewNotFound(); }
    window.scrollTo(0, 0);
  }

  async function start() {
    try { state.genres = await api('/api/genres'); } catch (e) { state.genres = []; }
    await loadMe();
    window.addEventListener('hashchange', router);
    router();
  }
  start();
})();
