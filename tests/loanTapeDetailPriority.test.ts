import test from 'node:test';
import assert from 'node:assert/strict';
import { importLoanTapeSheets, reimportFromSource } from '../src/lib/loanTapeImport';

const detail = { name: 'Detalle', rows: [
  ['Número de crédito', 'Cliente', 'Producto', 'Saldo', 'Tasa', 'Dias de atraso'],
  ['F-1', 'Cliente A', 'Factoraje Financiero', 120000, 0.24, 0],
  ['F-2', 'Cliente B', 'Factoraje Financiero', 80000, 0.3, 120],
] };
test('una tabla de créditos con Producto y Saldo conserva crédito, cliente, tasa y DPD', () => {
  const result = importLoanTapeSheets([detail], '20261023 cartera.xlsx');
  assert.equal(result.summary?.granularity, undefined);
  assert.equal(result.standardized.length, 2);
  assert.deepEqual(result.standardized.map(row => row.loan_id), ['F-1', 'F-2']);
  assert.deepEqual(result.standardized.map(row => row.client), ['Cliente A', 'Cliente B']);
  assert.deepEqual(result.standardized.map(row => row.outstanding_balance), [120000, 80000]);
  assert.deepEqual(result.standardized.map(row => row.days_overdue), [0, 120]);
  assert.equal(result.sourceTables?.length, 1);
  const reload = reimportFromSource({ fileName: '20261023 cartera.xlsx', extractedData: { _source: result.sourceTables } }, {});
  assert.deepEqual(reload?.standardized.map(row => row.loan_id), ['F-1', 'F-2']);
});

test('detalle y resumen de la misma cartera no se suman dos veces, sin importar el orden de hojas', () => {
  const summary = { name: 'Resumen', rows: [['Producto', 'Saldo'], ['Factoraje Financiero', 200000], ['Total', 200000]] };
  for (const sheets of [[summary, detail], [detail, summary]]) {
    const result = importLoanTapeSheets(sheets, '20261023 cartera.xlsx');
    assert.equal(result.reconciliation.totalBalance, 200000);
    assert.equal(result.standardized.length, 2);
    assert.ok(result.standardized.every(row => row.loan_id));
  }
});

test('estatus CORRIENTE genérico no sustituye ni bloquea los días de mora reportados', () => {
  const rows = [
    ['Fecha corte', 'Crédito', 'Cliente', 'Monto original / Monto aprobado', 'Saldo', 'Tasa', 'Estatus', 'Inicio', 'Vencimiento', 'Producto', 'Fecha de Ultimo Pago', 'Días Mora', 'Moneda', 'Giro', 'Estado'],
    ...Array.from({ length: 10 }, (_, i) => ['2026-10-23', 100000, `Acreditado ${i + 1}`, 100000, 50000, 0.3, i === 9 ? 'VENCIDO' : 'CORRIENTE', '2025-01-01', '2026-01-01', 'Factoraje Financiero', '2026-10-01', i === 9 ? 324 : i * 2, 'MXN', 'Servicios', 'Nuevo León']),
  ];
  const result = importLoanTapeSheets([{ name: 'Sheet1', rows }], 'Loan Tape 23 Octubre 2026.xlsx');
  assert.equal(result.reconciliation.totalBalance, 500000);
  assert.equal(result.standardized.length, 10);
  assert.equal(result.reconciliation.severity, 'warning');
  assert.deepEqual(result.standardized.map(row => row.days_overdue), [0, 2, 4, 6, 8, 10, 12, 14, 16, 324]);
  assert.ok(result.reconciliation.messages.some(message => message.includes('Puede ser la definición de estatus del cliente')));
});
