import assert from 'node:assert/strict';
import test from 'node:test';
import {
  indexRowsFromTape, loanHistory, loanKey, mergeLoanIndex, searchLoans, seriesFor, staleTapes, summarizeLoans, tapeCutoffOf,
  LOAN_INDEX_VERSION, type LoanIndex,
} from '../src/lib/loanIndex';
import { mexicanStateId } from '../src/lib/mexicoStates';

const row = (o: any) => ({ file_date: null, loan_id: null, client: null, state: null, outstanding_balance: null, days_overdue: null, loan_status: null, loan_type: null, amount: null, start_date: null, end_date: null, interest_rate: null, ...o });

const tape = (id: string, cutoff: string, rows: any[]) => ({ id, uploadDate: `${cutoff}T00:00:00Z`, fileName: `${id}.xlsx`, cutoff, rows: indexRowsFromTape(rows.map(r => row({ file_date: cutoff, ...r }))) });

const index = (): LoanIndex => ({
  v: LOAN_INDEX_VERSION, clientId: 'c', builtAt: '',
  tapes: [
    tape('t1', '2026-01-31', [
      { loan_id: 'LC/1', client: 'Juan Pérez', state: 'ZACATECAS', outstanding_balance: 100, days_overdue: 0, loan_type: 'SIMPLE' },
      { loan_id: 'LC/2', client: 'Ana Ruiz', state: 'Jalisco', outstanding_balance: 300, days_overdue: 45, loan_type: 'SIMPLE' },
    ]),
    tape('t2', '2026-02-28', [
      { loan_id: 'LC/1', client: 'Juan Pérez', state: 'ZACATECAS', outstanding_balance: 80, days_overdue: 95, loan_type: 'SIMPLE' },
      { loan_id: 'LC/3', client: 'Juan Pérez', state: 'Zacatecas', outstanding_balance: 50, days_overdue: 0, loan_type: 'REVOLVENTE' },
      { loan_id: 'LC/2', client: 'Ana Ruiz', state: 'Jalisco', outstanding_balance: 0, days_overdue: 0, loan_status: 'Liquidado' },
    ]),
  ],
});

test('la llave usa el ID del crédito y, sin ID, una huella de acreditado + monto + originación', () => {
  assert.equal(loanKey(row({ loan_id: ' LC/2023/1201 ' })), 'id:lc/2023/1201');
  assert.equal(loanKey(row({ client: 'Ána  Ruiz', amount: 10, start_date: '2024-01-01' })), 'fp:ana ruiz|10|2024-01-01');
});

test('el corte sale de file_date y solo entran renglones a nivel crédito', () => {
  assert.equal(tapeCutoffOf([row({ file_date: '2026-01-31' })] as any), '2026-01-31');
  assert.equal(tapeCutoffOf([] as any, '2025-12-31'), '2025-12-31');
  assert.equal(indexRowsFromTape([row({ loan_id: 'A' }), row({ loan_id: 'B', source_granularity: 'aggregate' })] as any).length, 1);
});

test('resumen por crédito: el último corte manda y la calidad sale de portfolioRules', () => {
  const loans = summarizeLoans(index());
  const l1 = loans.find(l => l.loanId === 'LC/1')!;
  assert.equal(l1.last.balance, 80);
  assert.equal(l1.last.quality, 'vencida');
  assert.equal(l1.appearances, 2);
  const l2 = loans.find(l => l.loanId === 'LC/2')!;
  assert.equal(l2.last.live, false);
});

test('buscador: texto sin acentos, estado por catálogo y solo vivos', () => {
  const loans = summarizeLoans(index());
  assert.deepEqual(searchLoans(loans, { query: 'juan perez' }).map(l => l.loanId).sort(), ['LC/1', 'LC/3']);
  assert.deepEqual(searchLoans(loans, { stateId: mexicanStateId('Zacatecas'), onlyLive: true }).map(l => l.loanId), searchLoans(loans, { query: 'zacatecas', onlyLive: true }).map(l => l.loanId));
  assert.equal(searchLoans(loans, { onlyLive: true }).some(l => l.loanId === 'LC/2'), false);
  assert.deepEqual(searchLoans(loans, { quality: 'vencida' }).map(l => l.loanId), ['LC/1']);
});

test('desempeño por corte de un estado: saldo vivo, % vencida y participación', () => {
  const ix = index();
  const zac = summarizeLoans(ix).find(l => l.loanId === 'LC/1')!;
  const stateId = mexicanStateId('Zacatecas')!;
  const s = seriesFor(ix, { stateId });
  assert.equal(zac.state, 'ZACATECAS');
  assert.deepEqual(s.map(p => [p.cutoff, p.balance, p.count]), [['2026-01-31', 100, 1], ['2026-02-28', 130, 2]]);
  assert.equal(s[1].vencidaPct, 80 / 130);
  assert.equal(s[0].share, 100 / 400);
});

test('historia de un crédito marca los cortes donde no aparece', () => {
  const ix = index();
  ix.tapes.push(tape('t3', '2026-03-31', [{ loan_id: 'LC/1', outstanding_balance: 70, days_overdue: 120 }]));
  ix.tapes.splice(1, 1);
  ix.tapes.push(tape('t2', '2026-02-28', [{ loan_id: 'LC/3', outstanding_balance: 50 }]));
  const h = loanHistory(ix, 'id:lc/1');
  assert.deepEqual(h.map(p => [p.cutoff, p.present]), [['2026-01-31', true], ['2026-02-28', false], ['2026-03-31', true]]);
});

test('actualización incremental: solo relee tapes nuevos o editados y quita los borrados', () => {
  const ix = index();
  const metas = [{ id: 't1', uploadDate: ix.tapes[0].uploadDate, fileName: 't1.xlsx' }, { id: 't4', uploadDate: '2026-04-30T00:00:00Z', fileName: 't4.xlsx' }];
  assert.deepEqual(staleTapes(ix, metas).map(t => t.id), ['t4']);
  assert.deepEqual(staleTapes(null, metas).map(t => t.id), ['t1', 't4']);
  // Tape ya indexado pero editado después (mapeo corregido, reproceso): se relee aunque la fecha de carga no cambie.
  assert.deepEqual(staleTapes(ix, [{ ...metas[0], editedAt: '2026-12-15T10:00:00Z' }]).map(t => t.id), ['t1']);
  const reread = mergeLoanIndex('c', ix, [{ ...metas[0], editedAt: '2026-12-15T10:00:00Z' }], [{ ...ix.tapes[0], editedAt: '2026-12-15T10:00:00Z' }]);
  assert.deepEqual(staleTapes(reread, [{ ...metas[0], editedAt: '2026-12-15T10:00:00Z' }]), []);
  const merged = mergeLoanIndex('c', ix, metas, [tape('t4', '2026-04-30', [{ loan_id: 'LC/9', outstanding_balance: 1 }])]);
  assert.deepEqual(merged.tapes.map(t => t.id), ['t1', 't4']);
});

test('movimientos del corte y ficha: nuevos, empeoran, desaparecen, peso y línea de tiempo', async () => {
  const { movementCounts, loanInsights } = await import('../src/lib/loanIndex');
  const ix = index();
  ix.tapes.push(tape('t0', '2025-12-31', [{ loan_id: 'LC/9', client: 'Beto', outstanding_balance: 20, days_overdue: 0 }]));
  ix.tapes.sort((a, b) => a.cutoff.localeCompare(b.cutoff));
  const loans = summarizeLoans(ix);
  const mc = movementCounts(ix, loans);
  assert.equal(mc.nuevos.count, 1);          // LC/3
  assert.equal(mc.empeoraron.count, 1);      // LC/1 vigente → vencida
  assert.equal(mc.liquidados.count, 1);      // LC/2
  const l1 = loans.find(l => l.loanId === 'LC/1')!;
  const ins = loanInsights(ix, loans, l1);
  assert.equal(ins.balanceRank, 1);
  assert.equal(ins.shareOfPortfolio, 80 / 130);
  assert.equal(ins.borrowerShare, 1);
  assert.deepEqual(ins.events.map(e => e.kind), ['alta', 'empeora']);
});

test('las tarjetas de movimientos filtradas cuadran con la lista al darles clic', async () => {
  const { movementCounts, cutoffsOf } = await import('../src/lib/loanIndex');
  const ix = index();
  const loans = summarizeLoans(ix);
  const cuts = cutoffsOf(ix);
  const f = { stateId: mexicanStateId('Zacatecas') };
  const scoped = searchLoans(loans, f);
  const mc = movementCounts(ix, scoped);
  for (const m of ['nuevos', 'empeoraron', 'liquidados'] as const) {
    assert.equal(mc[m].count, searchLoans(loans, { ...f, movement: m }, { latest: cuts.at(-1)!, prev: cuts.at(-2)! }).length, m);
  }
  assert.equal(mc.liquidados.count, 0, 'el liquidado es de Jalisco');
  assert.equal(movementCounts(ix, loans).liquidados.count, 1);
});

test('"Liquidado" solo si el archivo lo dice; el que deja de venir "ya no aparece"', async () => {
  const { situationOf } = await import('../src/lib/loanIndex');
  assert.equal(situationOf({ live: true, status: 'Atrasado' }, false), 'ausente');
  assert.equal(situationOf({ live: true, status: 'Atrasado' }, true), 'vivo');
  assert.equal(situationOf({ live: false, status: 'Pagado' }, false), 'liquidado');
  assert.equal(situationOf({ live: false, status: null }, true), 'liquidado');
  assert.equal(situationOf({ live: false, status: 'CASTIGADA' }, true), 'castigado');
});
