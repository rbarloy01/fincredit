import assert from 'node:assert/strict';
import test from 'node:test';
import { importLoanTapeSheets } from '../src/lib/loanTapeImport';
import { activeRows } from '../src/lib/loanTapeAnalytics';

const sum = (rows: any[]) => rows.reduce((a, r) => a + (r.outstanding_balance || 0), 0);

test('SIAC: renglones PAGADO con capital vigente y vencido en 0 son liquidados, no créditos vivos (CAPEM 2024)', () => {
  const rows = [
    ['Clave de Cliente', 'No. de Crédito', 'Nombre (s)', 'Monto', 'Capital vigente', 'Capital Vencido', 'Días de Atraso'],
    [1, 'C-1', 'A', 1000, 800, 0, 0],
    [2, 'C-2', 'B', 1000, 0, 300, 120],
    [3, 'C-3', 'C', 1000, 0, 0, 0],
    [4, 'C-4', 'D', 1000, 0, 0, 0],
  ];
  const res = importLoanTapeSheets([{ name: 'EC Mayo', rows }], '240531 - LT - Capem.xlsx');
  const live = activeRows(res.standardized);
  assert.equal(res.standardized.length, 4);
  assert.equal(live.length, 2);
  assert.equal(sum(live), 1100);
  assert.ok(res.reconciliation.messages.some(m => /2 registros con saldo 0/.test(m)));
});

test('factoraje: facturas "Terminado" son liquidadas y su monto no cuenta como saldo (Factor Cargo)', () => {
  const rows = [
    ['Folio', 'Cliente', 'Monto', 'Estatus', 'Dias vencidos', 'Fecha Disposición'],
    ['F1', 'Transportes A', 100, 'Vigente', 0, '2025-09-01'],
    ['F2', 'Transportes A', 200, 'Terminado', 0, '2025-06-01'],
    ['F3', 'Transportes B', 300, 'Vencido', 95, '2025-05-01'],
    ['F4', 'Transportes B', 400, 'Terminado', 0, '2025-04-01'],
  ];
  const res = importLoanTapeSheets([{ name: 'Cartera', rows }], '250930 - LT - Factor Cargo.xlsx');
  const live = activeRows(res.standardized);
  assert.equal(live.length, 2);
  assert.equal(sum(live), 400);
  assert.equal(res.reconciliation.totalBalance, 400);
  const f2 = res.standardized.find(r => r.loan_id === 'F2' || r.client === 'Transportes A' && r.loan_status === 'liquidado');
  assert.equal(f2?.outstanding_balance, 0);
});

const capitalX = (extra: any[][] = []) => [
  ['ID Cliente', 'Cliente', 'Num. Contrato', 'Fecha Inicio Contrato', 'Estatus Interno de Crédito', 'Capital Pagado', 'Capital Vigente', 'Capital Atrasado', 'Días de Atraso'],
  [1, 'Cliente A', 1, '2024-01-10', 'AL CORRIENTE', 0, 1000, 0, 0],
  [2, 'Cliente B', 2, '2024-02-10', 'ATRASADO', 0, 0, 500, 120],
  [3, 'Cliente C', 3, '2024-03-10', 'AL CORRIENTE', 0, 2000, 0, 0],
  ...extra,
];

test('Capital Vigente + Capital Atrasado en columnas separadas: el saldo es la suma y el atrasado es exigible (Capital X)', () => {
  const res = importLoanTapeSheets([{ name: 'MAYO 2024', rows: capitalX() }], '240531 - Loan Tape - Capital X.xlsx');
  const live = activeRows(res.standardized);
  assert.equal(sum(live), 3500);
  const b = res.standardized.find(r => r.client === 'Cliente B');
  assert.equal(b?.outstanding_balance, 500);
  assert.equal(b?.days_overdue, 120);
  assert.equal(b?.overdue_amount, 500);
});

test('renglones del cálculo de aforo al pie de la lista no son créditos (Capital X dic-24)', () => {
  const res = importLoanTapeSheets([{ name: 'OCTUBRE 24', rows: capitalX([
    [],
    ['suma elegibles', 3000],
    ['nota de cesión', 'Aforo actual', 3500, 1.16],
    ['otra nota', 'Aforo necesario', 4200, 1.4],
    ['Diferencia', -700],
    ['reserva', 600],
    ['verdes - cesión 16 enero incluir dic24'],
  ]) }], '241231 - Loan Tape - Capital X.xlsx');
  assert.equal(activeRows(res.standardized).length, 3);
  assert.equal(res.reconciliation.totalBalance, 3500);
  assert.ok(res.reconciliation.messages.some(m => /5 renglones del cálculo de aforo/.test(m)));
});
