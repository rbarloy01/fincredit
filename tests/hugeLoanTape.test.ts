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

test('min/max y agrupación aguantan cientos de miles de valores', async () => {
  const { minOf, maxOf } = await import('../src/lib/safeMath');
  const big = Array.from({ length: 300_000 }, (_, i) => i + 1);
  assert.equal(minOf(big), 1);
  assert.equal(maxOf(big), 300_000);
  assert.equal(minOf([]), Infinity);
  const { tapePortfolioPoints } = await import('../src/lib/tapePortfolio');
  const rows = Array.from({ length: 60_000 }, (_, i) => ({ loan_id: String(i), client: null, outstanding_balance: 10, days_overdue: i % 120, file_date: '2025-12-31', loan_status: 'Vigente' })) as any[];
  const started = Date.now();
  const pts = tapePortfolioPoints(rows, '202512_Loan_tape.csv', []);
  assert.equal(pts.length, 1);
  assert.ok(Date.now() - started < 5000);
});

test('sin nombre de cliente la concentración queda N/D, no 100%', async () => {
  const { buildCockpitData } = await import('../src/lib/loanTapeCockpit');
  const rows = Array.from({ length: 50 }, (_, i) => ({ loan_id: String(i), client: null, outstanding_balance: 100, days_overdue: 0, file_date: '2025-12-31' }));
  const tape: any = { id: 't', clientId: 'c', fileName: '202512_tape.csv', uploadDate: '2026-01-05', extractedData: { _standardized: rows } };
  const point = buildCockpitData([tape]).series.at(-1)!;
  assert.equal(point.noClients, true);
});

test('nombre de cliente todo en "Null" → usa id_cliente, nunca Tipo_cliente', async () => {
  const { standardizeLoanTape } = await import('../src/lib/loanTapeAnalytics');
  const rows = Array.from({ length: 30 }, (_, i) => ({ id_cliente: String(1000 + i), Nombre_cliente: 'Null', RFC_cliente: 'Null', Tipo_cliente: i % 2 ? 'PF' : 'PM', saldo_principal: 100 + i, dias_atraso: 0 }));
  const { standardized, mappingReport } = standardizeLoanTape(rows, '202512_tape.csv');
  assert.equal(mappingReport.find(m => m.target_term === 'client')?.source_header, 'id_cliente');
  assert.equal(standardized[3].client, '1003');
});
