import test from 'node:test';
import assert from 'node:assert/strict';
import ExcelJS from 'exceljs';
import { buildMonitoreo, buildCovenantsCalculados, buildCovenantDataSheet, buildWorkbookBuffer } from '../src/lib/export';
import { evaluateCovenantForStatement } from '../src/lib/financialMetrics';
import type { Covenant_DB, FinancialStatement_DB } from '../src/db';

const covenant = {
  id: 'margen', clientId: 'prueba', name: 'Margen', type: 'financial',
  formula: 'ratio:netIncome/coreBusinessIncome', operator: 'gte', threshold: '0.1',
  description: '', isCustom: true, createdAt: '',
} as Covenant_DB;
function statement(withZero: boolean): FinancialStatement_DB {
  return {
    id: 'corte', clientId: 'prueba', period: 'Dic 2025', periodDate: '2025-12-31',
    uploadDate: '', fileName: '', mappedData: {} as FinancialStatement_DB['mappedData'], extraAccounts: [],
    rawLineItems: [
      { name: 'Ingresos por intereses', value: 100, statementType: 'estado_resultados' },
      ...(withZero ? [{ name: 'Resultado neto', value: 0, statementType: 'estado_resultados' as const }] : []),
    ],
  };
}

test('reporte y pantalla: falta de utilidad no se convierte en cero ni en cumplimiento en Excel', async () => {
  const cut = statement(false);
  assert.equal(evaluateCovenantForStatement(covenant, cut).status, 'sin_dato');
  const sheets = [buildMonitoreo([covenant], [cut]), buildCovenantsCalculados([covenant], [cut])];
  for (const sheet of sheets) {
    const status = sheet.rows.find(row => row[2] === 'Cumple' || row[2] === 'Cumplimiento');
    assert.equal(status?.[5], 'SIN DATO');
    const value = sheet.rows.find(row => row[0] === covenant.name && (row[2] === 'Real' || row[2] !== 'Cumple'));
    assert.equal((value?.[5] as any)?.raw, '=""');
  }
  assert.match(String(sheets[0].rows[1][0]), /1 sin dato/);
  assert.doesNotMatch(String(sheets[0].rows[1][0]), /todos cumplen/);
  const workbook = new ExcelJS.Workbook();
  await workbook.xlsx.load(await buildWorkbookBuffer([...sheets, buildCovenantDataSheet([cut])]));
  for (const sheet of sheets) {
    const row = sheet.rows.findIndex(row => row[2] === 'Cumple' || row[2] === 'Cumplimiento') + 1;
    assert.equal(workbook.getWorksheet(sheet.name)!.getCell(row, 6).value, 'SIN DATO');
  }
});

test('reporte: un cero real conserva la fórmula y puede incumplir un mínimo', () => {
  const cut = statement(true);
  assert.equal(evaluateCovenantForStatement(covenant, cut).status, 'incumple');
  const sheet = buildMonitoreo([covenant], [cut]);
  assert.match(String(sheet.rows[1][0]), /1 en incumplimiento/);
  const status = sheet.rows.find(row => row[2] === 'Cumplimiento');
  assert.match(String(status?.[5]), /^=IFERROR\(IF\(/);
  const data = buildCovenantDataSheet([cut]);
  assert.equal(data.rows.find(row => row[0] === 'netIncome')?.[3], 0);
});

test('resumen Excel: una línea pausada no cuenta como incumplimiento y la falta de datos no cuenta como cumplimiento', () => {
  const cut = statement(true);
  const missing = { ...covenant, id: 'faltante', formula: 'ratio:adjustedOperatingIncome/coreBusinessIncome' };
  const closed = { ...covenant, id: 'cerrada', monitoringPaused: true };
  const summary = String(buildMonitoreo([closed, missing], [cut]).rows[1][0]);
  assert.match(summary, /1 sin monitoreo/);
  assert.match(summary, /1 sin dato/);
  assert.doesNotMatch(summary, /en incumplimiento|todos cumplen/);
});
