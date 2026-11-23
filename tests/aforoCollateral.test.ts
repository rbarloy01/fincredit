import assert from 'node:assert/strict';
import test from 'node:test';
import { mergeCededFiles } from '../src/lib/aforoCollateral';
import { aforoSourcesForCut, validateAforoTerms } from '../src/lib/aforo';
import type { StandardLoan } from '../src/lib/loanTapeAnalytics';
import type { LoanTape_DB } from '../src/db';

const row = (id: string, date = '2026-08-31') => ({ loan_id: id, file_date: date, outstanding_balance: 100, days_overdue: 0 }) as StandardLoan;
const file = (name: string, rows: StandardLoan[]) => ({ fileName: name, rows, messages: [] });

test('varios archivos cedidos se reúnen sin perder créditos ni procedencia', () => {
  const result = mergeCededFiles([file('uno.xlsx', [row('A')]), file('dos.xlsx', [row('B')])], '2026-08-31');
  assert.equal(result.rows.length, 2);
  assert.deepEqual(result.errors, []);
});

test('duplicados entre archivos y dentro del mismo archivo se reportan sin sumar dos veces', () => {
  const result = mergeCededFiles([file('uno.xlsx', [row('A'), row('A')]), file('dos.xlsx', [row('a')])], '2026-08-31');
  assert.equal(result.rows.length, 1);
  assert.equal(result.errors.length, 2);
  assert.match(result.errors[1], /uno.xlsx.*dos.xlsx/);
});

test('no se mezclan cortes de cartera cedida; una fecha desconocida no se inventa', () => {
  assert.equal(mergeCededFiles([file('uno.xlsx', [row('A', '2026-07-31')])], '2026-08-31').errors.length, 1);
  assert.deepEqual(mergeCededFiles([file('uno.xlsx', [{ ...row('A'), file_date: null }])], '2026-08-31').errors, []);
});

test('fuentes de aforo aíslan cliente y corte, excluyen resúmenes y no suman cargas repetidas', () => {
  const tape = (id: string, clientId: string, rows: StandardLoan[]) => ({ id, clientId, fileName: `${id}.xlsx`, extractedData: { _standardized: rows } }) as LoanTape_DB;
  const sources = aforoSourcesForCut([
    tape('uno', 'c1', [row('A'), row('B', '2026-07-31')]),
    tape('dos', 'c1', [row('A')]),
    tape('ajeno', 'c2', [row('C')]),
    tape('resumen', 'c1', [{ ...row('total'), source_granularity: 'product_summary' }]),
  ], 'c1', '2026-08-31');
  assert.deepEqual(sources.map(s => s.id), ['uno', 'dos']);
  assert.ok(sources.every(s => s.rows.length === 1));
});

test('términos inválidos no se convierten silenciosamente en cero o sin requerido', () => {
  for (const [ratio, days] of [['abc', '90'], ['1.3', '-1'], ['1.3', '1.5'], ['1.3', ''], ['0', '90']]) assert.ok(validateAforoTerms(ratio, days));
  assert.equal(validateAforoTerms('130%', '0'), null);
  assert.equal(validateAforoTerms('', '90'), null);
});
