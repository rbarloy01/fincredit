import test from 'node:test';
import assert from 'node:assert/strict';
import { readLoanTapeOriginal, withRecoveredLoanTape, restoreLoanTapeReading, canAssessLoanTapeRisk } from '../src/lib/loanTapeRecovery';
import { importLoanTapeSheets } from '../src/lib/loanTapeImport';
import type { StandardLoan } from '../src/lib/loanTapeAnalytics';

const result = () => importLoanTapeSheets([{ name: 'Detalle', rows: [
  ['Número de crédito', 'Cliente', 'Producto', 'Saldo', 'Días de atraso'],
  ['L-1', 'Cliente A', 'Factoraje', 120000, 0], ['L-2', 'Cliente B', 'Factoraje', 80000, 120],
] }], '20261023 cartera.xlsx');

test('relectura conserva el dato anterior y permite restaurarlo sin duplicar el loan tape ni perder la lectura nueva', () => {
  const prior = { _standardized: [{ client: null, outstanding_balance: 0 }], _analysis: { executiveSummary: 'Resumen anterior' }, _quality: { score: 100 }, _summary: { granularity: 'product_summary' }, _sourceFile: { name: 'original.xlsx' } };
  const copy = structuredClone(prior);
  const recovered = withRecoveredLoanTape(prior, result(), '2026-10-26T10:00:00Z');
  assert.equal(recovered._standardized.length, 2);
  assert.equal(recovered._analysis, undefined);
  assert.equal(recovered._quality, undefined);
  assert.equal(recovered._summary, undefined);
  assert.deepEqual(recovered._readingHistory[0].data, prior);
  assert.deepEqual(prior, copy);
  const restored = restoreLoanTapeReading(recovered, '2026-10-26T11:00:00Z');
  assert.deepEqual(restored._standardized, prior._standardized);
  assert.equal(restored._readingHistory.length, 2);
  assert.deepEqual(restored._readingHistory[1].data._standardized, recovered._standardized);
  assert.throws(() => restoreLoanTapeReading({}, ''), /No hay una lectura anterior/);
});

test('la recuperación lee el archivo CSV con todas sus columnas y aplica las mismas reglas del importador', async () => {
  const csv = 'Número de crédito,Cliente,Producto,Saldo,Tasa,Días de atraso\nL-1,Cliente A,Factoraje,120000,0.30,0\nL-2,Cliente B,Factoraje,80000,0.24,120';
  const bytes = new TextEncoder().encode(csv);
  const recovered = await readLoanTapeOriginal(bytes.buffer, '20261023 cartera.csv', {});
  assert.equal(recovered.reconciliation.totalBalance, 200000);
  assert.deepEqual(recovered.standardized.map(row => row.client), ['Cliente A', 'Cliente B']);
  assert.deepEqual(recovered.standardized.map(row => row.days_overdue), [0, 120]);
  assert.ok(recovered.sourceTables?.length);
  await assert.rejects(readLoanTapeOriginal(bytes.buffer, 'cartera.pdf', {}), /requiere Excel o CSV/);
});

test('el riesgo no se presenta como bueno si sólo hay resumen, saldo cero o DPD sin cobertura', () => {
  const row = (balance: number, dpd: number | null, extra = {}): StandardLoan => ({ ...result().standardized[0], outstanding_balance: balance, days_overdue: dpd, ...extra });
  assert.equal(canAssessLoanTapeRisk([row(100, 0)]), true);
  assert.equal(canAssessLoanTapeRisk([row(100, null)]), false);
  assert.equal(canAssessLoanTapeRisk([row(80, 0), row(20, null)]), true);
  assert.equal(canAssessLoanTapeRisk([row(79, 0), row(21, null)]), false);
  assert.equal(canAssessLoanTapeRisk([row(0, 0)]), false);
  assert.equal(canAssessLoanTapeRisk([row(100, 0, { source_granularity: 'product_summary' })]), false);
});
