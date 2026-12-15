import assert from 'node:assert/strict';
import test from 'node:test';
import type { Covenant_DB, FinancialStatement_DB } from '../src/db/index';
import { evaluateCovenantForStatement, evaluateFormula, formulaLabel, monthlyFlowValue } from '../src/lib/financialMetrics';
import { explainFormula } from '../src/lib/indicatorInsights';

const NET = 'account:estado_resultados::Resultado neto';
const INV = 'account:balance_general::Inversiones en instrumentos financieros (neto)';

// Red Girasol 2026: estado de resultados acumulado enero→mes.
const stmt = (date: string, netIncome: number, investments: number, revenue: number): FinancialStatement_DB => ({
  id: date, clientId: 'rg', period: date, periodDate: date, fileName: `${date}.pdf`, mappedData: {},
  rawLineItems: [
    { name: 'Ingresos por intereses', value: revenue, statementType: 'estado_resultados', role: 'detail', parent: 'Resultado neto' },
    { name: 'Resultado neto', value: netIncome, statementType: 'estado_resultados', role: 'total', parent: '' },
    { name: 'Inversiones en instrumentos financieros (neto)', value: investments, statementType: 'balance_general', role: 'subtotal', parent: 'Total activo' },
  ],
} as unknown as FinancialStatement_DB);

const series = [
  stmt('2026-01-31', -1_454_000, 57_689_000, 713_000),
  stmt('2026-02-28', -2_373_000, 55_732_000, 1_437_000),
  stmt('2026-03-31', -3_951_000, 54_644_000, 2_014_000),
  stmt('2026-07-31', -6_972_000, 48_424_000, 4_383_000),
  stmt('2026-08-31', -7_863_000, 45_569_000, 5_043_000),
  stmt('2026-09-30', -7_760_000, 44_378_000, 5_599_000),
];
const at = (date: string) => series.find(s => s.periodDate === date)!;
const monthlyIndex = `expr:${JSON.stringify([`ref:month:${NET}`, '/', `ref:${INV}`])}`;

test('flujo del mes: acumulado del corte menos el del mes anterior; enero es su propio acumulado', () => {
  assert.equal(monthlyFlowValue(at('2026-01-31'), series, NET), -1_454_000);
  assert.equal(monthlyFlowValue(at('2026-02-28'), series, NET), -919_000);
  assert.equal(monthlyFlowValue(at('2026-09-30'), series, NET), 103_000);
  // Falta junio: julio no se prorratea ni se inventa.
  assert.equal(monthlyFlowValue(at('2026-07-31'), series, NET), null);
  // Sin la serie del cliente tampoco hay mes anterior.
  assert.equal(monthlyFlowValue(at('2026-09-30'), [], NET), null);
});

test('índice de rentabilidad mensual = resultado del mes / inversiones en instrumentos financieros (neto)', () => {
  assert.ok(Math.abs(evaluateFormula(monthlyIndex, at('2026-09-30'), series)! - 103_000 / 44_378_000) < 1e-12);
  assert.ok(Math.abs(evaluateFormula(monthlyIndex, at('2026-08-31'), series)! - -891_000 / 45_569_000) < 1e-12);
  assert.equal(evaluateFormula(monthlyIndex, at('2026-07-31'), series), null);
  const cov = { id: 'c', clientId: 'rg', name: 'Índice de Rentabilidad', type: 'financial', formula: monthlyIndex, operator: 'gte', threshold: '-0.035', description: 'Unidad de medición: %', isCustom: true, createdAt: '' } as Covenant_DB;
  // 0.23% contra un mínimo de −3.5%: 3.73 pp de holgura, menos de los 5 pp de alerta por omisión (regla 2026-12-15).
  assert.equal(evaluateCovenantForStatement(cov, at('2026-09-30'), series).status, 'alerta');
  assert.equal(evaluateCovenantForStatement({ ...cov, formulaByPeriod: { __finmonitor_alert_margin__: '0.01' } }, at('2026-09-30'), series).status, 'cumple');
  assert.equal(evaluateCovenantForStatement(cov, at('2026-07-31'), series).status, 'sin_dato');
});

test('la fórmula se lee "(del mes)" y el mapa de fórmulas explica el cálculo', () => {
  const labels = { [NET]: 'Resultado neto', [INV]: 'Inversiones en instrumentos financieros (neto)' };
  assert.equal(formulaLabel(monthlyIndex, labels), 'Resultado neto (del mes) / Inversiones en instrumentos financieros (neto)');
  const explained = explainFormula({ formula: monthlyIndex, operator: 'gte', threshold: '-0.035', name: 'Índice de Rentabilidad' }, at('2026-09-30'), labels, series);
  assert.equal(explained.inputs.find(i => i.ref === `month:${NET}`)?.value, 103_000);
  assert.deepEqual(explained.missing, []);
  assert.ok(explained.notes.some(n => n.includes('flujo del mes')));
});
