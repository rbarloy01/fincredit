import assert from 'node:assert/strict';
import test from 'node:test';
import { debtService12m, fixedVsVariable, maturityWallByLender, rateScenarios } from '../src/lib/liabilityScenarios';

const L = (o: any) => ({ id: o.lenderName, clientId: 'c', liabilityType: 'prestamo_simple', currency: 'MXN', originalAmount: null, interestRate: null, rateDescription: null, maturityDate: null, amortization: null, ...o });
const asOf = new Date('2026-10-01T00:00:00Z');
const liabs = [
  L({ lenderName: 'Covalto', currentBalance: 120, interestRate: 0.1425, rateDescription: 'tasa TIIE +7%', maturityDate: '2027-10-01', amortization: 'mensual' }),
  L({ lenderName: 'Olinx', currentBalance: 60, interestRate: 0.18, maturityDate: '2027-04-01' }),
];

test('escenarios de TIIE: solo la deuda variable se mueve con el choque', () => {
  const s = rateScenarios(liabs, { waRate: 0.30, annualInterestIncome: 100 });
  const base = s.find(r => r.shockBp === 0)!, up = s.find(r => r.shockBp === 100)!;
  assert.ok(Math.abs(base.annualInterest - (120 * 0.1425 + 60 * 0.18)) < 1e-9);
  assert.ok(Math.abs(up.deltaVsBase - 120 * 0.01) < 1e-9);
  assert.ok(Math.abs(up.annualMargin! - (100 - up.annualInterest)) < 1e-9);
});

test('servicio de deuda 12m = capital del calendario + intereses sobre saldo', () => {
  const { rows } = debtService12m(liabs, asOf);
  assert.equal(rows.length, 12);
  const cap = rows.reduce((s, r) => s + r.principal, 0);
  assert.ok(cap > 60 && cap < 180);   // Olinx (bullet abr-27) + ~11/12 de Covalto
  assert.ok(rows[1].interest > 0 && rows[0].interest === 0);
});

test('muro de vencimientos por fondeador y mezcla fija/variable', () => {
  const w = maturityWallByLender(liabs, asOf);
  assert.equal(w.quarters.length, 8);
  assert.ok(Math.abs(w.lenders.find(r => r.lender === 'Olinx')!.total - 60) < 1e-9);
  const mix = fixedVsVariable(liabs, asOf);
  assert.deepEqual(mix.map(r => [r.label, r.balance]), [['Fija', 60], ['Variable (TIIE)', 120]]);
});
