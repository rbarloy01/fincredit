import assert from 'node:assert/strict';
import test from 'node:test';
import { coBorrowerGroups, jointExposure, splitFacility, syncCoBorrowerLinks } from '../src/lib/coBorrowers';

const d = (id: string, amount: number, borrowerClientId?: string, status?: 'vigente' | 'pagada') => ({ id, date: '2026-01-01', amount: String(amount), currency: 'MXN', notes: '', status, borrowerClientId });
const line = { id: 'tx1', creditType: 'Simple', originalAmount: 20_000_000 };

test('la deuda se reparte por quién dispuso y entre todos suma la línea, no el doble', () => {
  const s = splitFacility(line, [d('1', 12_000_000, 'A'), d('2', 8_000_000, 'B')], 'A', ['B']);
  assert.deepEqual(s.participants, ['A', 'B']);
  assert.equal(s.outstanding, 20_000_000);
  assert.equal(s.capped, false);
  assert.deepEqual(s.shares.map(x => [x.clientId, x.outstanding, x.share]), [['A', 12_000_000, 0.6], ['B', 8_000_000, 0.4]]);
  // Aunque la facility aparezca en el reporte de A y en el de B, el conjunto cuenta 20 M.
  const j = jointExposure([s, s]);
  assert.equal(j.outstanding, 20_000_000);
  assert.equal(j.authorized, 20_000_000);
  assert.deepEqual(j.byClient, { A: 12_000_000, B: 8_000_000 });
});

test('si lo capturado excede la línea, el total se topa en el autorizado y las partes se ajustan en proporción', () => {
  const s = splitFacility(line, [d('1', 20_000_000, 'A'), d('2', 20_000_000, 'B')], 'A', ['B']);
  assert.equal(s.rawOutstanding, 40_000_000);
  assert.equal(s.outstanding, 20_000_000);
  assert.equal(s.capped, true);
  assert.deepEqual(s.shares.map(x => x.outstanding), [10_000_000, 10_000_000]);
  assert.match(s.notes.join(' '), /exceden la línea/);
});

test('disposición sin "quién dispuso" va al titular y se avisa; las pagadas no son saldo', () => {
  const s = splitFacility(line, [d('1', 5_000_000), d('2', 3_000_000, 'B'), d('3', 4_000_000, 'B', 'pagada')], 'A', ['B']);
  const [a, b] = s.shares;
  assert.equal(a.outstanding, 5_000_000);
  assert.equal(a.inferredCount, 1);
  assert.equal(b.outstanding, 3_000_000);
  assert.equal(b.disbursed, 7_000_000);
  assert.equal(s.outstanding, 8_000_000);
  assert.match(s.notes.join(' '), /se atribuyen al titular/);
});

test('grupos de co-acreditados: los unidos por alguna facility se monitorean juntos', () => {
  const groups = coBorrowerGroups([{ ownerClientId: 'A', coBorrowers: ['B'] }, { ownerClientId: 'C', coBorrowers: ['B'] }, { ownerClientId: 'D', coBorrowers: [] }]);
  assert.equal(groups.length, 1);
  assert.deepEqual([...groups[0]].sort(), ['A', 'B', 'C']);
});

test('vínculos del co-acreditado: alta y baja sin duplicar', () => {
  const link = { ownerClientId: 'A', transactionId: 'tx1' };
  const added = syncCoBorrowerLinks(syncCoBorrowerLinks([], link, true), link, true);
  assert.equal(added.length, 1);
  assert.equal(syncCoBorrowerLinks(added, link, false).length, 0);
});
