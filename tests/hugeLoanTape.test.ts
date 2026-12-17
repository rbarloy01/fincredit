import test from 'node:test';
import assert from 'node:assert/strict';
import { readTabularWorkbook, sheetToRows } from '../src/lib/sheetRows';
import { gunzipText, gzipText } from '../src/lib/gzipText';
import { standardizeLoanTape } from '../src/lib/loanTapeAnalytics';
import { importLoanTapeSheets } from '../src/lib/loanTapeImport';

test('CSV en modo denso: mismas filas que el modo normal (VEXI dic-25 tronaba con 9.7M celdas)', async () => {
  const XLSX: any = await import('xlsx/xlsx.mjs');
  const csv = 'id,saldo,dias\n1,10.5,0\n2,20,45\n';
  const wb = readTabularWorkbook(XLSX, csv, true);
  const rows = sheetToRows<any[]>(XLSX, wb.Sheets[wb.SheetNames[0]], { header: 1, blankrows: false, defval: null });
  assert.deepEqual(rows, [['id', 'saldo', 'dias'], [1, 10.5, 0], [2, 20, 45]]);
});

test('corte por nombre AAAAMM = cierre de mes, sin romper AAMMDD', () => {
  const cut = (n: string) => (standardizeLoanTape([{ id: '1', saldo: 5 }], n) as any).standardized[0]?.file_date;
  assert.equal(cut('202512_Loan_tape_syscap.csv'), '2025-12-31');
  assert.equal(cut('2025-12 LT.csv'), '2025-12-31');
  assert.equal(cut('251231 - LT.csv'), '2025-12-31');
  assert.equal(cut('200930 - LT.xlsx'), '2020-09-30');
  assert.equal(cut('20251130 LT.csv'), '2025-11-30');
});

test('filas comprimidas: gzip ida y vuelta sin pérdida', async () => {
  const text = JSON.stringify({ _standardized: Array.from({ length: 2000 }, (_, i) => ({ loan_id: String(i), outstanding_balance: i * 1.25, client: 'Ñandú' })) });
  const gz = await gzipText(text);
  assert.ok(gz.size < text.length / 5);
  assert.equal(await gunzipText(gz), text);
});

test('el importador no avisa de un corte falso por nombre AAAAMM', () => {
  const res = importLoanTapeSheets([{ name: 'Hoja1', rows: [['id', 'saldo', 'dias_atraso'], ['1', 100, 0], ['2', 50, 40]] }], '202512_Loan_tape_syscap.csv');
  assert.ok(res.standardized.every(r => r.file_date === '2025-12-31'));
  assert.ok(!res.reconciliation.messages.some(m => /nombre del archivo indica/.test(m)));
});

test('"Null" como texto es dato vacío, y tarjeta de crédito es Consumo', async () => {
  const { classifyLoanProduct } = await import('../src/lib/benchmarkMath');
  const res = importLoanTapeSheets([{ name: 'H', rows: [['Num_contrato', 'Nombre_cliente', 'saldo', 'dias_atraso'], ['1', 'Null', 100, 0], ['2', 'NULL', 50, 40]] }], '202512_Loan_tape_syscap.csv');
  assert.ok(res.standardized.every(r => r.client === null));
  assert.equal(classifyLoanProduct('PF: Consumo Tarjeta Credito'), 'Consumo');
  assert.equal(classifyLoanProduct('Crédito simple PyME'), 'Crédito Simple');
});
