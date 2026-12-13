/*
 * sync.js — Lista en vivo entre teléfonos usando la API REST de Firebase Realtime Database.
 * Sin SDK: lee con EventSource (eventos del servidor) y escribe con fetch (PATCH por entidad).
 *
 * Los datos de una sala viven en  <baseUrl>/parches/<sala>/data  como un árbol:
 *   { people: {id: {...}}, items: {id: {...}}, bills: {id: {...}}, transfers: {id: {...}}, meals: {id: {...}}, cfg: {...} }
 * y las fotos en  <baseUrl>/parches/<sala>/photos/<clave>  (JPEG en base64).
 * Cada cambio se envía solo para la entidad que cambió, así dos personas pueden
 * marcar cosas distintas al mismo tiempo sin pisarse.
 *
 * Las funciones puras (setAt, applyEvent, flatten, diff) se prueban en tests/sync.test.js.
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.Sync = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  const COLLECTIONS = ['people', 'items', 'bills', 'transfers', 'meals', 'cfg'];
  const UNSAFE = { __proto__: 1, constructor: 1, prototype: 1 };

  /**
   * Pone (o borra, si value es null) un valor en una ruta del árbol.
   * @param {object} tree árbol actual (se modifica)
   * @param {string[]} parts ruta, por ejemplo ['items', 'abc']
   * @param {*} value valor nuevo; null o undefined borra
   * @returns {object} el árbol resultante
   */
  function setAt(tree, parts, value) {
    if (parts.some(function (p) { return Object.prototype.hasOwnProperty.call(UNSAFE, p) || p === '__proto__'; })) return tree;
    if (!parts.length) return value && typeof value === 'object' ? value : {};
    let node = tree;
    for (let i = 0; i < parts.length - 1; i++) {
      if (!node[parts[i]] || typeof node[parts[i]] !== 'object') {
        if (value == null) return tree;
        node[parts[i]] = {};
      }
      node = node[parts[i]];
    }
    const last = parts[parts.length - 1];
    if (value == null) delete node[last]; else node[last] = value;
    return tree;
  }

  /**
   * Aplica un evento del servidor al árbol.
   * @param {object} tree árbol actual
   * @param {string} type 'put' (reemplaza en la ruta) o 'patch' (actualiza hijos de la ruta)
   * @param {string} path ruta del evento, por ejemplo '/' o '/items/abc'
   * @param {*} data datos del evento
   * @returns {object} árbol resultante
   */
  function applyEvent(tree, type, path, data) {
    const parts = String(path || '/').split('/').filter(Boolean);
    if (type === 'put') return setAt(tree, parts, data);
    if (type === 'patch' && data && typeof data === 'object') {
      Object.keys(data).forEach(function (key) {
        tree = setAt(tree, parts.concat(key.split('/').filter(Boolean)), data[key]);
      });
    }
    return tree;
  }

  /**
   * Aplana el árbol a { 'coleccion/id': json } para poder comparar entidad por entidad.
   * @param {object} tree árbol
   * @returns {Object<string,string>} mapa plano
   */
  function flatten(tree) {
    const out = {};
    COLLECTIONS.forEach(function (col) {
      const group = (tree && tree[col]) || {};
      Object.keys(group).forEach(function (id) { out[col + '/' + id] = JSON.stringify(group[id]); });
    });
    return out;
  }

  /**
   * Diferencia entre dos mapas planos, lista para enviar como PATCH.
   * @param {Object<string,string>} prev mapa anterior
   * @param {Object<string,string>} next mapa nuevo
   * @returns {Object<string,object|null>} entidades cambiadas o nuevas, y null para las borradas
   */
  function diff(prev, next) {
    const patch = {};
    Object.keys(next).forEach(function (k) { if (prev[k] !== next[k]) patch[k] = JSON.parse(next[k]); });
    Object.keys(prev).forEach(function (k) { if (!(k in next)) patch[k] = null; });
    return patch;
  }

  /**
   * Abre la conexión en vivo con una sala (solo navegador).
   * @param {{baseUrl:string, room:string, pending:object, onData:function(object,boolean), onStatus:function(string), onPending:function(object)}} opts
   *        onData(árbol con los cambios locales pendientes encima, esPrimerEvento);
   *        onStatus('live' | 'offline' | 'denied'); onPending(cambios aún sin enviar, para guardarlos)
   * @returns {{push:function(object), photoPut:function(string,string):Promise, photoGet:function(string):Promise<string|null>, photoDel:function(string):Promise, close:function()}}
   */
  function connect(opts) {
    const base = opts.baseUrl.replace(/\/+$/, '') + '/parches/' + encodeURIComponent(opts.room);
    let tree = {};
    let pending = opts.pending || {};
    let sending = false;
    let closed = false;
    let first = true;
    let retry = null;

    function overlay() {
      let copy = JSON.parse(JSON.stringify(tree));
      Object.keys(pending).forEach(function (k) { copy = setAt(copy, k.split('/'), pending[k]); });
      return copy;
    }

    async function flush() {
      if (sending || closed || !Object.keys(pending).length) return;
      sending = true;
      const body = pending;
      pending = {};
      let ok = false;
      try {
        const res = await fetch(base + '/data.json', { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
        ok = res.ok;
        if (res.status === 401 || res.status === 403) opts.onStatus('denied');
      } catch (e) { ok = false; }
      sending = false;
      if (ok) {
        opts.onStatus('live');
      } else {
        pending = Object.assign(body, pending); // lo más nuevo gana
        opts.onStatus('offline');
        clearTimeout(retry);
        retry = setTimeout(flush, 5000);
      }
      opts.onPending(pending);
      if (ok) flush();
    }

    const source = new EventSource(base + '/data.json');
    function handler(type) {
      return function (ev) {
        let msg;
        try { msg = JSON.parse(ev.data); } catch (e) { return; }
        if (!msg) return;
        tree = applyEvent(tree, type, msg.path, msg.data);
        const wasFirst = first;
        first = false;
        opts.onData(overlay(), wasFirst);
      };
    }
    source.addEventListener('put', handler('put'));
    source.addEventListener('patch', handler('patch'));
    source.addEventListener('cancel', function () { opts.onStatus('denied'); });
    source.addEventListener('auth_revoked', function () { opts.onStatus('denied'); });
    source.onopen = function () { opts.onStatus('live'); flush(); };
    source.onerror = function () { if (!closed) opts.onStatus('offline'); };
    const onOnline = function () { flush(); };
    window.addEventListener('online', onOnline);

    function photoUrl(key) { return base + '/photos/' + encodeURIComponent(key) + '.json'; }

    return {
      push: function (patch) { Object.assign(pending, patch); opts.onPending(pending); flush(); },
      photoPut: async function (key, b64) {
        const res = await fetch(photoUrl(key), { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(b64) });
        if (!res.ok) throw new Error('No se pudo subir la foto');
      },
      photoGet: async function (key) {
        const res = await fetch(photoUrl(key));
        if (!res.ok) return null;
        const value = await res.json();
        return typeof value === 'string' ? value : null;
      },
      photoDel: async function (key) { try { await fetch(photoUrl(key), { method: 'DELETE' }); } catch (e) { /* sin conexión */ } },
      close: function () { closed = true; clearTimeout(retry); source.close(); window.removeEventListener('online', onOnline); },
    };
  }

  return { setAt: setAt, applyEvent: applyEvent, flatten: flatten, diff: diff, connect: connect };
});
