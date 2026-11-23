import assert from 'node:assert/strict';
import test from 'node:test';
import { computeAforo, defaultAforoTerms, parseRequiredRatio, mergeAforoMonthlyHistory, aforoForMonitoring, type AforoCut } from '../src/lib/aforo';

const tape = (loan_id: string, outstanding_balance: number, days_overdue: number) =>
  ({ loan_id, client: `Cliente ${loan_id}`, outstanding_balance, days_overdue, file_date: '2026-08-31', loan_status: 'Vigente' }) as any;
const tapeRows = [tape('A1', 100, 0), tape('A2', 200, 45), tape('A3', 300, 120), tape('A4', 400, 0), { ...tape('A5', 999, 0), file_date: '2026-07-31' }];
const baseCut: AforoCut = { id: 'c', transactionId: 't1', cutoff: '2026-08-31', debtBalance: 500, createdAt: '' };

test('cerrar la línea pausa el aforo sin alterar su cálculo ni el corte histórico', () => {
  const result = computeAforo(baseCut, { ...defaultAforoTerms(), requiredRatio: 2 }, tapeRows);
  const paused = aforoForMonitoring(result, true);
  assert.equal(paused.status, 'pausado');
  assert.equal(result.status, 'incumple');
  assert.equal(paused.ratio, result.ratio);
  assert.equal(paused.excess, result.excess);
  assert.deepEqual(paused.rows, result.rows);
  assert.equal(aforoForMonitoring(result, false), result);
});

test('aforo requerido se lee como 1.3x, 130% o 1.3', () => {
  assert.equal(parseRequiredRatio('1.3x'), 1.3);
  assert.equal(parseRequiredRatio('130%'), 1.3);
  assert.equal(parseRequiredRatio('1.3'), 1.3);
  assert.equal(parseRequiredRatio(''), null);
});

test('sin cartera cedida: el colateral es el loan tape del corte; mora > 90 no es elegible', () => {
  const r = computeAforo(baseCut, { ...defaultAforoTerms(), requiredRatio: 1.3 }, tapeRows);
  assert.equal(r.mode, 'loan_tape');
  assert.equal(r.totals.loans, 4);                 // A5 es de otro corte
  assert.equal(r.totals.eligible, 700);            // A1 + A2 (45 días ≤ 90) + A4
  assert.equal(r.totals.ineligibleDpd, 300);
  assert.equal(r.ratio, 1.4);
  assert.equal(r.status, 'cumple');
  assert.equal(r.excess, 700 - 650);
});

test('con cartera cedida: se cruza contra el loan tape, que manda en saldo y mora', () => {
  const cut: AforoCut = { ...baseCut, ceded: { fileName: 'cedida.xlsx', rows: [
    { loan_id: 'A1', client: 'Cliente A1', outstanding_balance: 100, days_overdue: 0 },
    { loan_id: 'A3', client: 'Cliente A3', outstanding_balance: 300, days_overdue: 0 },   // reportada al corriente, el tape dice 120 días
    { loan_id: 'A4', client: 'Cliente A4', outstanding_balance: 450, days_overdue: 0 },   // saldo cedido ≠ loan tape
    { loan_id: 'Z9', client: 'Fantasma', outstanding_balance: 1000, days_overdue: 0 },     // no existe en el loan tape
  ] as any } };
  const r = computeAforo(cut, { ...defaultAforoTerms(), requiredRatio: 1.3 }, tapeRows);
  assert.equal(r.mode, 'cedida');
  assert.equal(r.matched, 3);
  assert.equal(r.totals.eligible, 500);            // A1 100 + A4 400 (saldo del tape)
  assert.equal(r.totals.ineligibleDpd, 300);
  assert.equal(r.totals.notInTape, 1000);
  assert.equal(r.totals.balanceDiffs, 1);
  assert.equal(r.ratio, 1);
  assert.equal(r.status, 'incumple');
  assert.equal(r.excess, 500 - 650);
});

test('selección de créditos sin cartera cedida calcula únicamente el colateral elegido', () => {
  const r = computeAforo({ ...baseCut, selectedLoanIndexes: [0, 3] }, { ...defaultAforoTerms(), requiredRatio: 1.3 }, tapeRows);
  assert.equal(r.mode, 'seleccion');
  assert.equal(r.totals.loans, 2);
  assert.equal(r.totals.eligible, 500);
  assert.equal(r.ratio, 1);
});

test('selección vacía o sin colateral no inventa un aforo de cero', () => {
  for (const rows of [[], tapeRows]) {
    const r = computeAforo({ ...baseCut, selectedLoanIndexes: [] }, defaultAforoTerms(), rows);
    assert.equal(r.ratio, null);
    assert.equal(r.excess, null);
    assert.equal(r.status, 'sin_colateral');
  }
});

test('el corte conserva términos y fuente aunque el loan tape cambie posteriormente', () => {
  const cut: AforoCut = { ...baseCut, termsSnapshot: { ...defaultAforoTerms(), requiredRatio: 1.3 }, tapeSnapshot: tapeRows, selectedLoanIndexes: [0, 3] };
  const r = computeAforo(cut, { ...defaultAforoTerms(), maxDpdEligible: 0, requiredRatio: 3 }, []);
  assert.equal(r.required, 1.3);
  assert.equal(r.totals.eligible, 500);
  assert.equal(r.ratio, 1);
});

test('cartera cedida funciona sin loan tape y señala que el cruce no está disponible', () => {
  const cut: AforoCut = { ...baseCut, ceded: { fileName: 'cedida.xlsx', rows: [tape('A1', 700, 0)] } };
  const r = computeAforo(cut, { ...defaultAforoTerms(), requiredRatio: 1.3 }, []);
  assert.equal(r.tapeAvailable, false);
  assert.equal(r.totals.eligible, 700);
  assert.equal(r.ratio, 1.4);
});

test('la cartera cedida define el cruce completo aunque hubiera una selección previa del loan tape', () => {
  const cut: AforoCut = { ...baseCut, selectedLoanIndexes: [0], ceded: { fileName: 'cedida.xlsx', rows: [tape('A4', 450, 0)] } };
  const r = computeAforo(cut, defaultAforoTerms(), tapeRows);
  assert.equal(r.matched, 1);
  assert.equal(r.totals.eligible, 400);
  assert.equal(r.totals.balanceDiffs, 1);
});

test('sin deuda y créditos liquidados conservan su tratamiento sin evaluar cumplimiento', () => {
  const r = computeAforo({ ...baseCut, debtBalance: 0 }, defaultAforoTerms(), tapeRows);
  assert.equal(r.status, 'sin_deuda');
  assert.equal(r.ratio, null);
  const paid = computeAforo({ ...baseCut, ceded: { fileName: 'cedida.xlsx', rows: [{ ...tape('A1', 100, 0), loan_status: 'Liquidado' }] } }, defaultAforoTerms(), []);
  assert.equal(paid.totals.eligible, 0);
  assert.equal(paid.status, 'sin_colateral');
});


test('el reporte mensual conserva el último corte de la línea y otras líneas al guardar o eliminar', () => {
  const earlier = { ...baseCut, id: 'anterior', cutoff: '2026-08-15' };
  const result = computeAforo(baseCut, defaultAforoTerms(), tapeRows);
  const existing = [{ month: '2026-08', value: 'otro', status: 'good' as const, transactionId: 'otra' }];
  const merged = mergeAforoMonthlyHistory(existing, 't1', [{ cut: baseCut, result }, { cut: earlier, result: { ...result, ratio: 1 } }]);
  assert.equal(merged.find(h => h.transactionId === 't1')?.value, '1.40x');
  assert.equal(merged.find(h => h.transactionId === 'otra')?.value, 'otro');
  const deleted = mergeAforoMonthlyHistory(merged, 't1', [], ['2026-08']);
  assert.deepEqual(deleted, existing);
});


test('un tape de créditos liquidados sí es una fuente disponible y no habilita el respaldo de cartera cedida', () => {
  const cut: AforoCut = { ...baseCut, ceded: { fileName: 'cedida.xlsx', rows: [tape('A1', 700, 0)] } };
  const r = computeAforo(cut, defaultAforoTerms(), [{ ...tape('A1', 0, 0), loan_status: 'Liquidado' }]);
  assert.equal(r.tapeAvailable, true);
  assert.equal(r.totals.eligible, 0);
  assert.equal(r.totals.notInTape, 700);
});


test('guardar aforo no borra antecedentes mensuales capturados fuera del panel', () => {
  const existing = [{ month: '2026-07', value: '150%', status: 'good' as const, transactionId: 't1' }];
  const result = computeAforo(baseCut, defaultAforoTerms(), tapeRows);
  const merged = mergeAforoMonthlyHistory(existing, 't1', [{ cut: baseCut, result }]);
  assert.equal(merged.length, 2);
  assert.deepEqual(merged[0], existing[0]);
});
