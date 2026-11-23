import test from 'node:test';
import assert from 'node:assert/strict';
import { consolidateStatementVersions } from '../src/lib/statementVersions';
import type { FinancialStatement_DB } from '../src/db';
function statement(id: string, uploadDate: string, items: [string, number, string][], mappedData = {}): FinancialStatement_DB {
  return { id, uploadDate, clientId: 'client', period: 'Acumulado 2026', periodDate: '2026-07-31', fileName: `${id}.pdf`, rawLineItems: items.map(([name, value, statementType]) => ({ name, value, statementType: statementType as any })), mappedData, extraAccounts: [] } as FinancialStatement_DB;
}
test('same-period uploads are versions: unequal values are never added and old names stay removed', () => {
  const old = statement('old', '2026-01-01', [['Old revenue', 100, 'estado_resultados'], ['Removed account', 20, 'estado_resultados']], { revenue: 100 });
  const revised = statement('new', '2026-01-02', [['Revenue', 80, 'estado_resultados']], { revenue: 80 });
  for (const rows of [[old, revised], [revised, old]]) {
    const [result] = consolidateStatementVersions(rows);
    assert.equal(result.id, 'new');
    assert.deepEqual(result.rawLineItems, revised.rawLineItems);
    assert.equal(result.mappedData.revenue, 80);
  }
});
test('separate statement types complement each other without adding their mapped summaries', () => {
  const bg = statement('bg', '2026-01-01', [['Assets', 200, 'balance_general']], { totalAssets: 200, revenue: 0 });
  const er = statement('er', '2026-01-02', [['Revenue', 50, 'estado_resultados']], { totalAssets: 0, revenue: 50 });
  const [result] = consolidateStatementVersions([bg, er]);
  assert.equal(result.rawLineItems.length, 2);
  assert.equal(result.mappedData.totalAssets, 200);
  assert.equal(result.mappedData.revenue, 50);
});
test('equal repeated imports are not counted twice; zero and negative corrected values survive', () => {
  const old = statement('old', '2026-01-01', [['Net result', 100, 'estado_resultados']], { netIncome: 100 });
  for (const value of [0, -50]) {
    const corrected = statement('new', '2026-01-02', [['Net result', value, 'estado_resultados']], { netIncome: value });
    const [result] = consolidateStatementVersions([old, corrected, { ...corrected, id: 'duplicate' }]);
    assert.equal(result.rawLineItems.length, 1);
    assert.equal(result.rawLineItems[0].value, value);
    assert.equal(result.mappedData.netIncome, value);
  }
});
test('different clients and periods remain separate and source objects are not changed', () => {
  const a = statement('a', '', [['Revenue', 50, 'estado_resultados']]);
  const before = JSON.stringify(a);
  assert.equal(consolidateStatementVersions([a, { ...a, clientId: 'other' }, { ...a, periodDate: '2026-06-30' }]).length, 3);
  assert.equal(JSON.stringify(a), before);
});

import { replaceStatementTypes } from '../src/lib/statementVersions';
test('re-extraction replaces the full revised section, retaining complementary documents and removing renamed accounts', () => {
  const existing = [{ statementType: 'balance_general', name: 'Assets', value: 200 }, { statementType: 'estado_resultados', name: 'Old revenue', value: 100 }];
  const incoming = [{ statementType: 'estado_resultados', name: 'Revenue', value: 80 }];
  const result = replaceStatementTypes(existing, incoming);
  assert.deepEqual(result, [existing[0], incoming[0]]);
  assert.deepEqual(replaceStatementTypes(result, incoming), result);
});
