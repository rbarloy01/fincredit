import test from 'node:test';
import assert from 'node:assert/strict';
import { standardizeLoanTape } from '../src/lib/loanTapeAnalytics';

// Crefinca: sin columna de días; "ESTATUS DE PAGO" PAGADO / NO PAGADO / CASTIGADA y fecha de vencimiento.
test('NO PAGADO vencido al corte deriva los días desde el vencimiento; sin vencer queda al corriente', () => {
  const rows = [
    { 'No. Operación': 1, CLIENTE: 'A', 'FECHA VENCIMIENTO': '2026-06-29', 'SALDO CARTERA': 807837, 'ESTATUS DE PAGO': 'NO PAGADO', 'FECHA DE CORTE': '2026-10-31' },
    { 'No. Operación': 2, CLIENTE: 'B', 'FECHA VENCIMIENTO': '2026-12-04', 'SALDO CARTERA': 5053167, 'ESTATUS DE PAGO': 'NO PAGADO', 'FECHA DE CORTE': '2026-10-31' },
    { 'No. Operación': 3, CLIENTE: 'C', 'FECHA VENCIMIENTO': '2024-02-23', 'SALDO CARTERA': 4146667, 'ESTATUS DE PAGO': 'CASTIGADA', 'FECHA DE CORTE': '2026-10-31' },
    { 'No. Operación': 4, CLIENTE: 'D', 'FECHA VENCIMIENTO': '2026-01-10', 'SALDO CARTERA': 1000, 'ESTATUS DE PAGO': 'PAGADO', 'FECHA DE CORTE': '2026-10-31' },
  ];
  const { standardized } = standardizeLoanTape(rows, 'LOAN TAPE OCTUBRE.xlsx');
  const byId = new Map(standardized.map(r => [r.loan_id, r]));
  assert.equal(byId.get('1')?.days_overdue, 124);
  assert.equal(byId.get('1')?.dpd_source, 'derived');
  assert.equal(byId.get('2')?.days_overdue, 0);
  assert.equal(byId.get('3')?.days_overdue, 981);
});

test('los créditos castigados salen de la cartera viva', async () => {
  const { activeRows } = await import('../src/lib/loanTapeAnalytics');
  const rows = [
    { loan_id: '1', loan_status: 'NO PAGADO', outstanding_balance: 100 },
    { loan_id: '2', loan_status: 'CASTIGADA', outstanding_balance: 4146667 },
    { loan_id: '3', loan_status: 'NO PAGADO CASTIGADO', outstanding_balance: 4000000 },
    { loan_id: '4', loan_status: 'PAGADO', outstanding_balance: 50 },
  ] as any[];
  assert.deepEqual(activeRows(rows).map(r => r.loan_id), ['1']);
});
