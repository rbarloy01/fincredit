import assert from 'node:assert/strict';
import test from 'node:test';
import type { FinancialStatement_DB } from '../src/db/index';
import type { Covenant_DB } from '../src/db/index';
import { evaluateCovenantForStatement, standardRatios } from '../src/lib/financialMetrics';

// Finmarv may-26: capital contable negativo y pérdida acumulada.
const stmt = (equity: number, netIncome: number): FinancialStatement_DB => ({
  id: 'f', clientId: 'finmarv', period: '31 de diciembre de 2025', periodDate: '2025-12-31', fileName: '', mappedData: {},
  rawLineItems: [
    { name: 'Préstamos bancarios', value: 20_000_000, statementType: 'balance_general', role: 'detail', parent: 'Total pasivo' },
    { name: 'Total pasivo', value: 20_000_000 - equity + 23_700_000 - 20_000_000, statementType: 'balance_general', role: 'subtotal', parent: '' },
    { name: 'Total activo', value: 23_700_000, statementType: 'balance_general', role: 'total', parent: '' },
    { name: 'Total capital contable', value: equity, statementType: 'balance_general', role: 'subtotal', parent: '' },
    { name: 'Ingresos por intereses', value: 2_796_004, statementType: 'estado_resultados', role: 'detail', parent: 'Resultado neto' },
    { name: 'Resultado neto', value: netIncome, statementType: 'estado_resultados', role: 'total', parent: '' },
  ],
} as unknown as FinancialStatement_DB);

const ratio = (s: FinancialStatement_DB, key: string) => standardRatios(s).find(r => r.key === key)!;

test('con capital negativo, ROE y cocientes sobre capital salen NM · capital negativo (no sin dato)', () => {
  const s = stmt(-12_410_649, -3_527_005);
  for (const key of ['roe', 'debt_equity', 'past_due_to_equity']) {
    assert.equal(ratio(s, key).value, null, key);
    assert.equal(ratio(s, key).notMeaningful, 'capital_negativo', key);
    assert.ok(ratio(s, key).formula.includes('NM · capital negativo'), key);
  }
  // El dato no falta: no aparece como insumo faltante.
  assert.deepEqual(ratio(s, 'roe').missing, []);
  // Con el capital en el numerador el valor negativo sí se lee y se muestra.
  assert.ok((ratio(s, 'capitalization').value as number) < 0);
  assert.equal(ratio(s, 'capitalization').notMeaningful, undefined);
  // El margen neto sí refleja la pérdida.
  assert.ok((ratio(s, 'ifnb_net_margin').value as number) < 0);
});

test('con capital positivo, el ROE se calcula normal', () => {
  const s = stmt(10_000_000, 1_000_000);
  assert.ok(Math.abs((ratio(s, 'roe').value as number) - 0.1) < 1e-9);
  assert.ok(!ratio(s, 'roe').formula.includes('NM'));
  assert.equal(ratio(s, 'roe').notMeaningful, undefined);
});

const cov = (formula: string, operator: Covenant_DB['operator'], threshold: string) =>
  ({ id: 'c', clientId: 'finmarv', name: 'x', type: 'financial', formula, operator, threshold, description: '', isCustom: true, createdAt: '' } as Covenant_DB);

test('covenant con umbral que divide entre capital negativo INCUMPLE (antes −2.9x ≤ 3x salía cumple)', () => {
  const neg = stmt(-12_410_649, -3_527_005);
  for (const f of ['ratio:totalDebt/equity', 'expr:["ref:totalDebt","/","ref:equity"]']) {
    const r = evaluateCovenantForStatement(cov(f, 'lte', '3'), neg);
    assert.equal(r.status, 'incumple', f);
    assert.equal(r.notMeaningful, 'capital_negativo', f);
    assert.equal(r.value, null, f);
  }
  // Sin umbral: solo se señala NM, sin incumplimiento.
  const free = evaluateCovenantForStatement(cov('ratio:totalDebt/equity', 'none', ''), neg);
  assert.equal(free.notMeaningful, 'capital_negativo');
  assert.notEqual(free.status, 'incumple');
  // Capital en el numerador: se evalúa normal con su valor negativo.
  const icap = evaluateCovenantForStatement(cov('ratio:equity/totalAssets', 'gte', '0.15'), neg);
  assert.equal(icap.notMeaningful, undefined);
  assert.equal(icap.status, 'incumple');
  assert.ok((icap.value as number) < 0);
  // Capital positivo: sin cambios.
  const healthy = { ...stmt(10_000_000, 1_000_000), rawLineItems: [
    { name: 'Préstamos bancarios', value: 20_000_000, statementType: 'balance_general', role: 'detail', parent: 'Total pasivo' },
    { name: 'Total pasivo', value: 30_000_000, statementType: 'balance_general', role: 'subtotal', parent: '' },
    { name: 'Total activo', value: 40_000_000, statementType: 'balance_general', role: 'total', parent: '' },
    { name: 'Total capital contable', value: 10_000_000, statementType: 'balance_general', role: 'subtotal', parent: '' },
  ] } as unknown as FinancialStatement_DB;
  const pos = evaluateCovenantForStatement(cov('ratio:totalDebt/equity', 'lte', '3'), healthy);
  assert.equal(pos.value, 2);
  assert.equal(pos.notMeaningful, undefined);
  assert.equal(pos.status, 'cumple');
});
