/*
 * split.js — Las fórmulas de las cuentas (públicas y probadas en tests/split.test.js).
 * Sin dependencias. Funciona en el navegador (window.Split) y en Node (require).
 *
 *   parte(factura)  = monto ÷ nº de participantes
 *   pagó(p)         = Σ montos de las facturas que pagó p
 *   leToca(p)       = Σ partes de las facturas donde p participa
 *   balance(p)      = pagó(p) − leToca(p) + envió(p) − recibió(p)
 *   liquidación     = el que más debe le paga al que más le deben, hasta quedar en cero
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.Split = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  /**
   * Parte de cada participante en una factura.
   * @param {{amount:number, participants:string[]}} bill factura
   * @returns {number} monto ÷ nº de participantes (0 si no hay participantes)
   */
  function billShare(bill) {
    const n = bill.participants.length;
    return n > 0 ? bill.amount / n : 0;
  }

  /**
   * Balance de cada persona.
   * @param {string[]} peopleIds ids de las personas
   * @param {{amount:number, payer:string, participants:string[]}[]} bills facturas
   * @param {{from:string, to:string, amount:number}[]} transfers pagos ya hechos entre personas
   * @returns {Object<string,{paid:number,owed:number,sent:number,received:number,balance:number}>}
   *          balance > 0: le deben; balance < 0: debe
   */
  function computeBalances(peopleIds, bills, transfers) {
    const result = {};
    for (const id of peopleIds) result[id] = { paid: 0, owed: 0, sent: 0, received: 0, balance: 0 };
    for (const bill of bills) {
      const share = billShare(bill);
      if (result[bill.payer]) result[bill.payer].paid += bill.amount;
      for (const p of bill.participants) if (result[p]) result[p].owed += share;
    }
    for (const t of transfers || []) {
      if (result[t.from]) result[t.from].sent += t.amount;
      if (result[t.to]) result[t.to].received += t.amount;
    }
    for (const id of peopleIds) {
      const r = result[id];
      r.balance = r.paid - r.owed + r.sent - r.received;
    }
    return result;
  }

  /**
   * Transferencias sugeridas para quedar a paz y salvo.
   * Redondea cada balance al peso; el peso que sobre o falte por redondeo se le
   * ajusta a quien tenga el balance más grande. Luego, en cada paso, el mayor
   * deudor le paga al mayor acreedor min(deuda, saldo a favor).
   * @param {Object<string,{balance:number}>} balances salida de computeBalances
   * @returns {{from:string, to:string, amount:number}[]} máximo n−1 transferencias
   */
  function settle(balances) {
    const entries = Object.keys(balances).map(function (id) {
      return { id: id, amount: Math.round(balances[id].balance) };
    });
    const drift = entries.reduce(function (sum, e) { return sum + e.amount; }, 0);
    if (drift !== 0 && entries.length) {
      const biggest = entries.reduce(function (a, b) { return Math.abs(b.amount) > Math.abs(a.amount) ? b : a; });
      biggest.amount -= drift;
    }
    const debtors = entries.filter(function (e) { return e.amount < 0; });
    const creditors = entries.filter(function (e) { return e.amount > 0; });
    const out = [];
    while (debtors.length && creditors.length) {
      debtors.sort(function (a, b) { return a.amount - b.amount; });
      creditors.sort(function (a, b) { return b.amount - a.amount; });
      const d = debtors[0];
      const c = creditors[0];
      const pay = Math.min(-d.amount, c.amount);
      out.push({ from: d.id, to: c.id, amount: pay });
      d.amount += pay;
      c.amount -= pay;
      if (d.amount === 0) debtors.shift();
      if (c.amount === 0) creditors.shift();
    }
    return out;
  }

  return { billShare: billShare, computeBalances: computeBalances, settle: settle };
});
