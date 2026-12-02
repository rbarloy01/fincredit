import assert from 'node:assert/strict';
import test from 'node:test';
import { computeAforo, defaultAforoTerms, type AforoCut } from '../src/lib/aforo';
import { pledgedTapeSnapshot, type PledgeEntry } from '../src/lib/aforoPledgeBook';
import type { StandardLoan } from '../src/lib/loanTapeAnalytics';

const loan = (id: string, client: string, bal: number, dpd = 0): StandardLoan => ({
  loan_id: id, client, amount: bal * 1.2, outstanding_balance: bal, interest_rate: 0.2, loan_status: null, start_date: '2025-01-10', end_date: '2029-01-10',
  loan_type: 'Crédito PYME', days_overdue: dpd, currency: 'MXN', industry: null, state: null, file_date: '2026-10-31',
});
// Tape de 400 créditos; la prenda trae 3 (uno con tope, uno en mora, uno que ya no aparece).
const tape = Array.from({ length: 400 }, (_, i) => loan(String(1000 + i), String(5000 + i), 100_000 + i));
const entry = (id: string, client: string, amount?: number): PledgeEntry => ({ key: id, loanId: id, client, addedAt: '2025-07-16', effectiveFrom: '2025-07-16', ...(amount ? { pledgedAmount: amount } : {}) });
tape[5] = loan('1005', '5005', 200_000, 120);
const pledged = [entry('1001', '5001', 50_000), entry('1005', '5005'), entry('9999', '1')];

test('el corte con prenda guarda solo las filas del tape que cruzan y el aforo no cambia', () => {
  const trimmed = pledgedTapeSnapshot(pledged, tape);
  assert.equal(trimmed.length, 2);
  const base = { id: 'c', transactionId: 't', cutoff: '2026-10-31', debtBalance: 40_000, pledged, createdAt: '' } as AforoCut;
  const full = computeAforo({ ...base, tapeSnapshot: tape }, defaultAforoTerms(), []);
  const small = computeAforo({ ...base, tapeSnapshot: trimmed }, defaultAforoTerms(), []);
  assert.equal(small.ratio, full.ratio);
  assert.deepEqual(small.totals, full.totals);
  assert.deepEqual(small.rows.map(r => r.status), full.rows.map(r => r.status));
  assert.equal(JSON.stringify(trimmed).length < JSON.stringify(tape).length / 100, true);
});

test('sin prenda se conserva el tape completo', () => {
  assert.equal(pledgedTapeSnapshot([], tape).length, 400);
});

import { withLiveDebt } from '../src/lib/aforoDebt';
test('la deuda de un corte calculado desde disposiciones toma los pagos capturados después', () => {
  const disp = [{ id: 'd1', date: '2025-03-07', amount: '5000000', status: 'vigente', payments: [
    { id: 'p1', amount: '166666.67', paidAt: '2025-10-31' }, { id: 'p2', amount: '166666.67', paidAt: '2026-10-31' }] }] as any;
  const cut = { cutoff: '2026-09-30', debtBalance: 5_000_000, debtSource: 'disposiciones' as const };
  assert.equal(withLiveDebt(cut, disp).debtBalance, 5_000_000 - 166_666.67);
  // Deuda capturada a mano: no se toca.
  assert.equal(withLiveDebt({ ...cut, debtSource: 'manual' as const }, disp).debtBalance, 5_000_000);
  // Sin cambio: mismo objeto (no dispara guardados).
  const same = { ...cut, debtBalance: 5_000_000 - 166_666.67 };
  assert.equal(withLiveDebt(same, disp), same);
});
