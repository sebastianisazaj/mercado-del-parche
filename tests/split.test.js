// Pruebas de las fórmulas. Correr con: node --test tests/
// Todos los datos son ficticios.
const test = require('node:test');
const assert = require('node:assert');
const { billShare, computeBalances, settle } = require('../split.js');

const ids = ['a', 'b', 'c', 'd', 'e'];

test('parte = monto / participantes', () => {
  assert.strictEqual(billShare({ amount: 100000, participants: ids }), 20000);
  assert.strictEqual(billShare({ amount: 100000, participants: [] }), 0);
});

test('balances suman cero y reflejan quien pago', () => {
  const bills = [
    { amount: 250000, payer: 'a', participants: ids },
    { amount: 90000, payer: 'b', participants: ['a', 'b', 'c'] },
  ];
  const bal = computeBalances(ids, bills, []);
  assert.strictEqual(bal.a.paid, 250000);
  assert.strictEqual(bal.a.owed, 50000 + 30000);
  assert.strictEqual(bal.a.balance, 170000);
  assert.strictEqual(bal.d.balance, -50000);
  const sum = ids.reduce((s, id) => s + bal[id].balance, 0);
  assert.ok(Math.abs(sum) < 1e-6);
});

test('la liquidacion deja a todos en cero con maximo n-1 transferencias', () => {
  const bills = [
    { amount: 250000, payer: 'a', participants: ids },
    { amount: 90000, payer: 'b', participants: ['a', 'b', 'c'] },
    { amount: 77777, payer: 'e', participants: ['c', 'd', 'e'] },
  ];
  const bal = computeBalances(ids, bills, []);
  const transfers = settle(bal);
  assert.ok(transfers.length <= ids.length - 1);
  const after = computeBalances(ids, bills, transfers);
  for (const id of ids) assert.ok(Math.abs(after[id].balance) <= 1, id + ' no quedo en cero');
  for (const t of transfers) assert.ok(Number.isInteger(t.amount) && t.amount > 0);
});

test('redondeo: 100 entre 3 no pierde ni inventa pesos', () => {
  const three = ['a', 'b', 'c'];
  const bal = computeBalances(three, [{ amount: 100, payer: 'a', participants: three }], []);
  const transfers = settle(bal);
  const total = transfers.reduce((s, t) => s + t.amount, 0);
  assert.strictEqual(total, 66);
  assert.ok(transfers.every((t) => t.to === 'a'));
});

test('un pago ya hecho reduce la deuda', () => {
  const two = ['a', 'b'];
  const bills = [{ amount: 100000, payer: 'a', participants: two }];
  const bal = computeBalances(two, bills, [{ from: 'b', to: 'a', amount: 50000 }]);
  assert.strictEqual(bal.a.balance, 0);
  assert.strictEqual(bal.b.balance, 0);
  assert.deepStrictEqual(settle(bal), []);
});

test('sin facturas no hay transferencias', () => {
  assert.deepStrictEqual(settle(computeBalances(ids, [], [])), []);
});
