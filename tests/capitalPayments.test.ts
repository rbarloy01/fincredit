import test from 'node:test';
import assert from 'node:assert/strict';
import { dispositionBalance, dispositionStatus, facilityUsage, type FacilityDisposition } from '../src/lib/facilityLife';
import { defaultStats, effectivePaymentHistory, facilityAmortizations, principalForMonth, removeAmortization, upsertAmortization } from '../src/lib/capitalPayments';
import { splitFacility } from '../src/lib/coBorrowers';

// POLIGONO CAPITAL · 2026HEXACAPCS/0004: simple $10.00M en dos disposiciones de $5.00M.
const tx = { id: 'T', creditType: 'Simple', originalAmount: 10_000_000 };
const poligono = (): FacilityDisposition[] => [
  { id: 'd1', date: '2026-03-13', maturityDate: '2027-03-12', amount: '5000000', currency: 'MXN', notes: 'Disp. 1', status: 'vigente' },
  { id: 'd2', date: '2026-06-04', maturityDate: '2027-03-12', amount: '5000000', currency: 'MXN', notes: 'Disp. 2', status: 'vigente' },
];

test('Polígono: amortización de oct-26 pagada con 6 días de atraso deja el saldo en 8.33M', () => {
  const list = upsertAmortization(poligono(), { dueDate: '2026-10-31', amount: 1_666_666.66, paidAt: '2026-11-06', source: 'reporte' });
  assert.deepEqual(list.map(d => d.payments?.map(p => p.amount)), [['833333.33'], ['833333.33']]);
  assert.equal(list[0].payments![0].groupId, list[1].payments![0].groupId);
  assert.equal(Math.round(facilityUsage(tx, list).outstanding * 100) / 100, 8_333_333.34);
  assert.deepEqual(list.map(d => dispositionStatus(d)), ['vigente', 'vigente']);

  const amortizations = facilityAmortizations(list, '2026-11-12');
  assert.equal(amortizations.length, 1);
  assert.equal(amortizations[0].status, 'con_atraso');
  assert.equal(amortizations[0].daysLate, 6);
  assert.equal(amortizations[0].amount, 1_666_666.66);

  const oct = principalForMonth(amortizations, '2026-10')!;
  assert.equal(oct.principalStatus, 'late');
  assert.equal(oct.daysLate, 6);
  assert.equal(principalForMonth(amortizations, '2026-09'), null);
  assert.deepEqual(defaultStats(amortizations, '2026-10-31'), { count: 1, maxDays: 6, maxAmount: 1_666_666.66, amortizations: 1 });
});

test('el capital de la transacción reemplaza la captura manual del mes y conserva intereses', () => {
  const list = upsertAmortization(poligono(), { dueDate: '2026-10-31', amount: 1_666_666.66, paidAt: '2026-11-06' });
  const history = effectivePaymentHistory([
    { month: '2026-09', principalStatus: 'none', interestStatus: 'paid', transactionId: 'T' },
    { month: '2026-10', principalStatus: 'unpaid', interestStatus: 'paid', principalAmount: '1,666,666.66 (texto)', transactionId: 'T' },
  ], { T: list });
  assert.deepEqual(history.map(r => [r.month, r.principalStatus, r.principalAmount, r.interestStatus]), [
    ['2026-09', 'none', undefined, 'paid'],
    ['2026-10', 'late', '1666666.66', 'paid'],
  ]);
});

test('pago a tiempo, vencida sin pago, edición y borrado', () => {
  let list = upsertAmortization(poligono(), { dueDate: '2026-10-31', amount: 1_666_666.66, paidAt: '2026-10-31' });
  const key = facilityAmortizations(list)[0].key;
  assert.equal(facilityAmortizations(list, '2026-11-12')[0].status, 'a_tiempo');
  list = upsertAmortization(list, { dueDate: '2026-11-30', amount: 1_666_666.67 });
  const dec = facilityAmortizations(list, '2026-12-05');
  assert.deepEqual(dec.map(a => [a.status, a.daysLate]), [['a_tiempo', 0], ['vencida', 5]]);
  assert.equal(principalForMonth(facilityAmortizations(list, '2026-11-20'), '2026-11')!.principalStatus, 'none');
  // Una amortización sin pago no baja el saldo.
  assert.equal(Math.round(facilityUsage(tx, list).outstanding * 100) / 100, 8_333_333.34);
  // Editar conserva la misma amortización (no la duplica).
  list = upsertAmortization(list, { dueDate: '2026-10-31', amount: 1_666_666.66, paidAt: '2026-11-06' }, key);
  assert.equal(facilityAmortizations(list).length, 2);
  assert.equal(facilityAmortizations(list, '2026-11-12').find(a => a.key === key)!.daysLate, 6);
  list = removeAmortization(list, key);
  assert.equal(facilityAmortizations(list).length, 1);
});

test('asignación a una disposición, tope de saldo y disposición liquidada', () => {
  let list = upsertAmortization(poligono(), { dueDate: '2026-10-31', amount: 5_000_000, paidAt: '2026-10-31', dispositionId: 'd1' });
  assert.equal(dispositionBalance(list[0]), 0);
  assert.equal(dispositionStatus(list[0]), 'pagada');
  assert.equal(facilityUsage(tx, list).outstanding, 5_000_000);
  assert.throws(() => upsertAmortization(list, { dueDate: '2026-11-30', amount: 5_000_001 }), /excede el saldo/);
  // La siguiente amortización prorrateada ya solo cae en la disposición con saldo.
  list = upsertAmortization(list, { dueDate: '2026-11-30', amount: 1_000_000, paidAt: '2026-11-30' });
  assert.deepEqual(list.map(d => d.payments?.length), [1, 1]);
  assert.equal(dispositionBalance(list[1]), 4_000_000);
  // Una disposición que aún no existía a la fecha exigible no participa.
  assert.throws(() => upsertAmortization(poligono(), { dueDate: '2026-02-28', amount: 1 }), /No hay disposiciones vigentes/);
});

test('co-acreditados: el saldo por participante descuenta capital pagado', () => {
  const list = upsertAmortization(poligono(), { dueDate: '2026-10-31', amount: 1_666_666.66, paidAt: '2026-11-06' });
  const split = splitFacility(tx, list, 'owner');
  assert.equal(Math.round(split.outstanding * 100) / 100, 8_333_333.34);
});
