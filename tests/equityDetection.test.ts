import assert from 'node:assert/strict';
import test from 'node:test';
import type { FinancialStatement_DB } from '../src/db/index';
import { getMetric } from '../src/lib/financialMetrics';
import { classifyLoanProduct } from '../src/lib/benchmarkMath';

let n = 0;
const stmt = (items: Array<[string, string, number]>): FinancialStatement_DB => ({
  id: `eq-${++n}`, clientId: `eq-client-${n}`, period: 'Dic 2024', periodDate: '2024-12-31', mappedData: {},
  rawLineItems: items.map(([statementType, name, value]) => ({ statementType, name, value })),
}) as unknown as FinancialStatement_DB;

test('el tipo "Balance General" escrito se lee como balance', () => {
  const s = stmt([['Balance General', 'TOTAL ACTIVO', 182], ['Balance General', 'TOTAL PASIVO', 167], ['Balance General', 'TOTAL CAPITAL CONTABLE', 15]]);
  assert.equal(getMetric(s, 'equity'), 15);
  assert.equal(getMetric(s, 'totalAssets'), 182);
});

test('totales de capital distintos: manda el que cuadra con activo − pasivo', () => {
  const s = stmt([['balance_general', 'Total Activo', 235449726.15], ['balance_general', 'Total Pasivo', 201557283.83], ['balance_general', 'Total Capital', 33533094.22], ['balance_general', 'SUMA DEL CAPITAL', 33892442.32], ['balance_general', 'SUMA DEL PASIVO Y CAPITAL', 235449726.15]]);
  assert.ok(Math.abs((getMetric(s, 'equity') as number) - 33892442.32) < 0.01);
});

test('sin renglón de capital: activo total − pasivo total; nunca con "pasivo y capital"', () => {
  assert.equal(getMetric(stmt([['balance_general', 'Total activo', 576], ['balance_general', 'Total pasivo', 660]]), 'equity'), -84);
  assert.equal(getMetric(stmt([['balance_general', 'TOTAL ACTIVO', 157], ['balance_general', 'TOTAL PASIVO Y CAPITAL CONTABLE', 157]]), 'equity'), null);
});

test('microcrédito: banca comunal e individual de microfinanzas', () => {
  assert.equal(classifyLoanProduct('PROMUJER3 BC'), 'Microcrédito');
  assert.equal(classifyLoanProduct('INDIVIDUAL PLATA'), 'Microcrédito');
  assert.equal(classifyLoanProduct('CREDITO SIMPLE'), 'Crédito Simple');
});
