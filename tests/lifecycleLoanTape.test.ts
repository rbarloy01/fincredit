import assert from 'node:assert/strict';
import test from 'node:test';
import type { LoanTape_DB } from '../src/db';
import { summarizeLifecycleLoanTape } from '../src/lib/lifecycleLoanTape';

const tape = (extractedData: any): LoanTape_DB => ({
  id: 'tape', clientId: 'cliente', name: 'Cartera', fileName: 'cartera.xlsx',
  uploadDate: '2026-10-01', tapeType: 'credito', extractedData,
});

test('línea de vida conserva saldos, cortes y mora al resumir un archivo grande sin sus datos duplicados', () => {
  const rows = Array.from({ length: 50_000 }, (_, i) => ({
    outstanding_balance: 100, days_overdue: [0, 30, 31, 89, 91][i % 5], file_date: i % 2 ? '2026-09-30' : '2026-08-31',
  }));
  const input = tape({ _standardized: rows, rows: [{ amount: 99999999 }], _analysis: { summary: { total_balance: 99999999 } } });
  const result = summarizeLifecycleLoanTape(input);
  assert.deepEqual(result.stats, { count: 50000, total: 5000000, overdue: 40000, severe: 10000 });
  assert.equal(result.periodDate, '2026-09-30');
  assert.ok(JSON.stringify(result).length < 500);
  assert.equal(input.extractedData._standardized.length, 50000);
});

test('línea de vida conserva compatibilidad con archivos antiguos y sus resúmenes', () => {
  for (const data of [[{ amount: 12, dpd: 91 }], { rows: [{ amount: 12, dpd: 91 }] }]) {
    assert.deepEqual(summarizeLifecycleLoanTape(tape(data)).stats, { count: 1, total: 12, overdue: 1, severe: 1 });
  }
  assert.deepEqual(summarizeLifecycleLoanTape(tape({ _analysis: { summary: { loan_count: 20, total_balance: 150 } } })).stats,
    { count: 20, total: 150, overdue: 0, severe: 0 });
  assert.equal(summarizeLifecycleLoanTape(tape({ _standardized: [] })).periodDate, '2026-10-01');
});
