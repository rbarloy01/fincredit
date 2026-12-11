import assert from 'node:assert/strict';
import test from 'node:test';
import { activePledges, pledgeEntryFromRow } from '../src/lib/aforoPledgeBook';
import { applySubstitution, pledgeMovements, proposeReplacements, releaseSuggestions, simulateActive } from '../src/lib/aforoSubstitution';

const loan = (id: string, bal: number, dpd = 0) => ({ loan_id: id, client: `Cliente ${id}`, amount: bal, outstanding_balance: bal, days_overdue: dpd, start_date: '2025-01-01', end_date: '2027-01-01', loan_type: 'SIMPLE', interest_rate: 0.2, loan_status: null, currency: null, industry: null, state: null, file_date: '2026-11-30' } as any);
const row = (status: any, collateral: number, reason?: string) => ({ loanId: '', client: '', cededBalance: null, tapeBalance: collateral, collateral, dpd: 0, status, balanceDiff: null, flagBalance: false, reason } as any);

test('sugiere liberar solo lo que el aforo ya no cuenta como elegible', () => {
  const book = [loan('A', 100), loan('B', 50), loan('C', 30)].map(r => pledgeEntryFromRow(r, '2026-10-31'));
  const s = releaseSuggestions(book, [row('elegible', 100), row('sin_saldo', 0), row('no_elegible_criterio', 30, 'producto excluido')]);
  assert.deepEqual([...s.keys()], [book[1].key, book[2].key]);
  assert.equal(s.get(book[2].key), 'No cumple criterio de elegibilidad: producto excluido');
  assert.equal(releaseSuggestions(book, [row('elegible', 1)]).size, 0, 'filas desalineadas: no sugiere nada');
});

test('propone reemplazos elegibles: menos atraso primero, luego mayor saldo, hasta cubrir', () => {
  const c = [{ row: loan('X', 10, 5), collateral: 10, eligible: true }, { row: loan('Y', 80, 0), collateral: 80, eligible: true }, { row: loan('Z', 500, 0), collateral: 500, eligible: false }, { row: loan('W', 40, 0), collateral: 40, eligible: true }];
  assert.deepEqual(proposeReplacements(c, 100).map(r => r.loan_id), ['Y', 'W']);
  assert.deepEqual(proposeReplacements(c, 0), []);
});

test('aplicar: liberados con fecha de baja y motivo, nuevos desde la fecha del movimiento; nada se borra', () => {
  const book = [loan('A', 100), loan('B', 50)].map(r => pledgeEntryFromRow(r, '2026-10-31', { effectiveFrom: '2026-06-09', tranche: 'Contrato' }));
  const next = applySubstitution(book, { date: '2026-12-11', label: 'Sustitución 11-12-2026', reason: 'B liquidado', release: [book[1].key], add: [loan('N', 70)] }, '2026-11-30');
  assert.equal(next.length, 3);
  assert.equal(next[1].removedAt, '2026-12-11');
  assert.match(next[1].note || '', /Liberado en Sustitución 11-12-2026 \(2026-12-11\): B liquidado/);
  assert.equal(next[2].effectiveFrom, '2026-12-11');
  assert.equal(next[2].tranche, 'Sustitución 11-12-2026');
  // Cortes anteriores no cambian; a partir de la fecha cuenta la prenda nueva.
  assert.deepEqual(activePledges(next, '2026-11-30').map(e => e.loanId), ['A', 'B']);
  assert.deepEqual(activePledges(next, '2026-12-31').map(e => e.loanId), ['A', 'N']);
  const moves = pledgeMovements(next);
  assert.deepEqual(moves.map(m => [m.date, m.label, m.added.length, m.released.length]), [['2026-12-11', 'Sustitución 11-12-2026', 1, 1], ['2026-06-09', 'Contrato', 2, 0]]);
});

test('simulación al corte: sin liberados y con los nuevos', () => {
  const book = [loan('A', 100), loan('B', 50)].map(r => pledgeEntryFromRow(r, '2026-11-30'));
  assert.deepEqual(simulateActive(book, { release: [book[0].key], add: [loan('N', 1)] }, '2026-11-30').map(e => e.loanId), ['B', 'N']);
});
