import test from 'node:test';
import assert from 'node:assert/strict';

const row = (o: any = {}) => ({ 'No. de Crédito': 7084, 'NOMBRE COMPLETO': '6K ARRENDAMIENTOS', 'Capital vigente': 5835570.85, 'Capital Vencido': 303629.15, 'Intereses vencidos': 246871.37, 'Moratorios': 27351.35, 'No. de pagos atrasados': 2, 'Días de Atraso': 49, ...o });

test('pagos atrasados y monto vencido se leen sin tocar saldo ni días', async () => {
  const { standardizeLoanTape } = await import('../src/lib/loanTapeAnalytics');
  const rows = [row(), row({ 'No. de Crédito': 5646, 'Capital vigente': 9112307.03, 'Capital Vencido': null, 'Intereses vencidos': null, Moratorios: null, 'No. de pagos atrasados': null, 'Días de Atraso': null })];
  const [a, b] = standardizeLoanTape(rows, '261130 - LT.xlsx').standardized;
  assert.equal(a.overdue_payments, 2);
  assert.equal(a.overdue_total, 577851.87);
  assert.equal(a.outstanding_balance, 6139200);
  assert.equal(a.days_overdue, 49);
  assert.equal(b.overdue_payments, 0);
  assert.equal(b.overdue_total, 0);
});

test('un importe en "Pagos vencidos" no es conteo y una tasa moratoria no es monto', async () => {
  const { pickOverdueColumns } = await import('../src/lib/overdueDetail');
  const { normalize, parseNumber } = await import('../src/lib/loanTapeAnalytics');
  const rows = [{ 'Pagos vencidos': 15230.5, 'Interés moratorio': 0.48 }];
  assert.deepEqual(pickOverdueColumns(Object.keys(rows[0]), rows, normalize, parseNumber), { payments: undefined, interest: undefined, penalty: undefined });
});

test('columna única de monto vencido es el total; sin columnas no se inventa', async () => {
  const { overdueDetail } = await import('../src/lib/overdueDetail');
  const n = (v: any) => (typeof v === 'number' ? v : null);
  assert.deepEqual(overdueDetail({ i: 50 }, { interest: 'i' }, n, null, 1000), { overdue_total: 1000 });
  assert.deepEqual(overdueDetail({}, {}, n, 300, null), {});
});

test('el índice lleva el detalle y acepta renglones anteriores sin él', async () => {
  const { indexRowsFromTape, summarizeLoans, mergeLoanIndex, loanHistory } = await import('../src/lib/loanIndex');
  const loan: any = { loan_id: '7084', client: '6K', outstanding_balance: 6139200, days_overdue: 49, loan_status: 'Atrasado' };
  const metas = [{ id: 'o', uploadDate: '1', fileName: 'o' }, { id: 'n', uploadDate: '2', fileName: 'n' }];
  const index = mergeLoanIndex('c', null, metas, [
    { ...metas[0], cutoff: '2026-10-31', rows: indexRowsFromTape([loan]) },
    { ...metas[1], cutoff: '2026-11-30', rows: indexRowsFromTape([{ ...loan, overdue_payments: 2, overdue_total: 577851.87, overdue_interest: 246871.37, overdue_penalty: 27351.35 }]) },
  ]);
  assert.equal(index.tapes[0].rows[0].length, 13);
  const [s] = summarizeLoans(index);
  assert.equal(s.last.overduePayments, 2);
  assert.equal(s.last.overdueTotal, 577851.87);
  assert.equal(loanHistory(index, s.key)[0].overduePayments, null);
});

test('el perfil de CAPEM (SIAC) también lee pagos atrasados y monto vencido', async () => {
  const { importLoanTapeSheets } = await import('../src/lib/loanTapeImport');
  const r = { 'Clave de Cliente': 3082, ...row() } as any;
  const heads = Object.keys(r);
  const res = importLoanTapeSheets([{ name: 'FullData', rows: [heads, heads.map(h => r[h]), heads.map(h => (h === 'No. de Crédito' ? 7090 : r[h]))] }], '261130 - LT - Capem.xlsx');
  const loan = res.standardized.find(l => l.loan_id === '7084')!;
  assert.equal(res.reconciliation.sheets[0].profile, 'SIAC');
  assert.equal(loan.overdue_payments, 2);
  assert.equal(loan.overdue_total, 577851.87);
  assert.equal(loan.outstanding_balance, 6139200);
});
