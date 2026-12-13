/*
 * app.js — Mercado del Parche.
 * Lista de compras + facturas con foto + cuentas claras (fórmulas en split.js).
 * Sin servidor ni dependencias: los datos viven en este navegador (localStorage)
 * y las fotos en IndexedDB. Todo el DOM se arma con textContent (sin innerHTML).
 */
(function () {
  'use strict';

  const STORAGE_KEY = 'mercado-parche-v1';
  const ME_KEY = 'mercado-parche-yo';
  const THEME_KEY = 'mercado-parche-tema';
  const ROOM_KEY = 'mercado-parche-sala';
  const PENDING_KEY = 'mercado-parche-pendiente';
  const STAMPS_KEY = 'mercado-parche-fotos';
  const ROOM_RE = /^#r=([a-z0-9]{16,40})$/;
  // Dirección pública de la base de datos en vivo (config.js). Vacía = solo en este teléfono.
  const FIREBASE_URL = String((window.MERCADO_CONFIG || {}).firebaseUrl || '').replace(/\/+$/, '');
  // Sala fija (config.js): si existe, el enlace normal de la app entra directo a esa lista en vivo.
  const DEFAULT_ROOM = /^[a-z0-9]{16,40}$/.test(String((window.MERCADO_CONFIG || {}).defaultRoom || '')) ? window.MERCADO_CONFIG.defaultRoom : '';
  const TAB_ORDER = ['lista', 'menu', 'facturas', 'cuentas', 'grupo'];
  const MAX_TEXT = 80;
  const MAX_AMOUNT = 1e9;
  const COLORS = 8;
  const ID_RE = /^[a-z0-9]{1,16}$/;

  const CATS = [
    { id: 'prot', name: 'Proteínas', icon: 'meat' },
    { id: 'lact', name: 'Lácteos y huevos', icon: 'egg' },
    { id: 'pan', name: 'Arepas y panes', icon: 'arepa' },
    { id: 'desp', name: 'Despensa', icon: 'can' },
    { id: 'verd', name: 'Verduras y frutas', icon: 'carrot' },
    { id: 'gas', name: 'Gaseosa', icon: 'soda' },
    { id: 'alc', name: 'Alcohol', icon: 'beer' },
    { id: 'otro', name: 'Otros', icon: 'basket' },
  ];

  const SEED_ITEMS = {
    prot: [['Punta de anca', '1.2 kg'], ['Costillas', '2 kg'], ['Chorizo', '2 paquetes (12 en total)'], ['Morcilla', '1 paquete (6)'],
      ['Camarón pelado mediano', '1.5 kg'], ['Carne de hamburguesa', '1 paquete de 6 (900 g)'], ['Jamón', '1 paquete grande (800 g)']],
    lact: [['Huevos', '4 docenas'], ['Leche', '6 litros'], ['Queso para asar', '1 paquete (500 g)'], ['Queso en lonchas para hamburguesa', '1 paquete']],
    pan: [['Arepas normales para desayuno', '20'], ['Arepas rellenas de queso', '6'], ['Pan de hamburguesa', '1 paquete de 6'], ['Tortilla de maíz', '1 paquete de 30']],
    desp: [['Milo', '1 tarro'], ['Pasta spaghetti', '1 paquete (500 g)'], ['Salsa boloñesa', '1 tarro'], ['Ajo en polvo', '1 frasco']],
    verd: [['Aguacate hass', '6'], ['Limón', '2 lb'], ['Cebolla roja', '3 (2 tacos, 1 hamburguesas)'], ['Ajo', '1 cabeza'], ['Tomate', '1 lb'],
      ['Lechuga', '1'], ['Cilantro', '1 manojo, opcional']],
    gas: [['Coca-Cola normal 1.5 L', '3 botellas'], ['Coca-Cola Zero 1.5 L', '4 botellas']],
    alc: [['Aguardiente Amarillo', '5 botellas'], ['Smirnoff tamarindo', '1 botella'], ['Electrolit', '15'], ['Cerveza Poker', '60 (10 pacas)']],
  };

  const SEED_PEOPLE = [['Sebas', 'avocado'], ['Chiquitita', 'heart'], ['Nico', 'glasses'], ['Pablito', 'flame'], ['Pascual', 'beer']];
  // Para listas guardadas con la versión anterior, que usaba emojis.
  const OLD_EMOJI = { '🥑': 'avocado', '💖': 'heart', '🕶️': 'glasses', '🔥': 'flame', '🍻': 'beer' };

  // Pesos colombianos sin decimales, con coma para los miles: $ 250,000
  const money = new Intl.NumberFormat('en-US', { maximumFractionDigits: 0 });
  const fmt = function (n) { const v = Math.round(n); return (v < 0 ? '-' : '') + '$ ' + money.format(Math.abs(v)); };
  const uid = function () { return Math.random().toString(36).slice(2, 10); };
  const $ = function (id) { return document.getElementById(id); };

  let state;
  let me;
  let tab = 'lista';
  let onlyPending = false;
  let editingBill = null;
  let editingItem = null;
  let room = null; // sala de la lista en vivo
  let live = null; // conexión de sync.js
  let liveStatus = 'local';
  let joining = false; // true mientras llega la primera copia de la sala
  let syncedFlat = {}; // lo último que se sabe que está (o va camino) en la sala
  let pendingRender = false;
  let keepTicks = null; // lo marcado en este teléfono antes de entrar a la sala fija, para no perderlo
  const photoUrls = new Map(); // clave de foto -> object URL

  /* ---------- estado ---------- */

  /** Estado inicial con la lista del parche. @returns {object} estado nuevo */
  function seedState() {
    const people = SEED_PEOPLE.map(function (p, i) { return { id: 'p' + i, name: p[0], icon: p[1], c: i % COLORS, o: i, ph: 0 }; });
    const items = [];
    Object.keys(SEED_ITEMS).forEach(function (cat) {
      SEED_ITEMS[cat].forEach(function (it) {
        items.push({ id: 'i' + items.length, cat: cat, name: it[0], qty: it[1], done: false, by: null, mod: null, o: items.length });
      });
    });
    return { v: 1, people: people, items: items, bills: [], transfers: [], meals: seedMeals(), menuSeeded: true };
  }

  /** Recorta y limpia un texto de entrada. @param {*} s valor @param {number} [max] largo máximo @returns {string} */
  function cleanText(s, max) {
    return String(s == null ? '' : s).replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, max || MAX_TEXT);
  }

  /**
   * Valida datos que vienen de fuera (enlace compartido, archivo o localStorage).
   * Solo deja pasar los campos y tipos esperados; lanza Error si la forma es inválida.
   * @param {*} raw objeto sin confiar
   * @returns {object} estado limpio
   */
  function sanitizeState(raw) {
    if (!raw || typeof raw !== 'object' || !Array.isArray(raw.people) || !Array.isArray(raw.items)) throw new Error('forma inválida');
    const okId = function (v) { return typeof v === 'string' && ID_RE.test(v); };
    const order = function (v, idx) { const n = Number(v); return v != null && Number.isFinite(n) ? n : idx; };
    const stamp = function (v) { const n = Number(v); return n > 0 && Number.isFinite(n) ? n : 0; };
    const people = raw.people.slice(0, 30).filter(function (p) { return p && okId(p.id); }).map(function (p, idx) {
      return { id: p.id, o: order(p.o, idx), ph: stamp(p.ph), name: cleanText(p.name, 24) || 'Sin nombre', icon: PERSON_ICONS[p.icon] ? p.icon : (OLD_EMOJI[p.emoji] || 'smile'), c: (Number(p.c) | 0) % COLORS };
    });
    if (!people.length) throw new Error('sin personas');
    const ids = new Set(people.map(function (p) { return p.id; }));
    const person = function (v) { return ids.has(v) ? v : null; };
    const cats = new Set(CATS.map(function (c) { return c.id; }));
    const items = raw.items.slice(0, 500).filter(function (i) { return i && okId(i.id); }).map(function (i, idx) {
      return { id: i.id, o: order(i.o, idx), cat: cats.has(i.cat) ? i.cat : 'otro', name: cleanText(i.name) || 'Sin nombre', qty: cleanText(i.qty),
        done: i.done === true, by: person(i.by), mod: person(i.mod) };
    });
    const amount = function (v) { const n = Math.round(Number(v)); return n > 0 && n <= MAX_AMOUNT ? n : 0; };
    const bills = (Array.isArray(raw.bills) ? raw.bills : []).slice(0, 500).map(function (b) {
      if (!b || !okId(b.id) || !person(b.payer) || !amount(b.amount) || !Array.isArray(b.participants)) return null;
      const parts = Array.from(new Set(b.participants.filter(person)));
      if (!parts.length) return null;
      return { id: b.id, desc: cleanText(b.desc, 60) || 'Factura', amount: amount(b.amount), payer: b.payer, participants: parts,
        date: Number(b.date) || 0, hasPhoto: b.hasPhoto === true, ph: b.hasPhoto === true ? (stamp(b.ph) || 1) : 0 };
    }).filter(Boolean);
    const transfers = (Array.isArray(raw.transfers) ? raw.transfers : []).slice(0, 500).filter(function (t) {
      return t && okId(t.id) && person(t.from) && person(t.to) && t.from !== t.to && amount(t.amount);
    }).map(function (t, idx) { return { id: t.id, from: t.from, to: t.to, amount: amount(t.amount), o: order(t.o, idx) }; });
    // Menú: si estos datos son de antes de que el menú fuera editable, se carga el menú original.
    const itemIds = new Set(items.map(function (i) { return i.id; }));
    const rawMeals = raw.menuSeeded === true ? (Array.isArray(raw.meals) ? raw.meals : []) : seedMeals();
    const meals = rawMeals.slice(0, 120).filter(function (m) {
      return m && okId(m.id) && /^\d{4}-\d{2}-\d{2}$/.test(String(m.date)) && Object.prototype.hasOwnProperty.call(MEALS, m.k);
    }).map(function (m) {
      return { id: m.id, date: m.date, k: m.k, pax: Math.min(50, Math.max(1, Math.round(Number(m.pax)) || 1)),
        title: cleanText(m.title, 60) || 'Sin nombre', out: m.out === 'rest' || m.out === 'dom' ? m.out : '',
        items: Array.from(new Set((Array.isArray(m.items) ? m.items : []).filter(function (id) { return itemIds.has(id); }))).slice(0, 40) };
    });
    return { v: 1, people: people, items: items, bills: bills, transfers: transfers, meals: meals, menuSeeded: true };
  }

  function load() {
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      state = raw ? sanitizeState(JSON.parse(raw)) : seedState();
    } catch (e) {
      state = seedState();
    }
    me = localStorage.getItem(ME_KEY);
    if (!byId(me)) me = state.people[0].id;
  }

  function save() {
    try { localStorage.setItem(STORAGE_KEY, JSON.stringify(state)); } catch (e) { toast('No se pudo guardar en este navegador'); }
  }

  function commit() { save(); render(); if (live && !joining) pushDiff(); }
  function byId(id) { return state.people.find(function (p) { return p.id === id; }); }

  /* ---------- fotos (IndexedDB) ---------- */

  function openDb() {
    return new Promise(function (resolve, reject) {
      const req = indexedDB.open('mercado-parche-fotos', 1);
      req.onupgradeneeded = function () { req.result.createObjectStore('fotos'); };
      req.onsuccess = function () { resolve(req.result); };
      req.onerror = function () { reject(req.error); };
    });
  }

  /** Ejecuta una operación en el almacén de fotos. @param {string} mode @param {function(IDBObjectStore):IDBRequest} fn @returns {Promise<*>} */
  async function photoOp(mode, fn) {
    const db = await openDb();
    return new Promise(function (resolve, reject) {
      const req = fn(db.transaction('fotos', mode).objectStore('fotos'));
      req.onsuccess = function () { resolve(req.result); };
      req.onerror = function () { reject(req.error); };
    });
  }

  function setPhotoUrl(key, blob) {
    if (photoUrls.has(key)) URL.revokeObjectURL(photoUrls.get(key));
    if (blob) photoUrls.set(key, URL.createObjectURL(blob)); else photoUrls.delete(key);
  }

  // Sellos de foto: qué versión de cada foto tiene este teléfono (para saber cuándo bajar una nueva).
  function photoStamps() { try { return JSON.parse(localStorage.getItem(STAMPS_KEY)) || {}; } catch (e) { return {}; } }
  function setPhotoStamp(key, stamp) {
    const all = photoStamps();
    if (stamp) all[key] = stamp; else delete all[key];
    try { localStorage.setItem(STAMPS_KEY, JSON.stringify(all)); } catch (e) { /* sin espacio */ }
  }
  const remoteKey = function (key) { return key.replace(':', '_'); };

  function blobToBase64(blob) {
    return new Promise(function (resolve, reject) {
      const reader = new FileReader();
      reader.onload = function () { resolve(String(reader.result).split(',')[1] || ''); };
      reader.onerror = function () { reject(reader.error); };
      reader.readAsDataURL(blob);
    });
  }

  async function storePhoto(key, blob) { await photoOp('readwrite', function (s) { return s.put(blob, key); }); setPhotoUrl(key, blob); }

  /** Guarda una foto aquí y, si hay lista en vivo, la sube. @param {string} key clave @param {Blob} blob imagen @returns {Promise<number>} sello de la foto */
  async function savePhoto(key, blob) {
    const stamp = Date.now();
    await storePhoto(key, blob);
    setPhotoStamp(key, stamp);
    if (live) {
      try { await live.photoPut(remoteKey(key), await blobToBase64(blob)); } catch (e) { toast('La foto quedó solo en este teléfono'); }
    }
    return stamp;
  }

  async function deletePhoto(key) {
    try { await photoOp('readwrite', function (s) { return s.delete(key); }); } catch (e) { /* sin foto */ }
    setPhotoUrl(key, null);
    setPhotoStamp(key, 0);
    if (live) live.photoDel(remoteKey(key));
  }

  function wantedPhotos() {
    return state.people.filter(function (p) { return p.ph; }).map(function (p) { return ['p:' + p.id, p.ph]; })
      .concat(state.bills.filter(function (b) { return b.hasPhoto; }).map(function (b) { return ['b:' + b.id, b.ph]; }));
  }

  const photoFetching = new Set();
  /** Baja de la sala las fotos que este teléfono no tiene o tiene en una versión vieja. */
  async function fetchMissingPhotos() {
    if (!live) return;
    const stamps = photoStamps();
    for (const pair of wantedPhotos()) {
      const key = pair[0];
      const tag = key + '@' + pair[1];
      if (stamps[key] === pair[1] || photoFetching.has(tag)) continue;
      photoFetching.add(tag);
      try {
        const b64 = await live.photoGet(remoteKey(key));
        if (!b64 || b64.length > 2000000 || !/^[A-Za-z0-9+/=]+$/.test(b64)) { photoFetching.delete(tag); continue; }
        const bytes = Uint8Array.from(atob(b64), function (ch) { return ch.charCodeAt(0); });
        await storePhoto(key, new Blob([bytes], { type: 'image/jpeg' }));
        setPhotoStamp(key, pair[1]);
        renderSoon();
      } catch (e) { photoFetching.delete(tag); }
    }
  }

  /** Sube todas las fotos locales (al crear una sala nueva). */
  async function uploadAllPhotos() {
    for (const pair of wantedPhotos()) {
      try {
        const blob = await photoOp('readonly', function (s) { return s.get(pair[0]); });
        if (blob instanceof Blob && live) await live.photoPut(remoteKey(pair[0]), await blobToBase64(blob));
      } catch (e) { /* se queda local */ }
    }
  }

  async function loadPhotos() {
    const keys = state.people.map(function (p) { return 'p:' + p.id; })
      .concat(state.bills.filter(function (b) { return b.hasPhoto; }).map(function (b) { return 'b:' + b.id; }));
    for (const key of keys) {
      try {
        const blob = await photoOp('readonly', function (s) { return s.get(key); });
        if (blob instanceof Blob) setPhotoUrl(key, blob);
      } catch (e) { /* IndexedDB no disponible: la app sigue sin fotos */ }
    }
  }

  /** Reduce una imagen a JPEG. @param {File} file imagen elegida @param {number} maxSide lado máximo en px @returns {Promise<Blob>} */
  async function shrinkImage(file, maxSide) {
    if (!file || !/^image\//.test(file.type)) throw new Error('El archivo no es una imagen');
    if (file.size > 30 * 1024 * 1024) throw new Error('La imagen pesa más de 30 MB');
    const bmp = await createImageBitmap(file);
    const scale = Math.min(1, maxSide / Math.max(bmp.width, bmp.height));
    const canvas = document.createElement('canvas');
    canvas.width = Math.round(bmp.width * scale);
    canvas.height = Math.round(bmp.height * scale);
    canvas.getContext('2d').drawImage(bmp, 0, 0, canvas.width, canvas.height);
    return new Promise(function (resolve, reject) {
      canvas.toBlob(function (b) { if (b) resolve(b); else reject(new Error('No se pudo procesar la imagen')); }, 'image/jpeg', 0.8);
    });
  }

  /* ---------- lista en vivo ---------- */

  /** Estado -> árbol por entidad, como se guarda en la sala. @param {object} st estado @returns {object} árbol */
  function toTree(st) {
    const tree = { people: {}, items: {}, bills: {}, transfers: {}, meals: {}, cfg: {} };
    st.people.forEach(function (p) { tree.people[p.id] = { name: p.name, icon: p.icon, c: p.c, o: p.o, ph: p.ph }; });
    st.items.forEach(function (i) { tree.items[i.id] = { cat: i.cat, name: i.name, qty: i.qty, done: i.done, by: i.by, mod: i.mod, o: i.o }; });
    st.bills.forEach(function (b) {
      tree.bills[b.id] = { desc: b.desc, amount: b.amount, payer: b.payer, participants: b.participants, date: b.date, hasPhoto: b.hasPhoto, ph: b.ph };
    });
    st.transfers.forEach(function (t) { tree.transfers[t.id] = { from: t.from, to: t.to, amount: t.amount, o: t.o }; });
    st.meals.forEach(function (m) { tree.meals[m.id] = { date: m.date, k: m.k, pax: m.pax, title: m.title, out: m.out, items: m.items }; });
    if (st.menuSeeded) tree.cfg.menu = { v: 1 }; // marca que la sala ya tiene menú (aunque esté vacío)
    return tree;
  }

  /** Árbol de la sala -> estado validado. Lanza Error si no sirve. @param {object} tree árbol @returns {object} estado */
  function fromTree(tree) {
    const list = function (group, key) {
      return Object.keys(group || {}).filter(function (id) { return group[id] && typeof group[id] === 'object'; })
        .map(function (id) { return Object.assign({}, group[id], { id: id }); })
        .sort(function (a, b) { return (Number(a[key]) || 0) - (Number(b[key]) || 0) || (a.id < b.id ? -1 : 1); });
    };
    const bills = list(tree.bills, 'date').map(function (b) {
      if (b.participants && !Array.isArray(b.participants)) b.participants = Object.values(b.participants);
      return b;
    });
    const meals = list(tree.meals, 'pax').map(function (m) {
      if (m.items && !Array.isArray(m.items)) m.items = Object.values(m.items);
      return m;
    });
    return sanitizeState({ people: list(tree.people, 'o'), items: list(tree.items, 'o'), bills: bills, transfers: list(tree.transfers, 'o'),
      meals: meals, menuSeeded: !!(tree.cfg && tree.cfg.menu) });
  }

  /** Envía a la sala solo las entidades que cambiaron desde el último envío. */
  function pushDiff() {
    const flat = Sync.flatten(toTree(state));
    const patch = Sync.diff(syncedFlat, flat);
    syncedFlat = flat;
    if (Object.keys(patch).length) live.push(patch);
  }

  /** Llega una copia de la sala. @param {object} tree árbol con los cambios locales pendientes encima @param {boolean} first primer evento */
  function onLiveData(tree, first) {
    if (!tree.people || !Object.keys(tree.people).length) {
      if (first) { // sala nueva o vacía: este teléfono sube su lista
        joining = false;
        keepTicks = null;
        syncedFlat = {};
        pushDiff();
        uploadAllPhotos();
      }
      return;
    }
    let incoming;
    try { incoming = fromTree(tree); } catch (e) { return; }
    joining = false;
    const needsMenu = !(tree.cfg && tree.cfg.menu); // sala de antes del menú editable
    const incomingFlat = Sync.flatten(toTree(incoming));
    if (!needsMenu && !keepTicks && JSON.stringify(incomingFlat) === JSON.stringify(Sync.flatten(toTree(state)))) {
      syncedFlat = incomingFlat; // eco de un cambio propio: no hay nada que redibujar
      fetchMissingPhotos();
      return;
    }
    if (!first) { // resalta lo que cambió otra persona
      const before = {};
      state.items.forEach(function (i) { before[i.id] = i.done; });
      incoming.items.forEach(function (i) {
        if (!(i.id in before)) flash.set(i.id, 'just-added');
        else if (before[i.id] !== i.done) flash.set(i.id, i.done ? 'just-done' : 'just-undone');
      });
      const oldMeals = {};
      state.meals.forEach(function (m) { oldMeals[m.id] = JSON.stringify(m); });
      incoming.meals.forEach(function (m) {
        if (!(m.id in oldMeals)) flash.set(m.id, 'just-added');
        else if (oldMeals[m.id] !== JSON.stringify(m)) flash.set(m.id, 'just-edited');
      });
      const knownBills = new Set(state.bills.map(function (b) { return b.id; }));
      incoming.bills.forEach(function (b) { if (!knownBills.has(b.id)) flash.set(b.id, 'just-added'); });
    }
    state = incoming;
    if (!byId(me)) me = state.people[0].id;
    syncedFlat = Sync.flatten(toTree(state));
    if (needsMenu) {
      Object.keys(syncedFlat).forEach(function (k) { if (k.indexOf('meals/') === 0 || k.indexOf('cfg/') === 0) delete syncedFlat[k]; });
      pushDiff();
    }
    if (keepTicks) { // primera vez en la sala fija: conserva lo que este teléfono ya había marcado
      keepTicks.forEach(function (tick) {
        const item = state.items.find(function (i) { return i.id === tick.id; });
        if (item && !item.done) { item.done = true; item.by = byId(tick.by) ? tick.by : null; }
      });
      keepTicks = null;
      pushDiff();
    }
    save();
    renderSoon();
    fetchMissingPhotos();
  }

  const STATUS_TEXT = { local: '', connecting: 'Conectando…', live: 'En vivo', offline: 'Sin conexión', denied: 'Sin permiso' };
  function setLiveStatus(status) {
    if (liveStatus === status) return;
    liveStatus = status;
    const badge = $('liveBadge');
    badge.className = 'badge ' + status;
    badge.textContent = STATUS_TEXT[status];
    badge.hidden = status === 'local';
    if (status === 'denied') toast('La base de datos rechazó la conexión');
    if (tab === 'grupo') renderSoon();
  }

  /** Abre la conexión con la sala. @param {boolean} fresh true al crear o unirse (la sala manda); false al volver a abrir la app */
  function connectLive(fresh) {
    if (live) live.close();
    joining = fresh;
    syncedFlat = fresh ? {} : Sync.flatten(toTree(state));
    let pending = {};
    if (fresh) localStorage.removeItem(PENDING_KEY);
    else { try { pending = JSON.parse(localStorage.getItem(PENDING_KEY)) || {}; } catch (e) { pending = {}; } }
    setLiveStatus('connecting');
    live = Sync.connect({ baseUrl: FIREBASE_URL, room: room, pending: pending, onData: onLiveData, onStatus: setLiveStatus,
      onPending: function (p) { try { localStorage.setItem(PENDING_KEY, JSON.stringify(p)); } catch (e) { /* sin espacio */ } } });
  }

  function newRoomId() {
    return Array.from(crypto.getRandomValues(new Uint8Array(22)), function (b) { return (b % 36).toString(36); }).join('');
  }

  function startRoom() {
    room = newRoomId();
    localStorage.setItem(ROOM_KEY, room);
    connectLive(true);
    render();
    toast('Lista en vivo activada. Comparte el enlace con el grupo.');
  }

  function leaveRoom() {
    if (live) live.close();
    live = null;
    room = null;
    localStorage.removeItem(ROOM_KEY);
    localStorage.removeItem(PENDING_KEY);
    setLiveStatus('local');
    render();
  }

  async function shareLive() {
    try {
      const url = location.origin + location.pathname + (room === DEFAULT_ROOM ? '' : '#r=' + room);
      if (navigator.share) { await navigator.share({ title: 'Mercado del Parche', url: url }); return; }
      await navigator.clipboard.writeText(url);
      toast('Enlace copiado. Pégalo en el grupo.');
    } catch (e) {
      if (e && e.name !== 'AbortError') toast('No se pudo compartir el enlace');
    }
  }

  /** Redibuja, salvo que alguien esté escribiendo en un campo de la vista (espera a que termine). */
  function renderSoon() {
    const el = document.activeElement;
    if (el && el.matches && el.matches('#view input[type=text]')) { pendingRender = true; return; }
    render();
  }

  /* ---------- utilidades de DOM ---------- */

  /** Crea un elemento. @param {string} tag @param {object} [attrs] @param {...(Node|string|Array)} kids @returns {HTMLElement} */
  function h(tag, attrs) {
    const el = document.createElement(tag);
    Object.keys(attrs || {}).forEach(function (k) {
      const v = attrs[k];
      if (v == null || v === false) return;
      if (k === 'class') el.className = v;
      else if (k.slice(0, 2) === 'on') el.addEventListener(k.slice(2), v);
      else if (k in el) el[k] = v;
      else el.setAttribute(k, v);
    });
    Array.prototype.slice.call(arguments, 2).flat().forEach(function (kid) {
      if (kid == null || kid === false) return;
      el.append(kid.nodeType ? kid : document.createTextNode(String(kid)));
    });
    return el;
  }

  const SVG_NS = 'http://www.w3.org/2000/svg';
  // Íconos de las personas: ilustraciones con volumen (degradados, brillos y sombras) en una grilla de 32x32.
  // Cada parte es [etiqueta, atributos, hijos opcionales].

  /** Degradado SVG. @param {string} type linearGradient|radialGradient @param {string} id @param {object} attrs @param {Array} stops [offset, color] @returns {Array} parte */
  function grad(type, id, attrs, stops) {
    return [type, Object.assign({ id: id }, attrs), stops.map(function (st) { return ['stop', { offset: st[0], 'stop-color': st[1] }]; })];
  }
  const GROUND = ['ellipse', { cx: 16, cy: 29.7, rx: 8.5, ry: 1.5, fill: '#000', opacity: 0.2 }];
  const SPARK = 'l1 2.8 2.8 1-2.8 1-1 2.8-1-2.8-2.8-1 2.8-1Z';

  const PERSON_ICONS = {
    avocado: [
      ['defs', {}, [
        grad('radialGradient', 'avSkin', { cx: 0.32, cy: 0.25, r: 0.9 }, [[0, '#6dbb35'], [0.55, '#2f6b16'], [1, '#163d08']]),
        grad('radialGradient', 'avFlesh', { cx: 0.5, cy: 0.62, r: 0.62 }, [[0, '#fbfbc4'], [0.6, '#d6e97f'], [1, '#93c23f']]),
        grad('radialGradient', 'avPit', { cx: 0.35, cy: 0.3, r: 0.8 }, [[0, '#d79a5a'], [0.5, '#8a4b1f'], [1, '#43200a']])]],
      GROUND,
      ['path', { fill: 'url(#avSkin)', d: 'M16 2c-3.6 0-6 3-6 6.6 0 2.6-1.4 4.4-2.8 6.6A10 10 0 1 0 24.8 15.2C23.4 13 22 11.2 22 8.6 22 5 19.6 2 16 2Z' }],
      ['path', { fill: 'url(#avFlesh)', d: 'M16 4.6c-2.2 0-3.6 1.9-3.6 4.2 0 3-1.5 5-2.9 7.3A7.6 7.6 0 1 0 22.5 16.1C21.1 13.8 19.6 11.8 19.6 8.8c0-2.3-1.4-4.2-3.6-4.2Z' }],
      ['path', { fill: 'none', stroke: '#fff', 'stroke-width': 1.1, 'stroke-linecap': 'round', opacity: 0.55, d: 'M13.6 7.4c-.3 3.2-1.5 5.200-2.800 7.400' }],
      ['ellipse', { cx: 16.7, cy: 21.4, rx: 4.3, ry: 4.1, fill: '#6d9a2a', opacity: 0.6 }],
      ['circle', { fill: 'url(#avPit)', cx: 16, cy: 20.3, r: 4 }],
      ['ellipse', { cx: 14.5, cy: 18.6, rx: 1.5, ry: 1, fill: '#fff', opacity: 0.55, transform: 'rotate(-30 14.5 18.6)' }]],
    heart: [
      ['defs', {}, [
        grad('radialGradient', 'htBody', { cx: 0.3, cy: 0.22, r: 0.95 }, [[0, '#ffb3cf'], [0.4, '#ff3d84'], [1, '#a80f4d']]),
        grad('linearGradient', 'htSpark', { x1: 0, y1: 0, x2: 1, y2: 1 }, [[0, '#fff7c2'], [1, '#ffb700']])]],
      GROUND,
      ['path', { fill: 'url(#htBody)', d: 'M3 11.5a6.5 6.5 0 0 1 13 0a6.5 6.5 0 0 1 13 0C29 19 19 25.5 16 28 13 25.5 3 19 3 11.5Z' }],
      ['path', { fill: '#7a0a39', opacity: 0.28, d: 'M29 11.5C29 19 19 25.5 16 28c5.5-6 9.5-10.500 9.500-16.500 0-2-.7-3.900-1.900-5.200A6.500 6.500 0 0 1 29 11.500Z' }],
      ['ellipse', { cx: 8.4, cy: 9.2, rx: 3, ry: 1.7, fill: '#fff', opacity: 0.7, transform: 'rotate(-35 8.4 9.2)' }],
      ['circle', { cx: 5.6, cy: 13.2, r: 0.8, fill: '#fff', opacity: 0.6 }],
      ['ellipse', { cx: 21.5, cy: 8.2, rx: 1.8, ry: 1, fill: '#fff', opacity: 0.4, transform: 'rotate(-35 21.5 8.2)' }],
      ['path', { fill: 'url(#htSpark)', d: 'M26.500 1' + SPARK }],
      ['path', { fill: 'url(#htSpark)', transform: 'translate(4.5 22) scale(.7)', d: 'M0 0' + SPARK }]],
    glasses: [
      ['defs', {}, [
        grad('linearGradient', 'glFrame', { x1: 0, y1: 0, x2: 0, y2: 1 }, [[0, '#5b6274'], [0.5, '#232733'], [1, '#0c0e13']]),
        grad('linearGradient', 'glLens', { x1: 0, y1: 0, x2: 1, y2: 1 }, [[0, '#9fd3ff'], [0.45, '#3b5bdb'], [1, '#141d5c']])]],
      ['ellipse', { cx: 16, cy: 25.5, rx: 11, ry: 1.4, fill: '#000', opacity: 0.2 }],
      ['rect', { fill: 'url(#glFrame)', x: 1.5, y: 10, width: 29, height: 3.4, rx: 1.7 }],
      ['rect', { fill: 'url(#glFrame)', x: 2.2, y: 10.8, width: 12.6, height: 11.2, rx: 5 }],
      ['rect', { fill: 'url(#glFrame)', x: 17.2, y: 10.8, width: 12.6, height: 11.2, rx: 5 }],
      ['rect', { fill: 'url(#glLens)', x: 4, y: 13.2, width: 9, height: 7.2, rx: 3.5 }],
      ['rect', { fill: 'url(#glLens)', x: 19, y: 13.2, width: 9, height: 7.2, rx: 3.5 }],
      ['path', { fill: 'none', stroke: '#fff', 'stroke-width': 1.7, 'stroke-linecap': 'round', opacity: 0.8, d: 'M6 18.200l2.800-3.200M21 18.200l2.800-3.200' }],
      ['path', { fill: 'none', stroke: '#fff', 'stroke-width': 0.9, 'stroke-linecap': 'round', opacity: 0.55, d: 'M9 18.600l1.800-2M24 18.600l1.800-2' }],
      ['path', { fill: 'none', stroke: '#fff', 'stroke-width': 0.8, 'stroke-linecap': 'round', opacity: 0.35, d: 'M3.500 11h25' }]],
    flame: [
      ['defs', {}, [
        grad('radialGradient', 'flOut', { cx: 0.5, cy: 0.85, r: 0.9 }, [[0, '#ffb300'], [0.45, '#ff5a1f'], [1, '#b71c0c']]),
        grad('radialGradient', 'flMid', { cx: 0.5, cy: 0.8, r: 0.8 }, [[0, '#fff3a0'], [0.6, '#ffb300'], [1, '#ff7a00']]),
        grad('radialGradient', 'flIn', { cx: 0.5, cy: 0.75, r: 0.7 }, [[0, '#ffffff'], [1, '#ffe066']])]],
      ['ellipse', { cx: 16, cy: 28.6, rx: 8, ry: 1.7, fill: '#ff7a00', opacity: 0.35 }],
      ['path', { fill: 'url(#flOut)', d: 'M16 2c1 5.5 8 8.5 8 17a8 8 0 0 1-16 0c0-3.2 1.6-5.6 2.8-7.2.6 1.8 1.5 2.7 2.7 3C12.8 10.5 13.4 5.6 16 2Z' }],
      ['path', { fill: 'none', stroke: '#ffd8a8', 'stroke-width': 1, 'stroke-linecap': 'round', opacity: 0.6, d: 'M10.300 14.200c-.9 1.400-1.500 3-1.500 4.900' }],
      ['path', { fill: 'url(#flMid)', d: 'M16 11c.6 3 4.5 5 4.5 9.500a4.500 4.500 0 0 1-9 0c0-2 1-3.400 1.800-4.300.4 1 1 1.600 1.700 1.800C14.600 15.600 14.800 13 16 11Z' }],
      ['path', { fill: 'url(#flIn)', d: 'M16 17.500c.4 1.500 2.200 2.400 2.200 4.400a2.200 2.200 0 0 1-4.400 0c0-1.800 1.600-2.700 2.200-4.400Z' }]],
    beer: [
      ['defs', {}, [
        grad('linearGradient', 'brBody', { x1: 0, y1: 0, x2: 1, y2: 0 }, [[0, '#ffe07a'], [0.35, '#ffb300'], [1, '#c26a00']]),
        grad('linearGradient', 'brHandle', { x1: 0, y1: 0, x2: 1, y2: 1 }, [[0, '#f4f6fa'], [1, '#8d96a6']]),
        grad('radialGradient', 'brFoam', { cx: 0.35, cy: 0.3, r: 0.9 }, [[0, '#ffffff'], [0.7, '#fff3d6'], [1, '#e6cf9e']])]],
      ['ellipse', { cx: 15.5, cy: 29.6, rx: 9.5, ry: 1.5, fill: '#000', opacity: 0.2 }],
      ['path', { fill: 'none', stroke: 'url(#brHandle)', 'stroke-width': 3, d: 'M21.500 13.500h3a3 3 0 0 1 3 3v4.500a3 3 0 0 1-3 3h-3' }],
      ['rect', { fill: 'url(#brBody)', x: 6.5, y: 9.5, width: 16, height: 19.5, rx: 2.8 }],
      ['rect', { fill: '#a85a00', opacity: 0.45, x: 11, y: 15, width: 2.2, height: 10.5, rx: 1.1 }],
      ['rect', { fill: '#a85a00', opacity: 0.45, x: 16.2, y: 15, width: 2.2, height: 10.5, rx: 1.1 }],
      ['rect', { fill: '#fff', opacity: 0.5, x: 8, y: 14, width: 1.5, height: 12.5, rx: 0.75 }],
      ['circle', { fill: '#fff', opacity: 0.7, cx: 14.6, cy: 22, r: 0.7 }],
      ['circle', { fill: '#fff', opacity: 0.6, cx: 19.6, cy: 18.5, r: 0.55 }],
      ['circle', { fill: '#fff', opacity: 0.6, cx: 14.9, cy: 17, r: 0.45 }],
      ['rect', { fill: '#000', opacity: 0.15, x: 6.5, y: 11.6, width: 16, height: 1.6 }],
      ['circle', { fill: 'url(#brFoam)', cx: 9.3, cy: 8, r: 3.5 }],
      ['circle', { fill: 'url(#brFoam)', cx: 19.8, cy: 8, r: 3.5 }],
      ['circle', { fill: 'url(#brFoam)', cx: 14.5, cy: 6.2, r: 4.4 }],
      ['rect', { fill: 'url(#brFoam)', x: 5.8, y: 7.6, width: 17.4, height: 4.6, rx: 2.3 }],
      ['rect', { fill: '#fff6e0', x: 8.4, y: 10.5, width: 2.8, height: 6, rx: 1.4 }],
      ['ellipse', { cx: 12.8, cy: 4.4, rx: 1.8, ry: 1, fill: '#fff', opacity: 0.9, transform: 'rotate(-25 12.8 4.4)' }]],
    star: [
      ['defs', {}, [grad('radialGradient', 'stBody', { cx: 0.35, cy: 0.3, r: 0.9 }, [[0, '#fff6b0'], [0.5, '#ffc107'], [1, '#d97c00']])]],
      GROUND,
      ['path', { fill: 'url(#stBody)', d: 'M16 3l3.900 8 8.800 1.200-6.400 6.200 1.500 8.800L16 23l-7.800 4.200 1.500-8.800-6.400-6.200 8.800-1.200Z' }],
      ['path', { fill: '#b35f00', opacity: 0.25, d: 'M16 3l3.900 8 8.800 1.200-6.400 6.200 1.500 8.800L16 23Z' }],
      ['ellipse', { cx: 12.2, cy: 11.6, rx: 2.4, ry: 1.2, fill: '#fff', opacity: 0.7, transform: 'rotate(-40 12.2 11.6)' }]],
    smile: [
      ['defs', {}, [grad('radialGradient', 'smBody', { cx: 0.35, cy: 0.28, r: 0.9 }, [[0, '#fff6a8'], [0.5, '#ffcf33'], [1, '#d98a00']])]],
      GROUND,
      ['circle', { fill: 'url(#smBody)', cx: 16, cy: 15.5, r: 13 }],
      ['circle', { fill: '#ff7fa0', opacity: 0.75, cx: 8.4, cy: 18.4, r: 2.3 }],
      ['circle', { fill: '#ff7fa0', opacity: 0.75, cx: 23.6, cy: 18.4, r: 2.3 }],
      ['ellipse', { fill: '#4a2f00', cx: 11.5, cy: 12.8, rx: 1.6, ry: 2 }],
      ['ellipse', { fill: '#4a2f00', cx: 20.5, cy: 12.8, rx: 1.6, ry: 2 }],
      ['circle', { fill: '#fff', cx: 12, cy: 12, r: 0.6 }],
      ['circle', { fill: '#fff', cx: 21, cy: 12, r: 0.6 }],
      ['path', { fill: '#4a2f00', d: 'M10 18.500c1.500 3 3.500 4.300 6 4.300s4.500-1.300 6-4.300Z' }],
      ['ellipse', { cx: 10.5, cy: 7.6, rx: 3.4, ry: 1.7, fill: '#fff', opacity: 0.6, transform: 'rotate(-30 10.5 7.6)' }]],
    leaf: [
      ['defs', {}, [grad('linearGradient', 'lfBody', { x1: 1, y1: 0, x2: 0, y2: 1 }, [[0, '#b6ee7a'], [0.5, '#4caf3a'], [1, '#1f6b1f']])]],
      GROUND,
      ['path', { fill: 'url(#lfBody)', d: 'M27 4C14 4 6 10 6 19c0 3.500 1.200 6.200 3 8 2 1 4 1 6 1 9 0 12-9 12-24Z' }],
      ['path', { fill: '#145214', opacity: 0.25, d: 'M27 4c0 15-3 24-12 24-2 0-4 0-6-1C13 19 18 12 27 4Z' }],
      ['path', { fill: 'none', stroke: '#1d5c1d', 'stroke-width': 1.6, 'stroke-linecap': 'round', d: 'M5 29c2-8 7.500-14.500 17-19.500M12 21.500h6M15 16.500h5.500' }],
      ['path', { fill: 'none', stroke: '#fff', 'stroke-width': 1.1, 'stroke-linecap': 'round', opacity: 0.5, d: 'M10 12.500c2.500-3 6-5 10.500-6' }]],
  };

  // Íconos de la interfaz (categorías y botones), a color, en la misma grilla de 32x32.
  const UI_ICONS = {
    meat: [
      ['defs', {}, [grad('radialGradient', 'mtBody', { cx: 0.35, cy: 0.3, r: 0.9 }, [[0, '#ff9e92'], [0.5, '#e53935'], [1, '#8e1414']])]],
      GROUND,
      ['path', { fill: 'url(#mtBody)', stroke: '#ffe3da', 'stroke-width': 1.8, d: 'M6 13c0-5 5-8 11-8 6 0 10 3.5 10 8 0 3-2 5-4.5 5.5-2 .4-3 1.5-3.5 3.5-.8 3-3.5 4.5-7 4.5C8.5 27 6 20 6 13Z' }],
      ['path', { fill: 'none', stroke: '#ffb9ad', 'stroke-width': 1.3, 'stroke-linecap': 'round', d: 'M17 9.500c2 0 4 1 5 2.500M15.500 17.500c1.500.5 3 .3 4-.5M10 20c.5 1.500 1.500 2.500 3 3' }],
      ['circle', { cx: 12.3, cy: 13, r: 2.8, fill: '#fff6ee', stroke: '#e7c7b5', 'stroke-width': 1 }],
      ['circle', { cx: 12.3, cy: 13, r: 1, fill: '#e7c7b5' }],
      ['ellipse', { cx: 19.5, cy: 8.4, rx: 3, ry: 1, fill: '#fff', opacity: 0.45, transform: 'rotate(8 19.5 8.4)' }]],
    egg: [
      ['defs', {}, [grad('radialGradient', 'egYolk', { cx: 0.35, cy: 0.3, r: 0.85 }, [[0, '#fff0a0'], [0.5, '#ffb300'], [1, '#e07b00']])]],
      GROUND,
      ['path', { fill: '#fffdf7', stroke: '#e6dccb', 'stroke-width': 1.2, d: 'M16 5c5 0 7 2 9.5 5 2.500 3 3.500 7 1.500 10.500-2 3.500-6 6-11 6S6.500 25 4.500 21 4 13 7 9.500 12 5 16 5Z' }],
      ['ellipse', { cx: 16.6, cy: 17.2, rx: 6, ry: 5.6, fill: '#e9dfcc', opacity: 0.7 }],
      ['circle', { cx: 15.6, cy: 15.6, r: 5.4, fill: 'url(#egYolk)' }],
      ['ellipse', { cx: 13.7, cy: 13.4, rx: 1.9, ry: 1.2, fill: '#fff', opacity: 0.8, transform: 'rotate(-30 13.7 13.4)' }]],
    arepa: [
      ['defs', {}, [grad('radialGradient', 'arTop', { cx: 0.38, cy: 0.3, r: 0.85 }, [[0, '#fff6d6'], [0.6, '#f3d27e'], [1, '#d1a044']])]],
      GROUND,
      ['ellipse', { cx: 16, cy: 18.5, rx: 12.5, ry: 9, fill: '#b9812a' }],
      ['ellipse', { cx: 16, cy: 15.5, rx: 12.5, ry: 9, fill: 'url(#arTop)' }],
      ['ellipse', { cx: 11, cy: 13, rx: 2.4, ry: 1.5, fill: '#a9661c', opacity: 0.75 }],
      ['ellipse', { cx: 19.5, cy: 11.5, rx: 1.7, ry: 1, fill: '#a9661c', opacity: 0.65 }],
      ['ellipse', { cx: 18, cy: 18, rx: 2.8, ry: 1.6, fill: '#a9661c', opacity: 0.7 }],
      ['ellipse', { cx: 9.5, cy: 17.8, rx: 1.5, ry: 0.9, fill: '#a9661c', opacity: 0.6 }],
      ['ellipse', { cx: 23.5, cy: 15.5, rx: 1.3, ry: 0.8, fill: '#a9661c', opacity: 0.55 }],
      ['ellipse', { cx: 12.5, cy: 9.6, rx: 4, ry: 1.2, fill: '#fff', opacity: 0.55, transform: 'rotate(-12 12.5 9.6)' }]],
    can: [
      ['defs', {}, [
        grad('linearGradient', 'cnBody', { x1: 0, y1: 0, x2: 1, y2: 0 }, [[0, '#ff6b5e'], [0.4, '#e53935'], [1, '#8e1414']]),
        grad('linearGradient', 'cnLid', { x1: 0, y1: 0, x2: 1, y2: 0 }, [[0, '#f4f7fa'], [1, '#9aa5b3']])]],
      GROUND,
      ['rect', { x: 7.5, y: 7, width: 17, height: 21, rx: 2.5, fill: 'url(#cnBody)' }],
      ['rect', { x: 7.5, y: 12, width: 17, height: 10, fill: '#fff4e0' }],
      ['circle', { cx: 16, cy: 17, r: 3.4, fill: '#e53935' }],
      ['path', { fill: '#43a047', d: 'M16 13.200c1-.9 2.200-.9 3 0-1 .6-2 .7-3 0Zm0 0c-1-.9-2.200-.9-3 0 1 .6 2 .7 3 0Z' }],
      ['ellipse', { cx: 16, cy: 7, rx: 8.5, ry: 2.6, fill: 'url(#cnLid)', stroke: '#8792a0', 'stroke-width': 0.8 }],
      ['rect', { x: 9.3, y: 9.5, width: 1.6, height: 17, rx: 0.8, fill: '#fff', opacity: 0.45 }]],
    carrot: [
      ['defs', {}, [grad('linearGradient', 'crBody', { x1: 0, y1: 0, x2: 1, y2: 1 }, [[0, '#ffb74d'], [0.5, '#f57c00'], [1, '#c25100']])]],
      GROUND,
      ['path', { fill: '#2e8b3a', d: 'M20.500 9.500c-.5-3.500 1-6 3.500-7.500 1 2.800 0 5.500-2.500 7.500Z' }],
      ['path', { fill: '#4caf50', d: 'M21.500 10.500c2-2.800 4.800-3.500 7.500-2.500-1.300 2.800-4 4.200-7 3.500Z' }],
      ['path', { fill: '#66bb6a', d: 'M20.800 10c-2.300-2-2.800-4.500-1.800-7 2.300 1.500 3.300 4 2.600 6.600Z' }],
      ['path', { fill: 'url(#crBody)', d: 'M20 9c3 2 3.500 5 1.500 8L12 28c-1 1.200-3 .2-2.500-1.400L14 12c1-3 3.500-4.500 6-3Z' }],
      ['path', { fill: 'none', stroke: '#b44a00', 'stroke-width': 1.1, 'stroke-linecap': 'round', opacity: 0.7, d: 'M15.500 13.500l2.500 1M14 18l2.300 1M12.700 22.500l2 .8' }],
      ['path', { fill: 'none', stroke: '#fff', 'stroke-width': 1.1, 'stroke-linecap': 'round', opacity: 0.5, d: 'M15.500 11.500l-3.500 12' }]],
    soda: [
      ['defs', {}, [grad('linearGradient', 'sdBody', { x1: 0, y1: 0, x2: 1, y2: 0 }, [[0, '#ff6b6b'], [0.45, '#e03131'], [1, '#8a1010']])]],
      GROUND,
      ['path', { fill: 'none', stroke: '#ffd43b', 'stroke-width': 2.6, 'stroke-linecap': 'round', 'stroke-linejoin': 'round', d: 'M17 9l3-6.500h3.500' }],
      ['path', { fill: 'url(#sdBody)', d: 'M8 10h16l-2 17a2 2 0 0 1-2 1.800h-8a2 2 0 0 1-2-1.800Z' }],
      ['path', { fill: '#fff', opacity: 0.9, d: 'M8.700 16c3-2 5 2 7.300 0s4.300-2 7.300 0l-.5 4c-2.800-2-4.600 2-6.800 0s-4.200-2-6.800 0Z' }],
      ['rect', { x: 6.8, y: 8, width: 18.4, height: 3.2, rx: 1.6, fill: '#f8f9fa', stroke: '#ced4da', 'stroke-width': 0.8 }],
      ['path', { fill: 'none', stroke: '#fff', 'stroke-width': 1.3, 'stroke-linecap': 'round', opacity: 0.5, d: 'M10.500 13l1.300 13' }]],
    basket: [
      ['defs', {}, [grad('linearGradient', 'bkBody', { x1: 0, y1: 0, x2: 1, y2: 1 }, [[0, '#f0c27a'], [0.5, '#cf9440'], [1, '#93591a']])]],
      GROUND,
      ['path', { fill: 'none', stroke: '#a86a1f', 'stroke-width': 2.6, 'stroke-linecap': 'round', d: 'M9 13c0-5 3-8.500 7-8.500s7 3.500 7 8.500' }],
      ['path', { fill: 'url(#bkBody)', d: 'M5 13h22l-2.500 12a2.500 2.500 0 0 1-2.500 2h-12a2.500 2.500 0 0 1-2.500-2Z' }],
      ['path', { fill: 'none', stroke: '#7a4712', 'stroke-width': 1.2, opacity: 0.55, d: 'M10 14l1.500 13M16 14v13M22 14l-1.500 13M6.300 19h19.400M7.200 23h17.600' }],
      ['rect', { x: 4, y: 11.5, width: 24, height: 3.4, rx: 1.7, fill: '#d9a352', stroke: '#93591a', 'stroke-width': 0.8 }],
      ['path', { fill: 'none', stroke: '#fff', 'stroke-width': 1, 'stroke-linecap': 'round', opacity: 0.5, d: 'M6 12.700h12' }]],
    pencil: [
      ['defs', {}, [grad('linearGradient', 'pnBody', { x1: 0, y1: 0, x2: 1, y2: 1 }, [[0, '#ffe082'], [0.5, '#ffb300'], [1, '#f57c00']])]],
      ['path', { fill: 'url(#pnBody)', d: 'M21.500 5.500l5 5L11 26l-5-5Z' }],
      ['path', { fill: '#f6dfbd', d: 'M6 21l5 5-6.800 1.800Z' }],
      ['path', { fill: '#37474f', d: 'M4.200 27.800l.8-3.200 2.400 2.400Z' }],
      ['path', { fill: '#ff8a80', d: 'M23 4l1.600-1.600a1.600 1.600 0 0 1 2.300 0l2.700 2.700a1.600 1.600 0 0 1 0 2.300L28 9Z' }],
      ['path', { fill: '#cfd8dc', d: 'M21.500 5.500L23 4l5 5-1.500 1.500Z' }],
      ['path', { fill: 'none', stroke: '#fff', 'stroke-width': 1, 'stroke-linecap': 'round', opacity: 0.6, d: 'M20 9l-11 11' }]],
    dots: [['circle', { cx: 7, cy: 16, r: 2.4, fill: 'currentColor' }], ['circle', { cx: 16, cy: 16, r: 2.4, fill: 'currentColor' }], ['circle', { cx: 25, cy: 16, r: 2.4, fill: 'currentColor' }]],
    chev: [['path', { fill: 'none', stroke: 'currentColor', 'stroke-width': 3, 'stroke-linecap': 'round', 'stroke-linejoin': 'round', d: 'M8 12l8 8 8-8' }]],
    x: [['path', { fill: 'none', stroke: 'currentColor', 'stroke-width': 2.8, 'stroke-linecap': 'round', d: 'M9.500 9.500l13 13M22.500 9.500l-13 13' }]],
    plus: [['path', { fill: 'none', stroke: '#fff', 'stroke-width': 3.6, 'stroke-linecap': 'round', d: 'M16 7v18M7 16h18' }]],
    link: [
      ['path', { fill: 'none', stroke: '#fff', 'stroke-width': 3, 'stroke-linecap': 'round', d: 'M13.500 18.500a5 5 0 0 0 7 0l4-4a5 5 0 0 0-7-7l-1.500 1.500' }],
      ['path', { fill: 'none', stroke: '#ffe8d9', 'stroke-width': 3, 'stroke-linecap': 'round', d: 'M18.500 13.500a5 5 0 0 0-7 0l-4 4a5 5 0 0 0 7 7l1.500-1.500' }]],
    share: [
      ['path', { fill: 'none', stroke: '#fff', 'stroke-width': 3, 'stroke-linecap': 'round', 'stroke-linejoin': 'round', d: 'M16 19V4.500M10.500 10L16 4.500l5.500 5.500M7 16v9.500a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2V16' }]],
    check: [
      ['defs', {}, [grad('radialGradient', 'ckBody', { cx: 0.35, cy: 0.3, r: 0.9 }, [[0, '#8ce99a'], [0.6, '#37b24d'], [1, '#1b6e2c']])]],
      ['circle', { cx: 16, cy: 16, r: 13, fill: 'url(#ckBody)' }],
      ['path', { fill: 'none', stroke: '#fff', 'stroke-width': 3.4, 'stroke-linecap': 'round', 'stroke-linejoin': 'round', d: 'M9.500 16.500l4.300 4.300 8.700-9.300' }]],
    camera: [
      ['defs', {}, [
        grad('linearGradient', 'cmBody', { x1: 0, y1: 0, x2: 0, y2: 1 }, [[0, '#90a4ae'], [1, '#37474f']]),
        grad('radialGradient', 'cmLens', { cx: 0.35, cy: 0.3, r: 0.9 }, [[0, '#90caf9'], [0.6, '#1e88e5'], [1, '#0d3c78']])]],
      ['path', { fill: '#546e7a', d: 'M11 10l2-4h6l2 4Z' }],
      ['rect', { x: 3.5, y: 9, width: 25, height: 17.5, rx: 4, fill: 'url(#cmBody)' }],
      ['circle', { cx: 16, cy: 17.6, r: 6, fill: '#eceff1' }],
      ['circle', { cx: 16, cy: 17.6, r: 4.2, fill: 'url(#cmLens)' }],
      ['circle', { cx: 14.6, cy: 16.2, r: 1.1, fill: '#fff', opacity: 0.85 }],
      ['circle', { cx: 24.3, cy: 12.6, r: 1.2, fill: '#ffd54f' }]],
    receipt: [
      ['path', { fill: '#fffdf7', stroke: '#d6cbb9', 'stroke-width': 1.2, 'stroke-linejoin': 'round', d: 'M8 4h16v24l-2.700-1.800L18.700 28 16 26.200 13.300 28l-2.600-1.800L8 28Z' }],
      ['path', { fill: 'none', stroke: '#b3a794', 'stroke-width': 1.6, 'stroke-linecap': 'round', d: 'M12 10h8M12 14h8M12 18h5' }],
      ['path', { fill: 'none', stroke: '#d9480f', 'stroke-width': 2.2, 'stroke-linecap': 'round', d: 'M12 22.500h8' }]],
    calculator: [
      ['defs', {}, [grad('linearGradient', 'clBody', { x1: 0, y1: 0, x2: 1, y2: 1 }, [[0, '#748ffc'], [1, '#2b3a9e']])]],
      ['rect', { x: 7, y: 3, width: 18, height: 26, rx: 3.5, fill: 'url(#clBody)' }],
      ['rect', { x: 10, y: 6, width: 12, height: 6, rx: 1.5, fill: '#d3f9d8' }],
      ['path', { fill: 'none', stroke: '#edf2ff', 'stroke-width': 3, 'stroke-linecap': 'round', d: 'M11.500 16.500h.01M16 16.500h.01M11.500 21h.01M16 21h.01M11.500 25.500h.01M16 25.500h.01' }],
      ['path', { fill: 'none', stroke: '#ffa94d', 'stroke-width': 3, 'stroke-linecap': 'round', d: 'M20.500 16.500h.01M20.500 21v4.500' }]],
    party: [
      ['defs', {}, [grad('linearGradient', 'ptCone', { x1: 0, y1: 0, x2: 1, y2: 1 }, [[0, '#ffe066'], [1, '#f08c00']])]],
      ['path', { fill: 'url(#ptCone)', d: 'M4 28l7-17 10 10Z' }],
      ['path', { fill: 'none', stroke: '#e8590c', 'stroke-width': 1.6, opacity: 0.7, d: 'M8.500 17.500l6 6M6.500 22.500l3.500 3.500' }],
      ['circle', { cx: 22, cy: 6, r: 1.8, fill: '#ff4d8d' }],
      ['circle', { cx: 27, cy: 14, r: 1.5, fill: '#5c7cfa' }],
      ['circle', { cx: 15, cy: 4.500, r: 1.4, fill: '#51cf66' }],
      ['rect', { x: 24, y: 20, width: 3, height: 3, rx: 0.6, fill: '#ffd43b', transform: 'rotate(20 25.5 21.5)' }],
      ['path', { fill: 'none', stroke: '#ff4d8d', 'stroke-width': 1.8, 'stroke-linecap': 'round', d: 'M17 12c1-2.500 3-3.500 5.500-3' }],
      ['path', { fill: 'none', stroke: '#5c7cfa', 'stroke-width': 1.8, 'stroke-linecap': 'round', d: 'M20 15.500c2.500-.5 4.500.5 5.500 2.500' }]],
    sunrise: [
      ['defs', {}, [grad('radialGradient', 'srBody', { cx: 0.4, cy: 0.9, r: 0.9 }, [[0, '#fff3a6'], [0.6, '#ffb300'], [1, '#f76707']])]],
      ['path', { fill: 'none', stroke: '#ffb300', 'stroke-width': 2.6, 'stroke-linecap': 'round', d: 'M16 4.500v3.500M6 9.500l2.500 2.500M26 9.500l-2.500 2.500M2.500 19.500h3.500M26 19.500h3.500' }],
      ['path', { fill: 'url(#srBody)', d: 'M8 21a8 8 0 0 1 16 0Z' }],
      ['path', { fill: 'none', stroke: '#f08c00', 'stroke-width': 2.6, 'stroke-linecap': 'round', d: 'M4 24.500h24M10 28.500h12' }]],
    plate: [
      ['circle', { cx: 16, cy: 17, r: 9.5, fill: '#f8f9fa', stroke: '#ced4da', 'stroke-width': 1.2 }],
      ['circle', { cx: 16, cy: 17, r: 5.8, fill: '#fff', stroke: '#e9ecef', 'stroke-width': 1.2 }],
      ['path', { fill: 'none', stroke: '#868e96', 'stroke-width': 2.2, 'stroke-linecap': 'round', d: 'M4.500 4v7M2.500 4v5a2 2 0 0 0 4 0V4M4.500 11.500V28' }],
      ['path', { fill: '#adb5bd', stroke: '#868e96', 'stroke-width': 1.6, 'stroke-linejoin': 'round', d: 'M28 4c-2 2-3 5-3 9.500h3Z' }],
      ['path', { fill: 'none', stroke: '#868e96', 'stroke-width': 2.2, 'stroke-linecap': 'round', d: 'M28 13.500V28' }]],
    bag: [
      ['defs', {}, [grad('linearGradient', 'bgBody', { x1: 0, y1: 0, x2: 1, y2: 1 }, [[0, '#ffc078'], [1, '#e8590c']])]],
      ['path', { fill: 'none', stroke: '#8a3d06', 'stroke-width': 2.4, 'stroke-linecap': 'round', d: 'M11.500 13v-3.500a4.500 4.500 0 0 1 9 0V13' }],
      ['path', { fill: 'url(#bgBody)', d: 'M7.500 11h17l1.500 15a2.200 2.200 0 0 1-2.200 2.400H8.200A2.200 2.200 0 0 1 6 26Z' }],
      ['path', { fill: 'none', stroke: '#fff', 'stroke-width': 2, 'stroke-linecap': 'round', opacity: 0.85, d: 'M12 19.500c1 2.500 2.300 3.500 4 3.500s3-1 4-3.500' }]],
    pax: [
      ['circle', { cx: 12, cy: 11, r: 5, fill: 'currentColor' }],
      ['path', { fill: 'currentColor', d: 'M3 27c0-5.500 4-9 9-9s9 3.500 9 9Z' }],
      ['circle', { cx: 23, cy: 12, r: 3.800, fill: 'currentColor', opacity: 0.55 }],
      ['path', { fill: 'currentColor', opacity: 0.55, d: 'M22 18.200c4 .2 7 3.300 7 8.800h-6c0-3.500-1-6.500-3-8.300.6-.3 1.300-.5 2-.5Z' }]],
    sun: [
      ['defs', {}, [grad('radialGradient', 'snBody', { cx: 0.38, cy: 0.32, r: 0.8 }, [[0, '#fff9c4'], [0.6, '#ffc107'], [1, '#f08c00']])]],
      ['path', { fill: 'none', stroke: '#ffb300', 'stroke-width': 2.8, 'stroke-linecap': 'round', d: 'M16 2v4M16 26v4M2 16h4M26 16h4M6.100 6.100l2.800 2.800M23.100 23.100l2.800 2.800M6.100 25.900l2.800-2.800M23.100 8.900l2.800-2.800' }],
      ['circle', { cx: 16, cy: 16, r: 6.8, fill: 'url(#snBody)' }]],
    moon: [
      ['defs', {}, [grad('linearGradient', 'mnBody', { x1: 0, y1: 0, x2: 1, y2: 1 }, [[0, '#fff3bf'], [1, '#f2a900']])]],
      ['path', { fill: 'url(#mnBody)', d: 'M21 4a12 12 0 1 0 7.500 17.500A10 10 0 0 1 21 4Z' }],
      ['path', { fill: '#fff3bf', d: 'M25 5' + SPARK }]],
  };

  /** Ícono a color listo para poner en la página. @param {string} name clave de UI_ICONS o PERSON_ICONS @param {string} [cls] clase extra @returns {SVGElement} */
  function icon(name, cls) {
    const svg = svgFrom(UI_ICONS[name] || PERSON_ICONS[name] || [], 32);
    svg.setAttribute('class', 'ic' + (cls ? ' ' + cls : ''));
    return svg;
  }

  /* ---------- movimiento ---------- */

  const flash = new Map(); // id -> clase de animación para el próximo dibujado
  const lastNums = {};
  let lastPct = null;
  const reduceMotion = function () { return window.matchMedia('(prefers-reduced-motion: reduce)').matches; };
  const nextFrame = function (fn) { requestAnimationFrame(function () { requestAnimationFrame(fn); }); };

  /** Anima la salida de un elemento antes de quitarlo. @param {HTMLElement} el elemento @returns {Promise<void>} */
  function leave(el) {
    if (reduceMotion()) return Promise.resolve();
    el.classList.add('leaving');
    return new Promise(function (resolve) { setTimeout(resolve, 280); });
  }

  /** Número grande que cuenta hasta su valor. @param {string} key nombre del contador @param {number} value valor final @returns {HTMLElement} */
  function counter(key, value) {
    const el = h('strong', { class: 'big' }, fmt(value));
    const from = lastNums[key] == null ? 0 : lastNums[key];
    lastNums[key] = value;
    if (from === value || reduceMotion()) return el;
    const start = performance.now();
    const step = function (now) {
      const t = Math.min(1, (now - start) / 600);
      el.textContent = fmt(from + (value - from) * (1 - Math.pow(1 - t, 3)));
      if (t < 1) requestAnimationFrame(step);
    };
    requestAnimationFrame(step);
    return el;
  }

  /** Lluvia de confeti al completar el mercado. */
  function confetti() {
    if (reduceMotion()) return;
    const box = h('div', { class: 'confetti', 'aria-hidden': 'true' });
    const colors = ['#ff7a3d', '#ffd43b', '#ff4d8d', '#5c7cfa', '#51cf66', '#ffffff'];
    for (let n = 0; n < 80; n++) {
      const bit = h('i');
      bit.style.left = Math.random() * 100 + '%';
      bit.style.background = colors[n % colors.length];
      bit.style.setProperty('--x', Math.round(Math.random() * 260 - 130) + 'px');
      bit.style.setProperty('--r', Math.round(Math.random() * 1000 - 500) + 'deg');
      bit.style.animationDuration = (1.7 + Math.random() * 1.5).toFixed(2) + 's';
      bit.style.animationDelay = (Math.random() * 0.5).toFixed(2) + 's';
      box.append(bit);
    }
    document.body.append(box);
    setTimeout(function () { box.remove(); }, 4000);
  }

  // Íconos de la barra inferior: trazo simple que toma el color del texto (sirve en claro y oscuro).
  const DOCK_ICONS = {
    menu: [['path', { d: 'M4 3v6.500a2.500 2.500 0 0 0 2.500 2.500h1a2.500 2.500 0 0 0 2.500-2.500V3M7 3v18M20 14V3a5 5 0 0 0-4.500 5v4.500a1.500 1.500 0 0 0 1.500 1.500h3Zm0 0v7' }]],
    list: [['path', { d: 'M3 6l1.5 1.5L7 5M3 12l1.5 1.5L7 11M3 18l1.5 1.5L7 17M11 6h10M11 12h10M11 18h10' }]],
    receipt: [['path', { d: 'M5 3v18l2.300-1.500L9.700 21 12 19.500 14.300 21l2.400-1.500L19 21V3ZM9 8h6M9 12h6' }]],
    scale: [['path', { d: 'M12 4v16M8 20h8M4 7h16M6 7l-3 7a3 3 0 0 0 6 0ZM18 7l-3 7a3 3 0 0 0 6 0Z' }]],
    users: [['path', { d: 'M16 20v-1.500a4 4 0 0 0-4-4H7a4 4 0 0 0-4 4V20M21 20v-1.500a4 4 0 0 0-3-3.870M15.500 4.630a4 4 0 0 1 0 7.750' }], ['circle', { cx: 9.5, cy: 8.5, r: 4 }]],
  };

  /** Arma un SVG. @param {Array} parts lista de [etiqueta, atributos] @param {number} size lado del viewBox @returns {SVGElement} */
  function svgFrom(parts, size) {
    const build = function (part) {
      const node = document.createElementNS(SVG_NS, part[0]);
      Object.keys(part[1]).forEach(function (k) { node.setAttribute(k, part[1][k]); });
      (part[2] || []).forEach(function (kid) { node.append(build(kid)); });
      return node;
    };
    const svg = document.createElementNS(SVG_NS, 'svg');
    svg.setAttribute('viewBox', '0 0 ' + size + ' ' + size);
    svg.setAttribute('aria-hidden', 'true');
    parts.forEach(function (part) { svg.append(build(part)); });
    return svg;
  }

  /** Dibuja el ícono de una persona. @param {string} name clave de PERSON_ICONS @returns {SVGElement} */
  function personIcon(name) { return svgFrom(PERSON_ICONS[name] || PERSON_ICONS.smile, 32); }

  function avatar(person, extra) {
    const cls = 'avatar c' + (person ? person.c : 0) + (extra ? ' ' + extra : '');
    if (!person) return h('span', { class: cls }, '?');
    const url = photoUrls.get('p:' + person.id);
    if (url) return h('img', { class: cls, src: url, alt: person.name, title: person.name });
    return h('span', { class: cls, title: person.name, role: 'img', 'aria-label': person.name }, personIcon(person.icon));
  }

  let toastTimer;
  function toast(msg) {
    const t = $('toast');
    t.textContent = msg;
    t.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { t.classList.remove('show'); }, 2600);
  }

  /* ---------- vista: lista ---------- */

  const OPEN_KEY = 'mercado-parche-abiertas';
  let openCats = null; // categorías desplegadas en este teléfono (no se sincroniza)
  let addingIn = null; // categoría con el formulario de agregar abierto

  /**
   * Selector de persona dentro de la app.
   * @param {string} title pregunta @param {string} hint texto de apoyo
   * @param {string|null} current id de la persona marcada ahora @param {function(object)} onPick qué hacer con la elegida
   */
  function pickPerson(title, hint, current, onPick) {
    $('whoTitle').textContent = title;
    $('whoHint').textContent = hint;
    const list = $('whoList');
    list.replaceChildren.apply(list, state.people.map(function (p) {
      return h('button', { type: 'button', class: 'chip' + (p.id === current ? ' on' : ''), 'aria-pressed': String(p.id === current), onclick: function () {
        $('whoDialog').close();
        onPick(p);
      } }, avatar(p, 'sm'), p.name);
    }));
    $('whoDialog').showModal();
  }

  /** Abre el selector de "¿Quién eres?" (el avatar del encabezado). */
  function openWhoDialog() {
    pickPerson('¿Quién eres?', 'Lo que marques, agregues o cambies queda con tu ícono.', me, function (p) {
      me = p.id;
      localStorage.setItem(ME_KEY, me);
      render();
      toast('Ahora eres ' + p.name);
    });
  }

  /** Marca varios productos como comprados por una persona. @param {object[]} items productos @param {string} by id del comprador */
  function markItems(items, by) {
    items.forEach(function (i) { i.done = true; i.by = by; flash.set(i.id, 'just-done'); });
    CATS.forEach(function (c) {
      const mates = state.items.filter(function (i) { return i.cat === c.id; });
      if (mates.length && items.some(function (i) { return i.cat === c.id; }) && mates.every(function (i) { return i.done; })) flash.set('cat:' + c.id, 'pop');
    });
    commit();
    if (state.items.length && state.items.every(function (i) { return i.done; })) confetti();
  }

  function unmarkItems(items) {
    items.forEach(function (i) { i.done = false; i.by = null; flash.set(i.id, 'just-undone'); });
    commit();
  }

  /** Pregunta quién compró y lo cambia en los productos ya marcados. @param {object[]} items productos marcados @param {string} what de qué se trata, para el título */
  function changeBuyer(items, what) {
    const same = items.every(function (i) { return i.by === items[0].by; }) ? items[0].by : null;
    pickPerson('¿Quién compró ' + what + '?', items.length === 1 ? 'Se cambia solo en este producto.' : 'Se cambia en los ' + items.length + ' productos ya marcados.', same, function (p) {
      items.forEach(function (i) { i.by = p.id; flash.set(i.id, 'just-edited'); });
      commit();
      toast(items.length === 1 ? 'Comprador: ' + p.name : p.name + ' quedó como comprador de ' + items.length + ' productos');
    });
  }

  /** Fila de acciones en grupo (toda la lista o una categoría). @param {object[]} items productos del grupo @param {string} what nombre del grupo @param {boolean} confirmMark pedir confirmación al marcar */
  function bulkTools(items, what, confirmMark) {
    const pending = items.filter(function (i) { return !i.done; });
    const bought = items.filter(function (i) { return i.done; });
    if (!items.length) return null;
    return h('div', { class: 'tools' },
      pending.length ? h('button', { type: 'button', class: 'tool', onclick: async function () {
        const who = byId(me);
        if (confirmMark && !await ask('Se marcan los ' + pending.length + ' productos que faltan como comprados por ' + who.name + '. ¿Seguro?')) return;
        markItems(pending, me);
      } }, icon('check', 'tiny'), 'Marcar todo') : null,
      bought.length ? h('button', { type: 'button', class: 'tool', onclick: function () { changeBuyer(bought, what); } }, icon('pax', 'tiny'), 'Cambiar comprador') : null,
      bought.length ? h('button', { type: 'button', class: 'tool', onclick: async function () {
        if (!await ask('Se desmarcan ' + bought.length + ' productos de ' + what + ' y se borra quién los compró. ¿Seguro?')) return;
        unmarkItems(bought);
      } }, icon('x', 'tiny'), 'Desmarcar todo') : null);
  }

  function itemRow(item) {
    const buyer = byId(item.by);
    const editor = byId(item.mod);
    const check = h('input', { type: 'checkbox', checked: item.done, id: 'chk-' + item.id,
      onchange: function () {
        item.done = check.checked;
        item.by = item.done ? me : null;
        flash.set(item.id, item.done ? 'just-done' : 'just-undone');
        const mates = state.items.filter(function (i) { return i.cat === item.cat; });
        if (item.done && mates.every(function (i) { return i.done; })) flash.set('cat:' + item.cat, 'pop');
        commit();
        if (item.done && state.items.every(function (i) { return i.done; })) confetti();
      } });
    // Tocar la fila marca el producto; los tres puntos (o mantener presionado) abren editar y quitar.
    return h('li', { class: 'item slim' + (item.done ? ' done' : '') + (flash.has(item.id) ? ' ' + flash.get(item.id) : ''),
      oncontextmenu: function (ev) { ev.preventDefault(); editItem(item); } },
      check,
      h('label', { for: 'chk-' + item.id },
        h('span', { class: 'iname' }, item.name,
          editor && h('span', { class: 'dot c' + editor.c, title: 'Agregado o cambiado por ' + editor.name })),
        item.qty && h('span', { class: 'iqty' }, item.qty)),
      item.done && h('button', { type: 'button', class: 'buyer-btn', title: 'Cambiar quién lo compró', 'aria-label': 'Cambiar quién compró ' + item.name,
        onclick: function () { changeBuyer([item], item.name); } }, avatar(buyer, 'xs')),
      h('button', { type: 'button', class: 'icon more', title: 'Editar o quitar', 'aria-label': 'Editar o quitar ' + item.name,
        onclick: function () { editItem(item); } }, icon('dots')));
  }

  function editItem(item) {
    editingItem = item;
    $('itemName').value = item.name;
    $('itemQty').value = item.qty;
    const editor = byId(item.mod);
    const buyer = item.done ? byId(item.by) : null;
    $('itemMeta').textContent = [editor && 'Agregado o cambiado por ' + editor.name + '.', buyer && 'Lo compró ' + buyer.name + '.'].filter(Boolean).join(' ');
    $('itemError').textContent = '';
    $('itemDialog').showModal();
  }

  function submitItem(ev) {
    ev.preventDefault();
    const item = editingItem;
    const newName = cleanText($('itemName').value);
    const newQty = cleanText($('itemQty').value, 40);
    if (!newName) { $('itemError').textContent = 'Escribe el nombre del producto.'; return; }
    $('itemDialog').close();
    if (!item || (newName === item.name && newQty === item.qty)) return;
    item.name = newName;
    item.qty = newQty;
    item.mod = me;
    flash.set(item.id, 'just-edited');
    commit();
  }

  /**
   * Confirmación dentro de la app (reemplaza al confirm del navegador).
   * @param {string} message pregunta
   * @returns {Promise<boolean>} true si la persona acepta
   */
  function ask(message) {
    return new Promise(function (resolve) {
      const dlg = $('confirmDialog');
      $('confirmMsg').textContent = message;
      dlg.returnValue = '';
      dlg.onclose = function () { resolve(dlg.returnValue === 'yes'); };
      dlg.showModal();
    });
  }

  function addItemForm(cat) {
    const name = h('input', { type: 'text', maxLength: MAX_TEXT, placeholder: 'Producto', 'aria-label': 'Producto nuevo en ' + cat.name });
    const qty = h('input', { type: 'text', maxLength: 40, placeholder: 'Cant.', class: 'qty', 'aria-label': 'Cantidad' });
    return h('form', { class: 'add', onsubmit: function (ev) {
      ev.preventDefault();
      const n = cleanText(name.value);
      if (!n) { name.focus(); return; }
      const id = uid();
      flash.set(id, 'just-added');
      state.items.push({ id: id, cat: cat.id, name: n, qty: cleanText(qty.value, 40), done: false, by: null, mod: me, o: Date.now() });
      commit();
      focusAddInput();
    } }, name, qty, h('button', { type: 'submit', class: 'plus', 'aria-label': 'Agregar' }, icon('plus')));
  }

  function focusAddInput() {
    setTimeout(function () { const input = document.querySelector('.acc.open form.add input'); if (input) input.focus(); }, 0);
  }

  function renderLista() {
    const total = state.items.length;
    const done = state.items.filter(function (i) { return i.done; }).length;
    const pct = total ? Math.round((done / total) * 100) : 0;
    const ring = h('div', { class: 'ring sm', role: 'img', 'aria-label': pct + '% comprado' }, h('span', null, pct + '%'));
    ring.style.setProperty('--p', String(lastPct == null ? 0 : lastPct));
    nextFrame(function () { ring.style.setProperty('--p', String(pct)); });
    lastPct = pct;

    if (!openCats) { // primera vez: abre la primera categoría con cosas por comprar
      let saved = null;
      try { saved = JSON.parse(localStorage.getItem(OPEN_KEY)); } catch (e) { saved = null; }
      const firstPending = CATS.find(function (c) { return state.items.some(function (i) { return i.cat === c.id && !i.done; }); });
      openCats = new Set(Array.isArray(saved) ? saved.filter(function (x) { return typeof x === 'string'; }) : firstPending ? [firstPending.id] : []);
    }

    const out = [
      h('section', { class: 'card progress' },
        h('div', { class: 'ringrow' },
          ring,
          h('div', null,
            h('strong', { class: 'ringtitle' }, done === total && total ? [icon('party'), ' ¡Mercado completo!'] : done + ' de ' + total + ' listos'),
            h('label', { class: 'switch' },
              h('input', { type: 'checkbox', checked: onlyPending, onchange: function (ev) { onlyPending = ev.target.checked; render(); } }),
              'Mostrar solo lo que falta'))),
        bulkTools(state.items, 'toda la lista', true))];

    CATS.forEach(function (cat) {
      const all = state.items.filter(function (i) { return i.cat === cat.id; });
      const shown = onlyPending ? all.filter(function (i) { return !i.done; }) : all;
      const catDone = all.filter(function (i) { return i.done; }).length;
      const complete = all.length > 0 && catDone === all.length;
      if (onlyPending && complete) return;
      const open = openCats.has(cat.id);
      const fill = h('i');
      fill.style.width = (all.length ? Math.round((catDone / all.length) * 100) : 0) + '%';
      out.push(h('section', { class: 'card acc' + (open ? ' open' : '') + (complete ? ' complete' : '') },
        h('button', { type: 'button', class: 'acc-head', 'aria-expanded': String(open), onclick: function () {
          if (open) { openCats.delete(cat.id); if (addingIn === cat.id) addingIn = null; } else { openCats.add(cat.id); flash.set('open:' + cat.id, 'opening'); }
          try { localStorage.setItem(OPEN_KEY, JSON.stringify(Array.from(openCats))); } catch (e) { /* sin espacio */ }
          render();
        } },
          icon(cat.icon, 'cat-ic'),
          h('span', { class: 'acc-name' }, cat.name),
          h('span', { class: 'count' + (complete ? ' full' : '') + (flash.has('cat:' + cat.id) ? ' pop' : '') }, catDone + '/' + all.length),
          icon('chev', 'chev')),
        h('div', { class: 'catbar' }, fill),
        open && h('div', { class: 'acc-body' + (flash.has('open:' + cat.id) ? ' opening' : '') },
          bulkTools(all, cat.name, false),
          shown.length ? h('ul', null, shown.map(itemRow))
            : h('p', { class: 'hint acc-empty' }, all.length ? 'Todo comprado en esta categoría.' : 'Todavía no hay productos aquí.'),
          addingIn === cat.id ? addItemForm(cat)
            : h('button', { type: 'button', class: 'add-row', onclick: function () { addingIn = cat.id; render(); focusAddInput(); } }, icon('plus', 'dark tiny'), 'Agregar producto'))));
    });
    return out;
  }

  /* ---------- vista: menú ---------- */

  const TRIP_TZ = 'America/Bogota'; // todas las fechas y horas del menú se leen en hora de Colombia
  const MEALS = { des: { name: 'Desayuno', icon: 'sunrise', order: 0 }, alm: { name: 'Almuerzo', icon: 'sun', order: 1 }, com: { name: 'Comida', icon: 'moon', order: 2 } };
  const OUT = { rest: ['plate', 'Restaurante'], dom: ['bag', 'Domicilio'] };
  const BREAKFAST = ['i7', 'i6', 'i15', 'i8', 'i11'];
  // Menú original: [fecha, comida, personas, plato, ids de productos de la lista | 'rest' | 'dom'].
  const SEED_MENU = [
    ['2026-12-18', 'com', 4, 'Spaghetti a la boloñesa', ['i16', 'i17']],
    ['2026-12-19', 'des', 4, 'Huevos con jamón, Milo y arepas', BREAKFAST],
    ['2026-12-19', 'alm', 5, 'Hamburguesas', ['i5', 'i13', 'i10', 'i24', 'i23', 'i21']],
    ['2026-12-19', 'com', 6, 'Asado de punta de anca', ['i0', 'i2', 'i9']],
    ['2026-12-20', 'des', 6, 'Huevos con jamón, Milo y arepas', BREAKFAST],
    ['2026-12-20', 'alm', 6, 'Tacos de camarón', ['i4', 'i22', 'i14', 'i19', 'i21', 'i18']],
    ['2026-12-20', 'com', 6, 'Asado de costillas', ['i1', 'i3', 'i2', 'i12']],
    ['2026-12-21', 'des', 5, 'Huevos con jamón, Milo y arepas', BREAKFAST],
    ['2026-12-21', 'alm', 5, 'Alejandría Restaurante', 'rest'],
    ['2026-12-21', 'com', 4, 'Nutria Domis', 'dom'],
    ['2026-12-22', 'des', 4, 'Huevos con jamón, Milo y arepas', BREAKFAST],
  ];
  let menuDay = null; // día elegido en la tira; null = el que toque según la fecha
  let editingMeal = null;

  /** Menú original como comidas editables. @returns {object[]} comidas */
  function seedMeals() {
    return SEED_MENU.map(function (m, i) {
      const out = typeof m[4] === 'string' ? m[4] : '';
      return { id: 'm' + i, date: m[0], k: m[1], pax: m[2], title: m[3], out: out, items: out ? [] : m[4].slice() };
    });
  }

  /** Comidas agrupadas por día, en orden. @returns {{date:string, meals:object[]}[]} */
  function menuDays() {
    const byDate = {};
    state.meals.forEach(function (m) { (byDate[m.date] = byDate[m.date] || []).push(m); });
    return Object.keys(byDate).sort().map(function (date) {
      return { date: date, meals: byDate[date].sort(function (x, y) { return MEALS[x.k].order - MEALS[y.k].order; }) };
    });
  }

  /** Fecha y hora actuales en Colombia. @returns {{date:string, hour:number, clock:string}} date como AAAA-MM-DD */
  function bogotaNow() {
    const now = new Date();
    const parts = {};
    new Intl.DateTimeFormat('en-CA', { timeZone: TRIP_TZ, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', hourCycle: 'h23' })
      .formatToParts(now).forEach(function (p) { parts[p.type] = p.value; });
    return { date: parts.year + '-' + parts.month + '-' + parts.day, hour: Number(parts.hour) % 24,
      clock: new Intl.DateTimeFormat('es-CO', { timeZone: TRIP_TZ, hour: 'numeric', minute: '2-digit' }).format(now) };
  }

  const dayPart = function (date, opts) { return new Intl.DateTimeFormat('es-CO', Object.assign({ timeZone: 'UTC' }, opts)).format(new Date(date + 'T12:00:00Z')); };
  const capFirst = function (text) { return text.charAt(0).toUpperCase() + text.slice(1); };
  const daysBetween = function (a, b) { return Math.round((Date.parse(b + 'T12:00:00Z') - Date.parse(a + 'T12:00:00Z')) / 86400000); };
  const slotNow = function (hour) { return hour < 11 ? 0 : hour < 16 ? 1 : 2; }; // desayuno, almuerzo, comida

  /** Estado de una comida frente al momento actual. @returns {'past'|'now'|'next'} */
  function mealStatus(meal, now) {
    if (meal.date < now.date) return 'past';
    if (meal.date > now.date) return 'next';
    const slot = slotNow(now.hour);
    return MEALS[meal.k].order < slot ? 'past' : MEALS[meal.k].order === slot ? 'now' : 'next';
  }

  function mealRow(meal, now, upNext) {
    const info = MEALS[meal.k];
    const status = mealStatus(meal, now);
    const items = meal.items.map(function (id) { return state.items.find(function (i) { return i.id === id; }); }).filter(Boolean);
    const bought = items.filter(function (i) { return i.done; }).length;
    return h('li', { class: 'meal ' + status + (flash.has(meal.id) ? ' ' + flash.get(meal.id) : '') },
      h('span', { class: 'meal-node' }, icon(info.icon)),
      h('div', { class: 'meal-body' },
        h('div', { class: 'row' },
          h('span', { class: 'meal-kind' }, info.name,
            status === 'now' && h('span', { class: 'tag now' }, 'Ahora'),
            upNext && h('span', { class: 'tag' }, 'Sigue'),
            status === 'past' && h('span', { class: 'tag done' }, 'Listo')),
          h('span', { class: 'meal-tools' },
            h('span', { class: 'pax', title: meal.pax + ' personas' }, icon('pax', 'tiny'), meal.pax),
            h('button', { type: 'button', class: 'icon', title: 'Editar', 'aria-label': 'Editar ' + info.name.toLowerCase() + ': ' + meal.title,
              onclick: function () { openMealDialog(meal, meal.date); } }, icon('pencil')))),
        h('strong', { class: 'meal-title' }, meal.title),
        meal.out ? h('div', { class: 'ings' }, h('span', { class: 'ing out' }, icon(OUT[meal.out][0], 'tiny'), OUT[meal.out][1]))
          : items.length ? h('div', { class: 'ings' }, items.map(function (item) {
            return h('span', { class: 'ing' + (item.done ? ' ok' : ''), title: item.done ? 'Ya se compró' : 'Falta comprarlo' }, item.done && icon('check', 'tiny'), item.name);
          })) : h('span', { class: 'hint' }, 'Sin ingredientes de la lista. Toca el lápiz para elegirlos.'),
        !meal.out && items.length ? h('span', { class: 'hint' }, bought === items.length ? 'Todo comprado para esta comida' : bought + ' de ' + items.length + ' ingredientes comprados') : null));
  }

  function renderMenu() {
    const now = bogotaNow();
    const days = menuDays();
    const leaf = h('div', { class: 'leaf', 'aria-hidden': 'true' },
      h('small', null, dayPart(now.date, { month: 'short' }).replace('.', '')),
      h('b', null, dayPart(now.date, { day: 'numeric' })),
      h('span', null, dayPart(now.date, { weekday: 'short' }).replace('.', '')));
    const clock = h('span', { class: 'hint clock' }, h('i', { class: 'pulse-dot' }), 'Hora de Colombia: ' + now.clock);
    const addButton = function (date) {
      return h('button', { type: 'button', class: 'ghost wide add-meal', onclick: function () { openMealDialog(null, date); } }, icon('plus', 'dark'), 'Agregar comida');
    };
    if (!days.length) {
      return [
        h('section', { class: 'card menu-hero' }, leaf, h('div', { class: 'menu-hero-text' }, h('strong', null, 'Todavía no hay menú'), h('span', null, 'Agrega la primera comida del paseo.'), clock)),
        h('section', { class: 'card empty-state' }, icon('plate'), h('strong', null, 'El menú está vacío'), addButton(now.date)),
      ];
    }
    const first = days[0].date;
    const last = days[days.length - 1].date;
    const today = days.find(function (d) { return d.date === now.date; });
    const shown = days.find(function (d) { return d.date === menuDay; }) || today || (now.date < first ? days[0] : days[days.length - 1]);

    let coming = null; // primera comida que no ha pasado
    days.forEach(function (d) { d.meals.forEach(function (m) { if (!coming && mealStatus(m, now) !== 'past') coming = m; }); });

    let headline;
    let sub;
    if (now.date < first) {
      const n = daysBetween(now.date, first);
      headline = n === 1 ? 'Falta 1 día para el paseo' : 'Faltan ' + n + ' días para el paseo';
      sub = 'Empezamos el ' + dayPart(first, { weekday: 'long', day: 'numeric', month: 'long' }) + ' con ' + days[0].meals[0].title.toLowerCase() + '.';
    } else if (now.date > last) {
      headline = 'El paseo ya terminó';
      sub = 'Aquí queda el menú de recuerdo. ¡Qué buen parche!';
    } else {
      headline = 'Día ' + (daysBetween(first, now.date) + 1) + ' de ' + (daysBetween(first, last) + 1);
      const isNow = coming && mealStatus(coming, now) === 'now';
      sub = !coming ? 'Ya no quedan comidas por hacer.'
        : (isNow ? 'Ahora: ' : coming.date === now.date ? 'Sigue: ' : 'Después: ') + MEALS[coming.k].name.toLowerCase() + ' · ' + coming.title;
    }

    const strip = h('div', { class: 'days', role: 'tablist', 'aria-label': 'Días del paseo' }, days.map(function (d) {
      const cls = 'day' + (d === shown ? ' on' : '') + (d.date === now.date ? ' today' : '') + (d.date < now.date ? ' past' : '');
      return h('button', { type: 'button', class: cls, role: 'tab', 'aria-selected': String(d === shown), onclick: function () {
        menuDay = d.date;
        flash.set('menu', 'swap');
        render();
      } },
        h('small', null, dayPart(d.date, { weekday: 'short' }).replace('.', '')),
        h('b', null, dayPart(d.date, { day: 'numeric' })),
        h('span', { class: 'dots' }, d.meals.map(function (m) { return h('i', { class: mealStatus(m, now) }); })),
        d.date === now.date && h('em', null, 'Hoy'));
    }));

    return [
      h('section', { class: 'card menu-hero' }, leaf,
        h('div', { class: 'menu-hero-text' }, h('strong', null, headline), h('span', null, sub), clock)),
      strip,
      h('section', { class: 'card menu-day' + (shown.date === now.date ? ' is-today' : '') + (flash.has('menu') ? ' swap' : '') },
        h('h2', null, capFirst(dayPart(shown.date, { weekday: 'long', day: 'numeric', month: 'long' })),
          shown.date === now.date && h('span', { class: 'tag now' }, 'Hoy')),
        h('ul', { class: 'meals' }, shown.meals.map(function (m) {
          return mealRow(m, now, coming === m && mealStatus(m, now) === 'next');
        })),
        addButton(shown.date)),
      h('p', { class: 'hint center' }, 'Toca el lápiz para cambiar una comida. Los ingredientes con visto bueno ya están marcados en la lista.'),
    ];
  }

  /** Abre el formulario de comida. @param {object|null} meal comida a editar, o null para una nueva @param {string} date día sugerido (AAAA-MM-DD) */
  function openMealDialog(meal, date) {
    editingMeal = meal;
    $('mealHeading').textContent = meal ? 'Editar comida' : 'Nueva comida';
    $('mealDate').value = meal ? meal.date : date;
    const kind = $('mealKind');
    const taken = state.meals.filter(function (m) { return m.date === date && m !== meal; }).map(function (m) { return m.k; });
    const firstFree = Object.keys(MEALS).find(function (k) { return taken.indexOf(k) < 0; }) || 'des';
    kind.replaceChildren.apply(kind, Object.keys(MEALS).map(function (k) {
      return h('option', { value: k, selected: k === (meal ? meal.k : firstFree) }, MEALS[k].name);
    }));
    $('mealName').value = meal ? meal.title : '';
    $('mealPax').textContent = String(meal ? meal.pax : state.people.length);
    $('mealOut').value = meal ? meal.out : '';
    $('mealIngBox').hidden = !!(meal && meal.out);
    const chosen = new Set(meal ? meal.items : []);
    const box = $('mealItems');
    box.replaceChildren.apply(box, state.items.map(function (item) {
      return h('label', { class: 'chip check small' }, h('input', { type: 'checkbox', value: item.id, checked: chosen.has(item.id) }), item.name);
    }));
    $('mealDelete').hidden = !meal;
    $('mealError').textContent = '';
    $('mealDialog').showModal();
  }

  function submitMeal(ev) {
    ev.preventDefault();
    const err = $('mealError');
    const date = $('mealDate').value;
    const k = $('mealKind').value;
    const title = cleanText($('mealName').value, 60);
    const out = $('mealOut').value === 'rest' || $('mealOut').value === 'dom' ? $('mealOut').value : '';
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) { err.textContent = 'Elige el día.'; return; }
    if (!Object.prototype.hasOwnProperty.call(MEALS, k)) { err.textContent = 'Elige cuál comida es.'; return; }
    if (!title) { err.textContent = 'Escribe qué se come.'; return; }
    if (state.meals.some(function (m) { return m !== editingMeal && m.date === date && m.k === k; })) {
      err.textContent = 'Ese día ya tiene ' + MEALS[k].name.toLowerCase() + '. Edita esa comida o elige otra.';
      return;
    }
    const meal = editingMeal || { id: uid() };
    meal.date = date;
    meal.k = k;
    meal.title = title;
    meal.pax = Math.min(50, Math.max(1, Number($('mealPax').textContent) || 1));
    meal.out = out;
    meal.items = out ? [] : Array.from($('mealItems').querySelectorAll('input:checked')).map(function (i) { return i.value; });
    if (!editingMeal) state.meals.push(meal);
    flash.set(meal.id, editingMeal ? 'just-edited' : 'just-added');
    menuDay = date;
    $('mealDialog').close();
    commit();
    toast('Menú actualizado');
  }

  /* ---------- vista: facturas ---------- */

  function billCard(bill) {
    const payer = byId(bill.payer);
    const share = Split.billShare(bill);
    const url = photoUrls.get('b:' + bill.id);
    let thumb;
    if (url) {
      thumb = h('button', { type: 'button', class: 'thumb', 'aria-label': 'Ver foto de la factura', onclick: function () {
        $('photoBig').src = url; $('photoDialog').showModal();
      } }, h('img', { src: url, alt: '' }));
    } else {
      thumb = h('div', { class: 'thumb empty', title: bill.hasPhoto ? 'La foto está en el teléfono de quien la subió' : 'Sin foto' }, icon(bill.hasPhoto ? 'camera' : 'receipt'));
    }
    const when = bill.date ? new Intl.DateTimeFormat('es-CO', { timeZone: TRIP_TZ, day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' }).format(new Date(bill.date)) : '';
    const card = h('article', { class: 'card ticket' + (flash.has(bill.id) ? ' ' + flash.get(bill.id) : '') },
      h('div', { class: 'ticket-top' },
        thumb,
        h('div', { class: 'ticket-main' },
          when && h('span', { class: 'ticket-date' }, when),
          h('strong', { class: 'ticket-title' }, bill.desc),
          h('div', { class: 'paid' }, avatar(payer, 'sm'), 'Pagó ' + (payer ? payer.name : '?')),
          h('strong', { class: 'ticket-amount' }, fmt(bill.amount)))),
      h('div', { class: 'perf', 'aria-hidden': 'true' }),
      h('div', { class: 'ticket-bottom' },
        h('div', { class: 'ticket-split' },
          h('div', { class: 'stack' }, bill.participants.map(function (id) { return avatar(byId(id), 'xs'); })),
          h('span', { class: 'share-pill', title: fmt(bill.amount) + ' ÷ ' + bill.participants.length + ' = ' + fmt(share) },
            '÷ ' + bill.participants.length + ' = ', h('b', null, fmt(share)), ' c/u')),
        h('div', { class: 'ticket-actions' },
          h('button', { type: 'button', class: 'icon', title: 'Editar', 'aria-label': 'Editar factura ' + bill.desc, onclick: function () { openBillDialog(bill); } }, icon('pencil')),
          h('button', { type: 'button', class: 'icon danger', title: 'Borrar', 'aria-label': 'Borrar factura ' + bill.desc, onclick: async function () {
            if (!await ask('¿Borrar la factura "' + bill.desc + '"? No se puede deshacer.')) return;
            await leave(card);
            state.bills = state.bills.filter(function (b) { return b !== bill; });
            deletePhoto('b:' + bill.id);
            commit();
          } }, icon('x')))));
    return card;
  }

  function renderFacturas() {
    const total = state.bills.reduce(function (s, b) { return s + b.amount; }, 0);
    const bills = state.bills.slice().sort(function (a, b) { return b.date - a.date; });
    const paid = {};
    bills.forEach(function (b) { paid[b.payer] = (paid[b.payer] || 0) + b.amount; });
    const payers = state.people.filter(function (p) { return paid[p.id]; }).sort(function (a, b) { return paid[b.id] - paid[a.id]; });
    return [
      h('section', { class: 'card hero bills-hero' },
        h('span', { class: 'hint' }, 'Total en facturas'),
        counter('facturas', total),
        h('span', { class: 'hint' }, bills.length + (bills.length === 1 ? ' factura' : ' facturas') + ' · ' + fmt(total / state.people.length) + ' por persona si todo se divide igual'),
        payers.length ? h('div', { class: 'paybar', role: 'img', 'aria-label': 'Cuánto pagó cada persona' }, payers.map(function (p) {
          const seg = h('span', { class: 'seg c' + p.c, title: p.name + ': ' + fmt(paid[p.id]) });
          seg.style.flexGrow = String(paid[p.id]);
          return seg;
        })) : null,
        payers.length ? h('div', { class: 'paylegend' }, payers.map(function (p) {
          return h('span', { class: 'payer' }, avatar(p, 'xs'), p.name, h('b', null, fmt(paid[p.id])));
        })) : null,
        h('button', { type: 'button', class: 'primary wide', onclick: function () { openBillDialog(null); } }, icon('plus'), 'Nueva factura')),
      bills.length ? bills.map(billCard)
        : h('section', { class: 'card empty-state' }, icon('receipt'),
          h('strong', null, 'Todavía no hay facturas'),
          h('span', { class: 'hint' }, 'Cuando alguien pague algo, que le tome foto al recibo y la suba aquí.')),
    ];
  }

  const OTHER = '__otro';
  let previewUrl = null;

  /** Muestra en el selector de foto la imagen elegida, la que ya tenía la factura, o el estado vacío. */
  function refreshPhotoPicker() {
    const file = $('billPhoto').files[0];
    const existing = editingBill && editingBill.hasPhoto ? photoUrls.get('b:' + editingBill.id) : null;
    if (previewUrl) { URL.revokeObjectURL(previewUrl); previewUrl = null; }
    if (file) previewUrl = URL.createObjectURL(file);
    const src = previewUrl || existing;
    $('billPreview').hidden = !src;
    if (src) $('billPreview').src = src; else $('billPreview').removeAttribute('src');
    $('billDrop').classList.toggle('has-photo', !!src);
    $('billDropTitle').textContent = file ? 'Foto lista' : src ? 'Cambiar foto' : 'Agregar foto';
    $('billPhotoNote').textContent = file ? cleanText(file.name, 40) : src ? 'Toca para elegir otra' : 'Toma una foto o elige una imagen';
    $('billPhotoClear').hidden = !file;
  }

  function openBillDialog(bill) {
    editingBill = bill;
    $('billTitle').textContent = bill ? 'Editar factura' : 'Nueva factura';
    const names = ['Todo el mercado'].concat(CATS.filter(function (c) { return c.id !== 'otro'; }).map(function (c) { return c.name; }));
    const known = !!bill && names.indexOf(bill.desc) >= 0;
    const cat = $('billCat');
    cat.replaceChildren.apply(cat, [h('option', { value: '', disabled: true, selected: !bill }, 'Elige una opción')]
      .concat(names.map(function (n) { return h('option', { value: n, selected: !!bill && bill.desc === n }, n); }))
      .concat([h('option', { value: OTHER, selected: !!bill && !known }, 'Otra cosa (escribir)…')]));
    $('billDesc').value = bill && !known ? bill.desc : '';
    $('billDesc').hidden = !(bill && !known);
    $('billAmount').value = bill ? bill.amount.toLocaleString('en-US') : '';
    $('billPhoto').value = '';
    $('billError').textContent = '';
    refreshPhotoPicker();
    const payer = $('billPayer');
    payer.replaceChildren.apply(payer, state.people.map(function (p) {
      return h('option', { value: p.id, selected: p.id === (bill ? bill.payer : me) }, p.name);
    }));
    const parts = $('billParticipants');
    parts.replaceChildren.apply(parts, state.people.map(function (p) {
      const on = bill ? bill.participants.indexOf(p.id) >= 0 : true;
      return h('label', { class: 'chip check' }, h('input', { type: 'checkbox', value: p.id, checked: on }), avatar(p, 'sm'), p.name);
    }));
    $('billDialog').showModal();
  }

  async function submitBill(ev) {
    ev.preventDefault();
    const err = $('billError');
    const desc = $('billCat').value === OTHER ? cleanText($('billDesc').value, 60) : cleanText($('billCat').value, 60);
    const amount = Number($('billAmount').value.replace(/\D/g, ''));
    const payer = $('billPayer').value;
    const participants = Array.from($('billParticipants').querySelectorAll('input:checked')).map(function (i) { return i.value; });
    if (!desc) { err.textContent = $('billCat').value === OTHER ? 'Escribe qué se compró.' : 'Elige qué se compró.'; return; }
    if (!(amount > 0 && amount <= MAX_AMOUNT)) { err.textContent = 'Escribe el valor total en pesos, solo números.'; return; }
    if (!byId(payer)) { err.textContent = 'Elige quién pagó.'; return; }
    if (!participants.length) { err.textContent = 'Elige al menos una persona para dividir.'; return; }
    const bill = editingBill || { id: uid(), date: Date.now(), hasPhoto: false, ph: 0 };
    const file = $('billPhoto').files[0];
    if (file) {
      try {
        bill.ph = await savePhoto('b:' + bill.id, await shrinkImage(file, 1200));
        bill.hasPhoto = true;
      } catch (e) {
        err.textContent = 'No se pudo guardar la foto: ' + e.message;
        return;
      }
    }
    bill.desc = desc; bill.amount = amount; bill.payer = payer; bill.participants = participants;
    if (!editingBill) state.bills.push(bill);
    flash.set(bill.id, editingBill ? 'just-edited' : 'just-added');
    $('billDialog').close();
    commit();
    toast('Factura guardada');
  }

  /* ---------- vista: cuentas ---------- */

  function summaryText(balances, transfers) {
    const total = state.bills.reduce(function (s, b) { return s + b.amount; }, 0);
    const lines = ['Mercado del Parche — cuentas', 'Total: ' + fmt(total), ''];
    state.people.forEach(function (p) {
      const b = balances[p.id];
      lines.push(p.name + ': pagó ' + fmt(b.paid) + ', le toca ' + fmt(b.owed));
    });
    lines.push('', transfers.length ? 'Para quedar a paz y salvo:' : 'Todos a paz y salvo');
    transfers.forEach(function (t) { lines.push('- ' + byId(t.from).name + ' → ' + byId(t.to).name + ': ' + fmt(t.amount)); });
    return lines.join('\n');
  }

  async function shareText(text) {
    try {
      if (navigator.share) { await navigator.share({ text: text }); return; }
      await navigator.clipboard.writeText(text);
      toast('Copiado. Pégalo en el grupo de WhatsApp.');
    } catch (e) {
      if (e && e.name !== 'AbortError') toast('No se pudo compartir');
    }
  }

  function formulasCard(balances) {
    return h('details', { class: 'card formulas' },
      h('summary', null, icon('calculator'), ' Las fórmulas (todo a la vista)'),
      h('ol', null,
        h('li', null, h('code', null, 'parte de una factura = valor ÷ nº de personas que participan')),
        h('li', null, h('code', null, 'pagó = suma de las facturas que pagó la persona')),
        h('li', null, h('code', null, 'le toca = suma de sus partes en las facturas donde participa')),
        h('li', null, h('code', null, 'balance = pagó − le toca + envió − recibió'), ' (envió/recibió son los pagos ya marcados como hechos). Positivo: le deben. Negativo: debe.'),
        h('li', null, 'Liquidación: cada balance se redondea al peso; quien más debe le paga a quien más le deben ',
          h('code', null, 'mín(deuda, saldo a favor)'), ' y se repite hasta que todos queden en cero. Nunca son más de (personas − 1) transferencias.')),
      state.people.map(function (p) {
        const b = balances[p.id];
        const rows = state.bills.filter(function (bill) { return bill.participants.indexOf(p.id) >= 0; }).map(function (bill) {
          return h('li', null, bill.desc + ': ' + fmt(bill.amount) + ' ÷ ' + bill.participants.length + ' = ' + fmt(Split.billShare(bill)));
        });
        return h('details', { class: 'person-math' },
          h('summary', null, avatar(p, 'xs'), ' ' + p.name + ': ' + fmt(b.balance)),
          h('p', null, 'Pagó: ' + fmt(b.paid)),
          h('p', null, 'Le toca: ' + fmt(b.owed)),
          rows.length ? h('ul', null, rows) : null,
          h('p', null, 'Envió: ' + fmt(b.sent) + ' · Recibió: ' + fmt(b.received)),
          h('p', null, h('code', null, fmt(b.paid) + ' − ' + fmt(b.owed) + ' + ' + fmt(b.sent) + ' − ' + fmt(b.received) + ' = ' + fmt(b.balance))));
      }),
      h('p', { class: 'hint' }, 'El código de estas fórmulas está en split.js y sus pruebas en tests/split.test.js.'));
  }

  function renderCuentas() {
    const ids = state.people.map(function (p) { return p.id; });
    const balances = Split.computeBalances(ids, state.bills, state.transfers);
    const transfers = Split.settle(balances);
    const total = state.bills.reduce(function (s, b) { return s + b.amount; }, 0);
    const maxAbs = Math.max.apply(null, ids.map(function (id) { return Math.abs(balances[id].balance); }).concat([1]));

    const rows = state.people.map(function (p) {
      const b = balances[p.id];
      const rounded = Math.round(b.balance);
      const bar = h('span', { class: 'bar ' + (rounded >= 0 ? 'pos' : 'neg') });
      const width = Math.round((Math.abs(b.balance) / maxAbs) * 100) + '%';
      if (reduceMotion()) bar.style.width = width;
      else { bar.style.width = '0%'; nextFrame(function () { bar.style.width = width; }); }
      return h('li', { class: 'bal' },
        avatar(p),
        h('div', { class: 'body' },
          h('div', { class: 'row' }, h('strong', null, p.name),
            h('strong', { class: rounded > 0 ? 'pos' : rounded < 0 ? 'neg' : '' }, (rounded > 0 ? '+' : '') + fmt(rounded))),
          h('div', { class: 'track' }, bar),
          h('span', { class: 'hint' }, 'pagó ' + fmt(b.paid) + ' · le toca ' + fmt(b.owed) +
            (rounded > 0 ? ' · le deben' : rounded < 0 ? ' · debe' : ' · a paz y salvo'))));
    });

    return [
      h('section', { class: 'card hero' },
        h('span', { class: 'hint' }, 'Gastado entre todos'),
        counter('cuentas', total),
        h('span', { class: 'hint' }, state.bills.length + ' factura(s) · ' + state.people.length + ' personas')),
      h('section', { class: 'card' }, h('h2', null, 'Balances'), h('ul', { class: 'plain' }, rows)),
      h('section', { class: 'card' },
        h('h2', null, 'Para quedar a paz y salvo'),
        transfers.length ? h('ul', { class: 'plain' }, transfers.map(function (t) {
          const from = byId(t.from);
          const to = byId(t.to);
          const row = h('li', { class: 'transfer' },
            avatar(from, 'sm'), h('span', { class: 'arrow' }, from.name + ' → ' + to.name), avatar(to, 'sm'),
            h('strong', null, fmt(t.amount)),
            h('button', { type: 'button', class: 'ghost small', onclick: async function () {
              await leave(row);
              state.transfers.push({ id: uid(), from: t.from, to: t.to, amount: t.amount, o: Date.now() });
              commit();
              toast('Pago registrado');
            } }, icon('check', 'tiny'), 'Ya pagó'));
          return row;
        })) : h('p', { class: 'empty-note' }, state.bills.length ? 'Nadie le debe a nadie' : 'Agrega facturas para ver quién le debe a quién.'),
        h('button', { type: 'button', class: 'primary wide', onclick: function () { shareText(summaryText(balances, transfers)); } }, icon('share'), 'Compartir resumen')),
      state.transfers.length ? h('section', { class: 'card' },
        h('h2', null, 'Pagos ya hechos'),
        h('ul', { class: 'plain' }, state.transfers.map(function (t) {
          return h('li', { class: 'transfer' },
            h('span', { class: 'arrow' }, byId(t.from).name + ' → ' + byId(t.to).name), h('strong', null, fmt(t.amount)),
            h('button', { type: 'button', class: 'link danger', onclick: function () {
              state.transfers = state.transfers.filter(function (x) { return x !== t; });
              commit();
            } }, 'Deshacer'));
        }))) : null,
      formulasCard(balances),
    ];
  }

  /* ---------- vista: grupo ---------- */

  function personInUse(id) {
    return state.bills.some(function (b) { return b.payer === id || b.participants.indexOf(id) >= 0; }) ||
      state.transfers.some(function (t) { return t.from === id || t.to === id; });
  }

  function personRow(p) {
    const file = h('input', { type: 'file', accept: 'image/*', class: 'hidden', onchange: async function () {
      if (!file.files[0]) return;
      try { p.ph = await savePhoto('p:' + p.id, await shrinkImage(file.files[0], 256)); commit(); } catch (e) { toast(e.message); }
    } });
    return h('li', { class: 'person' + (flash.has(p.id) ? ' ' + flash.get(p.id) : '') },
      h('button', { type: 'button', class: 'avatar-btn', title: 'Cambiar foto', 'aria-label': 'Cambiar foto de ' + p.name,
        onclick: function () { file.click(); } }, avatar(p)),
      file,
      h('input', { type: 'text', value: p.name, maxLength: 24, 'aria-label': 'Nombre', onchange: function (ev) {
        p.name = cleanText(ev.target.value, 24) || p.name; commit();
      } }),
      h('button', { type: 'button', class: 'ghost small', 'aria-label': 'Cambiar ícono de ' + p.name, onclick: function () {
        const names = Object.keys(PERSON_ICONS);
        p.icon = names[(names.indexOf(p.icon) + 1) % names.length];
        commit();
      } }, 'Ícono'),
      h('button', { type: 'button', class: 'icon', 'aria-label': 'Quitar a ' + p.name, onclick: async function () {
        if (state.people.length <= 1) { toast('Tiene que quedar al menos una persona'); return; }
        if (personInUse(p.id)) { toast(p.name + ' aparece en facturas o pagos; bórralos primero'); return; }
        if (!await ask('¿Quitar a ' + p.name + ' del grupo?')) return;
        state.people = state.people.filter(function (x) { return x !== p; });
        state.items.forEach(function (i) { if (i.by === p.id) i.by = null; if (i.mod === p.id) i.mod = null; });
        deletePhoto('p:' + p.id);
        if (me === p.id) me = state.people[0].id;
        commit();
      } }, icon('x')));
  }

  /** Comprime el estado para el enlace. @param {object} obj estado @returns {Promise<string>} base64url */
  async function pack(obj) {
    const stream = new Blob([JSON.stringify(obj)]).stream().pipeThrough(new CompressionStream('deflate-raw'));
    const bytes = new Uint8Array(await new Response(stream).arrayBuffer());
    let bin = '';
    bytes.forEach(function (b) { bin += String.fromCharCode(b); });
    return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  }

  /** Inverso de pack. @param {string} text base64url @returns {Promise<object>} objeto sin validar */
  async function unpack(text) {
    const bin = atob(text.replace(/-/g, '+').replace(/_/g, '/'));
    const bytes = Uint8Array.from(bin, function (ch) { return ch.charCodeAt(0); });
    const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream('deflate-raw'));
    return JSON.parse(await new Response(stream).text());
  }

  async function shareLink() {
    try {
      const url = location.origin + location.pathname + '#d=' + await pack(state);
      if (navigator.share) { await navigator.share({ title: 'Mercado del Parche', url: url }); return; }
      await navigator.clipboard.writeText(url);
      toast('Enlace copiado. Pégalo en el grupo.');
    } catch (e) {
      if (e && e.name !== 'AbortError') toast('No se pudo crear el enlace');
    }
  }

  async function importFromHash() {
    const invite = ROOM_RE.exec(location.hash);
    if (invite) {
      history.replaceState(null, '', location.pathname);
      if (DEFAULT_ROOM) return; // con sala fija todos están ya en la misma lista
      if (!FIREBASE_URL) { toast('La lista en vivo no está configurada'); return; }
      if (invite[1] === room) return;
      if ((room || localStorage.getItem(STORAGE_KEY)) &&
        !await ask('Te invitaron a la lista en vivo del grupo. Lo que hay en este teléfono se reemplaza por la lista compartida. ¿Unirte?')) return;
      room = invite[1];
      localStorage.setItem(ROOM_KEY, room);
      connectLive(true);
      return;
    }
    const m = /^#d=([A-Za-z0-9_-]{1,200000})$/.exec(location.hash);
    if (!m) return;
    history.replaceState(null, '', location.pathname);
    try {
      const incoming = sanitizeState(await unpack(m[1]));
      if (!await ask('Te compartieron una versión de la lista (' + incoming.items.length + ' productos, ' + incoming.bills.length +
        ' facturas). ¿Reemplazar lo que tienes en este teléfono?')) return;
      state = incoming;
      if (!byId(me)) me = state.people[0].id;
      save();
      toast('Lista actualizada');
    } catch (e) {
      toast('El enlace compartido no es válido');
    }
  }

  function shareCard(importFile) {
    const fileButtons = h('div', { class: 'row gap' },
      h('button', { type: 'button', class: 'ghost', onclick: function () {
        const a = h('a', { href: URL.createObjectURL(new Blob([JSON.stringify(state, null, 2)], { type: 'application/json' })), download: 'mercado-del-parche.json' });
        a.click();
        setTimeout(function () { URL.revokeObjectURL(a.href); }, 1000);
      } }, 'Exportar archivo'),
      h('button', { type: 'button', class: 'ghost', onclick: function () { importFile.click(); } }, 'Importar archivo'),
      importFile);
    if (!FIREBASE_URL) {
      return h('section', { class: 'card' },
        h('h2', null, 'Compartir con el grupo'),
        h('p', { class: 'hint' }, 'La lista vive en cada teléfono. Para que todos vean lo mismo, comparte el enlace después de hacer cambios; ' +
          'quien lo abra recibe tu versión. Las fotos no viajan en el enlace.'),
        h('button', { type: 'button', class: 'primary wide', onclick: shareLink }, icon('link'), 'Compartir enlace con mi versión'),
        fileButtons);
    }
    if (!room) {
      return h('section', { class: 'card' },
        h('h2', null, 'Lista en vivo'),
        h('p', { class: 'hint' }, 'Actívala para que todo el grupo vea los cambios al instante en sus teléfonos: lo que se marca, las facturas, las fotos y los pagos. ' +
          'Tu lista actual se sube y recibes un enlace para compartir.'),
        h('button', { type: 'button', class: 'primary wide', onclick: startRoom }, 'Activar lista en vivo'),
        fileButtons);
    }
    return h('section', { class: 'card' },
      h('h2', null, 'Lista en vivo', h('span', { class: 'badge inline ' + liveStatus }, STATUS_TEXT[liveStatus])),
      h('p', { class: 'hint' }, 'Los cambios se guardan y aparecen solos en todos los teléfonos. Sin señal puedes seguir marcando: se envían al volver la conexión. ' +
        'Cualquiera que tenga el enlace puede ver y cambiar la lista, así que compártelo solo en el grupo.'),
      h('button', { type: 'button', class: 'primary wide', onclick: shareLive }, icon('link'), 'Compartir enlace de la lista en vivo'),
      room !== DEFAULT_ROOM && h('div', { class: 'row gap' },
        h('button', { type: 'button', class: 'ghost danger', onclick: async function () {
          if (await ask('¿Salir de la lista en vivo? Este teléfono conserva una copia, pero deja de recibir y enviar cambios.')) leaveRoom();
        } }, 'Salir de la lista en vivo')),
      fileButtons);
  }

  function renderGrupo() {
    const importFile = h('input', { type: 'file', accept: 'application/json,.json', class: 'hidden', onchange: async function () {
      const f = importFile.files[0];
      if (!f) return;
      try {
        if (f.size > 2 * 1024 * 1024) throw new Error('muy grande');
        const incoming = sanitizeState(JSON.parse(await f.text()));
        if (!await ask('¿Reemplazar la lista de este teléfono con la del archivo?')) return;
        state = incoming;
        if (!byId(me)) me = state.people[0].id;
        commit();
        toast('Lista importada');
      } catch (e) { toast('Ese archivo no es una lista válida'); }
    } });
    const newName = h('input', { type: 'text', maxLength: 24, placeholder: 'Nombre de otra persona…', 'aria-label': 'Nombre de la persona nueva' });
    return [
      h('section', { class: 'card' },
        h('h2', null, 'El parche'),
        h('p', { class: 'hint' }, 'Toca el círculo para ponerle foto. Puedes cambiar el nombre y el ícono.'),
        h('ul', { class: 'plain' }, state.people.map(personRow)),
        h('form', { class: 'add', onsubmit: function (ev) {
          ev.preventDefault();
          const n = cleanText(newName.value, 24);
          if (!n) { newName.focus(); return; }
          if (state.people.length >= 30) { toast('Máximo 30 personas'); return; }
          const pid = uid();
          flash.set(pid, 'just-added');
          state.people.push({ id: pid, name: n, icon: 'smile', c: state.people.length % COLORS, o: Date.now(), ph: 0 });
          commit();
        } }, newName, h('button', { type: 'submit', class: 'plus', 'aria-label': 'Agregar persona' }, icon('plus')))),
      shareCard(importFile),
      h('section', { class: 'card' },
        h('h2', null, 'Empezar de cero'),
        h('button', { type: 'button', class: 'ghost danger', onclick: async function () {
          if (!await ask(room ? 'Esto borra marcas, facturas, pagos y fotos PARA TODO EL GRUPO y deja la lista original. ¿Seguro?'
            : 'Esto borra marcas, facturas, pagos y fotos de este teléfono y deja la lista original. ¿Seguro?')) return;
          for (const key of Array.from(photoUrls.keys())) await deletePhoto(key);
          state = seedState();
          me = state.people[0].id;
          commit();
        } }, 'Reiniciar la lista')),
    ];
  }

  /* ---------- render y arranque ---------- */

  const VIEWS = { lista: renderLista, menu: renderMenu, facturas: renderFacturas, cuentas: renderCuentas, grupo: renderGrupo };

  function render() {
    pendingRender = false;
    const view = $('view');
    const kids = [].concat(VIEWS[tab]()).flat().filter(Boolean);
    view.replaceChildren.apply(view, kids);
    document.querySelectorAll('.tabs button').forEach(function (b) { b.classList.toggle('active', b.dataset.tab === tab); });
    const left = state.items.filter(function (i) { return !i.done; }).length;
    $('subtitle').textContent = left ? 'Faltan ' + left + ' cosas por comprar' : 'Todo comprado. ¡A prender el asador!';
    document.querySelector('.tabs').style.setProperty('--i', String(TAB_ORDER.indexOf(tab)));
    $('meBtn').replaceChildren(avatar(byId(me)));
    flash.clear();
  }

  /** Aplica el tema guardado, o el del sistema si no se ha elegido. @param {boolean} toggle true para cambiar al otro tema */
  function applyTheme(toggle) {
    const systemDark = window.matchMedia('(prefers-color-scheme: dark)').matches;
    let theme = localStorage.getItem(THEME_KEY);
    if (theme !== 'dark' && theme !== 'light') theme = systemDark ? 'dark' : 'light';
    if (toggle) {
      theme = theme === 'dark' ? 'light' : 'dark';
      localStorage.setItem(THEME_KEY, theme);
    }
    document.documentElement.dataset.theme = theme;
    $('themeBtn').replaceChildren(icon(theme === 'dark' ? 'sun' : 'moon'));
    $('themeBtn').title = theme === 'dark' ? 'Cambiar a modo claro' : 'Cambiar a modo oscuro';
  }

  async function init() {
    document.querySelectorAll('[data-uicon]').forEach(function (el) { el.replaceChildren(icon(el.dataset.uicon)); });
    document.querySelectorAll('[data-icon]').forEach(function (el) { el.replaceChildren(svgFrom(DOCK_ICONS[el.dataset.icon], 24)); });
    applyTheme(false);
    $('themeBtn').addEventListener('click', function () { applyTheme(true); });
    load();
    document.querySelectorAll('.tabs button').forEach(function (b) {
      b.addEventListener('click', function () {
        if (b.dataset.tab === tab) return;
        const forward = TAB_ORDER.indexOf(b.dataset.tab) > TAB_ORDER.indexOf(tab);
        tab = b.dataset.tab;
        menuDay = null; // al volver al menú se muestra el día que toca
        addingIn = null;
        render();
        $('scroller').scrollTo(0, 0);
        const view = $('view'); // reinicia la animación de entrada
        view.classList.remove('slide-left', 'slide-right');
        void view.offsetWidth;
        view.classList.add(forward ? 'slide-left' : 'slide-right');
      });
    });
    // El alto real del encabezado define dónde empieza el contenido (cambia si el subtítulo ocupa dos líneas).
    const topBar = document.querySelector('.top');
    const setTopHeight = function () { document.documentElement.style.setProperty('--top-h', topBar.offsetHeight + 'px'); };
    setTopHeight();
    if (window.ResizeObserver) new ResizeObserver(setTopHeight).observe(topBar);
    setInterval(function () { if (tab === 'menu') renderSoon(); }, 60000); // el reloj y el "ahora" del menú
    $('mealForm').addEventListener('submit', submitMeal);
    $('mealCancel').addEventListener('click', function () { $('mealDialog').close(); });
    $('mealOut').addEventListener('change', function () { $('mealIngBox').hidden = $('mealOut').value !== ''; });
    const stepPax = function (delta) {
      $('mealPax').textContent = String(Math.min(50, Math.max(1, (Number($('mealPax').textContent) || 1) + delta)));
    };
    $('paxMinus').addEventListener('click', function () { stepPax(-1); });
    $('paxPlus').addEventListener('click', function () { stepPax(1); });
    $('mealDelete').addEventListener('click', async function () {
      const meal = editingMeal;
      if (!meal || !await ask('¿Borrar "' + meal.title + '" del menú?')) return;
      state.meals = state.meals.filter(function (m) { return m !== meal; });
      $('mealDialog').close();
      commit();
      toast('Comida borrada');
    });
    $('billForm').addEventListener('submit', submitBill);
    $('billCat').addEventListener('change', function () {
      const other = $('billCat').value === OTHER;
      $('billError').textContent = '';
      $('billDesc').hidden = !other;
      if (other) $('billDesc').focus();
    });
    $('billPhoto').addEventListener('change', refreshPhotoPicker);
    $('billPhotoClear').addEventListener('click', function () { $('billPhoto').value = ''; refreshPhotoPicker(); });
    $('billCancel').addEventListener('click', function () { $('billDialog').close(); });
    $('itemForm').addEventListener('submit', submitItem);
    $('itemCancel').addEventListener('click', function () { $('itemDialog').close(); });
    $('itemDelete').addEventListener('click', async function () {
      const item = editingItem;
      if (!item || !await ask('¿Quitar "' + item.name + '" de la lista?')) return;
      $('itemDialog').close();
      const box = document.getElementById('chk-' + item.id);
      if (box) await leave(box.closest('li'));
      state.items = state.items.filter(function (i) { return i !== item; });
      commit();
    });
    $('meBtn').addEventListener('click', openWhoDialog);
    $('whoClose').addEventListener('click', function () { $('whoDialog').close(); });
    $('confirmYes').addEventListener('click', function () { $('confirmDialog').close('yes'); });
    $('confirmNo').addEventListener('click', function () { $('confirmDialog').close('no'); });
    $('photoClose').addEventListener('click', function () { $('photoDialog').close(); });
    $('billAmount').addEventListener('input', function (ev) {
      const digits = ev.target.value.replace(/\D/g, '').slice(0, 10);
      ev.target.value = digits ? Number(digits).toLocaleString('en-US') : '';
    });
    $('view').addEventListener('focusout', function () {
      if (!pendingRender) return;
      setTimeout(function () { if (pendingRender) renderSoon(); }, 200);
    });
    const savedRoom = localStorage.getItem(ROOM_KEY);
    if (FIREBASE_URL && savedRoom && /^[a-z0-9]{16,40}$/.test(savedRoom)) room = savedRoom;
    render(); // la lista se ve detrás si hay que preguntar algo
    if (FIREBASE_URL && DEFAULT_ROOM) {
      const returning = savedRoom === DEFAULT_ROOM;
      room = DEFAULT_ROOM;
      localStorage.setItem(ROOM_KEY, room);
      if (!returning) keepTicks = state.items.filter(function (i) { return i.done; }).map(function (i) { return { id: i.id, by: i.by }; });
      connectLive(!returning);
    }
    await importFromHash();
    if (room && !live) connectLive(false);
    window.addEventListener('hashchange', function () { importFromHash().then(render); });
    render();
    await loadPhotos();
    render();
    fetchMissingPhotos();
  }

  init();
})();
