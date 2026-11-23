import assert from 'node:assert/strict';
import test from 'node:test';
import { completeTerms, standardizeLoanTape, termFromValue, termMonths, type StandardLoan } from '../src/lib/loanTapeAnalytics';

test('plazo reportado: meses tal cual; días, semanas y quincenas se convierten a meses', () => {
  assert.equal(termFromValue(36, 'Plazo (meses)'), 36);
  assert.equal(termFromValue(1826, 'Plazo en días'), 59.99);
  assert.equal(termFromValue(52, 'Plazo semanas'), 11.97);
  assert.equal(termFromValue(24, 'Plazo quincenas'), 12);
  assert.equal(termFromValue(0, 'Plazo'), null);
});

test('la columna "Plazo (meses)" se mapea; "No. pagos vencidos" y "Meses transcurridos" no son plazo', () => {
  const rows = [
    { 'ID': 'A1', 'Cliente': 'X', 'Saldo insoluto': 1000, 'Plazo (meses)': 36, 'No. pagos vencidos': 2, 'Meses transcurridos': 10 },
    { 'ID': 'A2', 'Cliente': 'Y', 'Saldo insoluto': 2000, 'Plazo (meses)': 48, 'No. pagos vencidos': 0, 'Meses transcurridos': 4 },
  ];
  const res = standardizeLoanTape(rows, '260930 - LT.xlsx');
  assert.equal(res.mappingReport.find(n => n.target_term === 'term_months')?.source_header, 'Plazo (meses)');
  assert.deepEqual(res.standardized.map(r => r.term_months), [36, 48]);
});

test('sin columna de plazo se calcula con inicio → vencimiento; sin vencimiento se calcula con inicio + plazo', () => {
  const base = { loan_id: '1', client: null, amount: null, outstanding_balance: 1, interest_rate: null, loan_status: null, loan_type: null, days_overdue: 0, currency: 'MXN', industry: null, state: null, file_date: '2026-09-30' } as StandardLoan;
  const [a, b] = completeTerms([
    { ...base, start_date: '2025-01-15', end_date: '2028-01-15', term_months: null },
    { ...base, start_date: '2026-03-17', end_date: null, term_months: 48 },
  ]);
  assert.equal(Math.round(termMonths(a)!), 36);
  assert.equal(b.end_date, '2030-03-17');
});
