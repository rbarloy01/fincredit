import assert from 'node:assert/strict';
import test from 'node:test';
import { buildFriendlyStatementSheets } from '../src/lib/export';

const item = (name: string, value: number, parent: string | null, role = 'detail', statementType = 'balance_general') => ({ name, value, parent, role, statementType });
const stmt = (periodDate: string, items: any[]) => ({ id: periodDate, clientId: 'c', period: periodDate, periodDate, fileName: 'x', uploadDate: '', rawLineItems: items, mappedData: {}, extraAccounts: [] }) as any;

test('estados amigables: subtotales = SUM, cuadre al pie y la cifra que no cuadra queda literal', () => {
  const s1 = stmt('2026-06-30', [
    item('Efectivo', 10, 'Total activo'), item('Cartera', 90, 'Total activo'), item('Total activo', 100, null, 'total'),
    item('Deuda', 60, 'Total pasivo'), item('Total pasivo', 60, null, 'total'),
    item('Capital social', 40, 'Total capital contable'), item('Total capital contable', 40, null, 'total'),
  ]);
  const s2 = stmt('2026-07-31', [
    item('Efectivo', 20, 'Total activo'), item('Cartera', 90, 'Total activo'), item('Total activo', 125_000, null, 'total'),   // no cuadra
    item('Deuda', 70, 'Total pasivo'), item('Total pasivo', 70, null, 'total'),
    item('Capital social', 40, 'Total capital contable'), item('Total capital contable', 40, null, 'total'),
  ]);
  const sheets = buildFriendlyStatementSheets([s1, s2], 'Demo')!;
  assert.deepEqual(sheets.map(s => s.name), ['Balance General', 'Análisis vertical', 'Variación']);
  const bg = sheets[0];
  const totalRow = bg.rows.find(r => String(r[0]).trim() === 'Total activo')!;
  assert.equal(totalRow[1], '=SUM(B5,B6)');          // jun: cuadra → fórmula
  assert.equal(totalRow[2], 125_000);                 // jul: no cuadra → cifra reportada (en ámbar)
  assert.match(String(bg.rows[1][0]), /no cuadran/);
  assert.ok(bg.rows.some(r => r[0] === 'Activo − (Pasivo + Capital)'));
});
