import test from 'node:test';
import assert from 'node:assert/strict';

const cartera = [
  ['No. de Crédito', 'Clave de Cliente', 'NOMBRE COMPLETO', 'Monto Original', 'MONEDA', 'Capital vigente', 'Capital Vencido', 'Días de Atraso'],
  [1, 10, 'A', 1000, 'MXN', 900, 0, 0], [2, 11, 'B', 5000, 'MXN', 4000, 0, 0],
];
const pagos = [
  ['No. Control', 'Nombre del Cliente', 'Fecha Aplicación', 'Concepto de pago', 'Cuenta', 'Capital', 'Intereses', 'Moratorios', 'Comisiones', 'IVA', 'Total', 'Comentario'],
  [276, 'A', 46223, 'TRANSFERENCIA', 'BX+', 100, 50, 0, 0, 0, 150, 'x'], [486, 'B', 46232, 'TRANSFERENCIA', 'BX+', 300, 20, 0, 0, 0, 320, 'y'],
];
const load = async (sheets: any[]) => (await import('../src/lib/loanTapeImport')).importLoanTapeSheets(sheets, '260731 - LT.xlsx') as any;

test('una hoja de pagos recibidos no se suma a la cartera, en cualquier orden', async () => {
  for (const sheets of [[{ name: 'FullData', rows: cartera }, { name: 'Hoja1', rows: pagos }], [{ name: 'Hoja1', rows: pagos }, { name: 'FullData', rows: cartera }]]) {
    const r = await load(sheets);
    assert.deepEqual(r.standardized.map((x: any) => x.loan_id), ['1', '2']);
    assert.equal(r.standardized.reduce((a: number, x: any) => a + x.outstanding_balance, 0), 4900);
    assert.ok(JSON.stringify(r).includes('registro de pagos recibidos: Hoja1'));
  }
});

test('una segunda lista de créditos con saldo sí se conserva', async () => {
  const otra = [['Contrato', 'Cliente', 'Fecha de pago', 'Forma de pago', 'Capital', 'Interés', 'Total', 'Saldo insoluto', 'Fecha de inicio', 'Fecha de vencimiento'],
    ['Z1', 'C', '2026-08-10', 'TRANSFERENCIA', 10, 1, 11, 700, '2026-01-01', '2027-01-01'], ['Z2', 'D', '2026-08-10', 'TRANSFERENCIA', 10, 1, 11, 800, '2026-01-01', '2027-01-01']];
  const r = await load([{ name: 'FullData', rows: cartera }, { name: 'Arrendamiento', rows: otra }]);
  assert.equal(r.standardized.length, 4);
});
