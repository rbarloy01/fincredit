import assert from 'node:assert/strict';
import test from 'node:test';
import type { Covenant_DB, FinancialStatement_DB } from '../src/db/index';
import { evaluateCovenantForStatement, getMetric } from '../src/lib/financialMetrics';

type Line = [name: string, value: number, statementType: string, parent?: string];
const stmt = (lines: Line[]): FinancialStatement_DB => ({
  id: `s${Math.random()}`, clientId: 'c', period: 'sep-26', periodDate: '2026-09-30', fileName: '', mappedData: {},
  rawLineItems: lines.map(([name, value, statementType, parent]) => ({ name, value, statementType, role: 'detail', parent: parent || '' })),
} as unknown as FinancialStatement_DB);

test('Ideaconv: sin renglón de cartera neta, la cartera neta es cartera − estimación (no la bruta)', () => {
  const s = stmt([
    ['Cartera vigente', 214_602_412, 'balance_general', 'Total cartera de crédito'],
    ['Cartera vencida (extrajudicial)', 11_159_818, 'balance_general', 'Total cartera de crédito'],
    ['Total cartera de crédito', 225_762_230, 'balance_general', 'Activo circulante'],
    ['Estimación preventiva para riesgos crediticios', -63_656_981, 'balance_general', 'Activo circulante'],
  ]);
  assert.equal(getMetric(s, 'netPortfolio'), 162_105_249);
});

test('6K: préstamo bancario bajo "Pasivo a largo plazo" es fondeo de largo plazo, no de corto', () => {
  const s = stmt([
    ['Acreedores diversos', 132_036_950, 'balance_general', 'Pasivo a corto plazo (suma)'],
    ['Pasivo a corto plazo (suma)', 234_939_314, 'balance_general', 'Total pasivo'],
    ['Préstamos bancarios (créditos bancarios)', 3_607_293, 'balance_general', 'Pasivo a largo plazo (suma)'],
    ['Pasivo a largo plazo (suma)', 237_964_271, 'balance_general', 'Total pasivo'],
  ]);
  assert.equal(getMetric(s, 'banksFundsShortTerm'), null);
  assert.equal(getMetric(s, 'banksFundsLongTerm'), 3_607_293);
});

test('Fisurja: sin "Resultado de la operación", EBITDA no toma el gasto de operación ni la utilidad neta', () => {
  const s = stmt([
    ['Margen financiero ajustado por riesgos crediticios', 25_418_463, 'estado_resultados', 'Resultado antes de impuestos a la utilidad'],
    ['Gastos de operación', -25_344_536, 'estado_resultados', 'Resultado antes de impuestos a la utilidad'],
    ['Resultado antes de impuestos a la utilidad', 73_926, 'estado_resultados', 'Utilidad o (pérdida) neta'],
    ['Impuestos a la utilidad', -813_992, 'estado_resultados', 'Total impuestos'],
    ['Utilidad o (pérdida) neta', -740_066, 'estado_resultados'],
  ]);
  assert.equal(getMetric(s, 'ebitda'), 73_926);
  assert.equal(getMetric(s, 'adjustedOperatingIncome'), 73_926);
});

test('con partidas no operativas, el resultado antes de impuestos no sustituye al de operación', () => {
  const s = stmt([
    ['Gastos de operación', -10, 'estado_resultados'],
    ['Otros productos', 5, 'estado_resultados'],
    ['Resultado antes de impuestos', 100, 'estado_resultados'],
  ]);
  assert.equal(getMetric(s, 'adjustedOperatingIncome'), null);
});

test('Sotiderc: capital ajustado con cuentas que da ≤ 0 marca NM · capital negativo e incumple', () => {
  const s = stmt([
    ['Total pasivo', 300_000_000, 'balance_general'],
    ['Total capital contable', 40_000_000, 'balance_general'],
    ['Cuentas por cobrar', 200_000_000, 'balance_general'],
  ]);
  const cov = { id: 'k', name: 'Apalancamiento', type: 'financial', operator: 'lte', threshold: 8.5,
    formula: 'expr:' + JSON.stringify(['ref:account:balance_general::Total pasivo', '/', '(', 'ref:account:balance_general::Total capital contable', '-', 'num:0.3', '*', 'ref:account:balance_general::Cuentas por cobrar', ')']) } as unknown as Covenant_DB;
  const r = evaluateCovenantForStatement(cov, s, [s]);
  assert.equal(r.notMeaningful, 'capital_negativo');
  assert.equal(r.status, 'incumple');
  // Con capital ajustado positivo se calcula normal.
  const ok = stmt([['Total pasivo', 300_000_000, 'balance_general'], ['Total capital contable', 100_000_000, 'balance_general'], ['Cuentas por cobrar', 100_000_000, 'balance_general']]);
  const r2 = evaluateCovenantForStatement(cov, ok, [ok]);
  assert.equal(r2.notMeaningful, undefined);
  assert.ok(Math.abs((r2.value as number) - 300 / 70) < 1e-9);
});

test('margen financiero ajustado: margen − estimación del ER cuando no hay renglón ajustado (Factor Cargo)', () => {
  const s = stmt([
    ['Ingresos por intereses', 2_286_815.34, 'estado_resultados', 'Margen financiero'],
    ['Gastos por intereses', -1_362_805.82, 'estado_resultados', 'Margen financiero'],
    ['Margen financiero', 924_009.52, 'estado_resultados', 'Resultado de la operación'],
    ['Utilidad antes de costo de riesgo e impuestos', 447_569.98, 'estado_resultados', 'Resultado neto'],
    ['Estimación preventiva para riesgos crediticios (costo de riesgo)', -107_480.32, 'estado_resultados', 'Resultado neto'],
  ]);
  assert.ok(Math.abs((getMetric(s, 'adjustedFinancialMargin') as number) - 816_529.2) < 0.01);
});

test('margen financiero ajustado: sin renglón de estimación no se sustituye por el margen sin ajustar', () => {
  const s = stmt([
    ['Ingresos por intereses', 100, 'estado_resultados', 'Margen financiero'],
    ['Gastos por intereses', -40, 'estado_resultados', 'Margen financiero'],
    ['Margen financiero', 60, 'estado_resultados'],
  ]);
  assert.equal(getMetric(s, 'adjustedFinancialMargin'), null);
});

test('margen financiero ajustado: "Resultado financiero ajustado por riesgos crediticios" (Sotiderc)', () => {
  const s = stmt([['Resultado financiero ajustado por riesgos crediticios', 3_329_042, 'estado_resultados']]);
  assert.equal(getMetric(s, 'adjustedFinancialMargin'), 3_329_042);
});
