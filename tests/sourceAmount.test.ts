import test from 'node:test';
import assert from 'node:assert/strict';

const H = ['No. de Crédito', 'Clave de Cliente', 'NOMBRE COMPLETO', 'Monto Original', 'MONEDA', 'Capital vigente', 'Capital Vencido', 'Días de Atraso'];
const loans = (usdBalance: number) => [[1, 10, 'A', 1000, 'MXN', 900, 0, 0], [2, 11, 'B', 250000, 'USD', usdBalance, 0, 0], [3, 12, 'C', 100000, 'USD', usdBalance / 2, 0, 0]];
const load = async (banner: any[][], usdBalance: number, name = '261130 - LT.xlsx') => {
  const { importLoanTapeSheets } = await import('../src/lib/loanTapeImport');
  return importLoanTapeSheets([{ name: 'FullData', rows: [...banner, H, ...loans(usdBalance)] }], name).standardized;
};
const FX = [[null, 'TIPO CAMBIO:', 'DATOS AL:'], [null, 20, 46356]];

test('monto en USD con saldo en MXN se convierte con el tipo de cambio del archivo', async () => {
  const [a, b] = await load(FX, 4_000_000);
  assert.equal(a.amount, 1000);
  assert.equal(a.source_amount, undefined);
  assert.equal(b.amount, 5_000_000);
  assert.equal(b.source_amount, 250000);
  assert.equal(b.outstanding_balance, 4_000_000);
});

test('sin tipo de cambio el monto USD queda sin dato; si saldo y monto ya cuadran no se toca', async () => {
  assert.equal((await load([], 4_000_000))[1].amount, null);
  assert.equal((await load(FX, 180_000))[1].amount, 250000);
});

test('el tipo de cambio no se confunde con un cambio de monto, pero una ampliación en USD sí se avisa', async () => {
  const { indexRowsFromTape, mergeLoanIndex, summarizeLoans, loanInsights } = await import('../src/lib/loanIndex');
  const row = (amount: number, usd: number): any => ({ loan_id: '2', client: 'B', amount, source_amount: usd, outstanding_balance: 100, days_overdue: 0, loan_status: 'Vigente' });
  const run = (second: any) => {
    const m = [{ id: 'o', uploadDate: '1', fileName: 'o' }, { id: 'n', uploadDate: '2', fileName: 'n' }];
    const index = mergeLoanIndex('c', null, m, [{ ...m[0], cutoff: '2026-10-31', rows: indexRowsFromTape([row(4_703_700, 250000)]) }, { ...m[1], cutoff: '2026-11-30', rows: indexRowsFromTape([second]) }]);
    const all = summarizeLoans(index);
    return { loan: all[0], events: loanInsights(index, all, all[0]).events.filter(e => e.kind === 'monto').length };
  };
  const same = run(row(4_914_950, 250000));
  assert.equal(same.events, 0);
  assert.equal(same.loan.sourceAmount, 250000);
  assert.equal(run(row(5_897_940, 300000)).events, 1);
});
