// Pruebas de la lógica de sincronización. Correr con: node --test tests/sync.test.js
// Todos los datos son ficticios.
const test = require('node:test');
const assert = require('node:assert');
const { setAt, applyEvent, flatten, diff } = require('../sync.js');

test('put en la raiz reemplaza todo; null deja el arbol vacio', () => {
  assert.deepStrictEqual(applyEvent({ items: { a: { n: 1 } } }, 'put', '/', { items: { b: { n: 2 } } }), { items: { b: { n: 2 } } });
  assert.deepStrictEqual(applyEvent({ items: { a: { n: 1 } } }, 'put', '/', null), {});
});

test('put en una entidad la crea, la cambia o la borra', () => {
  let tree = {};
  tree = applyEvent(tree, 'put', '/items/a', { name: 'Chorizo', done: false });
  assert.strictEqual(tree.items.a.name, 'Chorizo');
  tree = applyEvent(tree, 'put', '/items/a/done', true);
  assert.strictEqual(tree.items.a.done, true);
  tree = applyEvent(tree, 'put', '/items/a', null);
  assert.deepStrictEqual(tree.items, {});
});

test('patch con rutas multiples cambia varias entidades a la vez', () => {
  let tree = { items: { a: { done: false }, b: { done: false } } };
  tree = applyEvent(tree, 'patch', '/', { 'items/a': { done: true }, 'items/b': null, 'bills/x': { amount: 5 } });
  assert.deepStrictEqual(tree, { items: { a: { done: true } }, bills: { x: { amount: 5 } } });
});

test('borrar algo que no existe no crea ramas', () => {
  assert.deepStrictEqual(setAt({}, ['items', 'zzz'], null), {});
});

test('rutas peligrosas se ignoran', () => {
  const tree = applyEvent({}, 'patch', '/', { '__proto__/polluted': true, 'constructor/prototype/x': 1 });
  assert.deepStrictEqual(tree, {});
  assert.strictEqual({}.polluted, undefined);
});

test('diff solo envia lo que cambio y marca lo borrado con null', () => {
  const before = flatten({ items: { a: { done: false }, b: { done: false } }, people: { p: { name: 'Uno' } } });
  const after = flatten({ items: { a: { done: true }, c: { done: false } }, people: { p: { name: 'Uno' } } });
  assert.deepStrictEqual(diff(before, after), { 'items/a': { done: true }, 'items/c': { done: false }, 'items/b': null });
  assert.deepStrictEqual(diff(after, after), {});
});

test('dos telefonos que cambian cosas distintas no se pisan', () => {
  const base = { items: { a: { done: false }, b: { done: false } } };
  const start = flatten(base);
  const phoneOne = diff(start, flatten({ items: { a: { done: true }, b: { done: false } } }));
  const phoneTwo = diff(start, flatten({ items: { a: { done: false }, b: { done: true } } }));
  let server = JSON.parse(JSON.stringify(base));
  server = applyEvent(server, 'patch', '/', phoneOne);
  server = applyEvent(server, 'patch', '/', phoneTwo);
  assert.deepStrictEqual(server, { items: { a: { done: true }, b: { done: true } } });
});
