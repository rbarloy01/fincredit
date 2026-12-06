import assert from 'node:assert/strict';
import test from 'node:test';
import type { Covenant_DB, FinancialStatement_DB } from '../src/db/index';
import { evaluateCovenantForStatement, explainMetric, getMetric, standardRatios } from '../src/lib/financialMetrics';
import { setAccountFeedbackCache } from '../src/lib/accountFeedback';

type Line = [name: string, value: number, statementType: string, parent?: string];
const stmt = (lines: Line[], clientId = 'c'): FinancialStatement_DB => ({
  id: `s${Math.random()}`, clientId, period: 'dic-25', periodDate: '2025-12-31', fileName: '', mappedData: {},
  rawLineItems: lines.map(([name, value, statementType, parent]) => ({ name, value, statementType, role: 'detail', parent: parent || '' })),
} as unknown as FinancialStatement_DB);

test('Finerik: ingresos core suman arrendamiento puro + financiero y comisiones cobradas (margen ≤ 100%)', () => {
  const s = stmt([
    ['Ingresos arrendamiento puro', 9_716_065, 'estado_resultados', 'Total ingresos'],
    ['Comisión arrendamiento puro', 564_318, 'estado_resultados', 'Total ingresos'],
    ['Ingresos arrendamiento financiero', 1_171_406, 'estado_resultados', 'Total ingresos'],
    ['Ingresos por intereses', 1_802_706, 'estado_resultados', 'Total ingresos'],
    ['Comisión apertura crédito', 389_731, 'estado_resultados', 'Total ingresos'],
    ['Ingresos venta activo fijo', 3_135_792, 'estado_resultados', 'Total ingresos'],
    ['Total ingresos', 16_779_018, 'estado_resultados', 'Margen financiero'],
    ['Comisiones pagadas', -287_912, 'estado_resultados', 'Total egresos'],
    ['Margen financiero', 3_567_798, 'estado_resultados', 'Margen financiero ajustado por riesgos crediticios'],
    ['Estimación preventiva para riesgos crediticios', 0, 'estado_resultados', 'Margen financiero ajustado por riesgos crediticios'],
    ['Margen financiero ajustado por riesgos crediticios', 3_567_798, 'estado_resultados'],
  ]);
  assert.equal(getMetric(s, 'coreBusinessIncome'), 1_802_706 + 564_318 + 389_731 + 9_716_065 + 1_171_406);
  const margin = standardRatios(s).find(r => r.key === 'ifnb_financial_margin')!;
  assert.ok(margin.value! > 0 && margin.value! < 1);
  assert.equal(margin.warning, undefined);
});

test('Peón: varios renglones "Ingresos por intereses …" se suman; los bancarios no', () => {
  const s = stmt([
    ['Ingresos por intereses de arrendamiento capitalizable', 42_783_175, 'estado_resultados', 'Total ingresos de operación'],
    ['Ingresos por intereses de crédito', 3_533_294, 'estado_resultados', 'Total ingresos de operación'],
    ['Ingresos por intereses bancarios', 460_532, 'estado_resultados', 'Total ingresos de operación'],
  ]);
  assert.equal(getMetric(s, 'interestIncome'), 46_316_469);
});

test('Comercial: "Intereses a favor" pequeños frente a ventas no son ingresos por intereses del negocio', () => {
  const s = stmt([
    ['VENTAS', 313_742_108, 'estado_resultados'],
    ['INTERESES A FAVOR', 78_495, 'estado_resultados'],
    ['INTERESES A CARGO', 1_018_201, 'estado_resultados'],
  ]);
  assert.equal(getMetric(s, 'interestIncome'), null);
});

test('Astro Capital: el gasto financiero nunca toma intereses moratorios (ingreso)', () => {
  const s = stmt([
    ['Costo integral de financiamiento', -1_171_943.82, 'estado_resultados', 'Utilidad neta'],
    ['Intereses moratorios', 10_528, 'estado_resultados', 'Utilidad neta'],
    ['Intereses de inversión', 15_077.2, 'estado_resultados', 'Utilidad neta'],
  ]);
  assert.notEqual(getMetric(s, 'interestExpense'), 10_528);
});

test('Astro Capital: sin renglón total, la cartera es la suma de etapas 1 + 2 + 3', () => {
  const s = stmt([
    ['Cartera etapa 1 - vigente', 225_706_856, 'balance_general', 'Total activo'],
    ['Cartera etapa 2 - vigente en observación', 1_634_044, 'balance_general', 'Total activo'],
    ['Cartera etapa 3 - vencida', 2_861_759, 'balance_general', 'Total activo'],
  ]);
  assert.equal(getMetric(s, 'loanPortfolio'), 230_202_659);
});

test('Pro Mujer: "Estimación de pérdidas crediticias esperadas" es la estimación preventiva', () => {
  const s = stmt([
    ['Cartera de crédito', 50_000_000, 'balance_general', 'Total activo'],
    ['Estimación de pérdidas crediticias esperadas', -2_588_223, 'balance_general', 'Total activo'],
  ]);
  assert.equal(getMetric(s, 'loanLossReserves'), 2_588_223);
});

test('Corrección de cuentas: un renglón del ER con el mismo nombre no se suma a una métrica de balance', () => {
  setAccountFeedbackCache('pm', { loanLossReserves: ['estimacion de perdidas crediticias esperadas'] });
  const s = stmt([
    ['Estimación de pérdidas crediticias esperadas', -3_499_727, 'balance_general', 'Total activo'],
    ['Estimación de pérdidas crediticias esperadas', -14_706_259, 'estado_resultados', 'Margen'],
  ], 'pm');
  assert.equal(getMetric(s, 'loanLossReserves'), 3_499_727);
  assert.match(explainMetric(s, 'loanLossReserves') || '', /cuentas elegidas por el analista/);
});

test('Trazabilidad: cada indicador dice de qué renglón sale cada insumo', () => {
  const s = stmt([
    ['Cartera vigente', 90_000_000, 'balance_general', 'Total cartera de crédito'],
    ['Cartera vencida', 10_000_000, 'balance_general', 'Total cartera de crédito'],
    ['Total cartera de crédito', 100_000_000, 'balance_general', 'Total activo'],
  ]);
  const imor = standardRatios(s).find(r => r.key === 'past_due_portfolio')!;
  assert.equal(imor.value, 0.1);
  assert.deepEqual(imor.sources, [
    'Cartera vencida = 10.00 M · renglón «Cartera vencida» (balance)',
    'Cartera administrada = 100.00 M · renglón «Total cartera de crédito» (balance)',
  ]);
});

test('Regla lógica: costo de fondeo imposible (deuda detectada incompleta) se marca para revisar', () => {
  const s = stmt([
    ['Préstamos bancarios (créditos bancarios)', 3_607_293, 'balance_general', 'Pasivo a largo plazo (suma)'],
    ['Total pasivo', 472_903_585, 'balance_general'],
    ['Intereses devengados a cargo (gastos por intereses)', -10_204_424, 'estado_resultados'],
  ]);
  const fc = standardRatios(s).find(r => r.key === 'funding_cost')!;
  assert.ok(fc.value! > 0.6);
  assert.match(fc.warning || '', /⚠ revisar: .*deuda con costo detectada parece incompleta/);
});

test('Covenant (bancos corto + largo plazo) / activo: con solo largo plazo, corto plazo = 0 (no sin dato)', () => {
  const s = stmt([
    ['Préstamos bancarios (créditos bancarios)', 3_607_293, 'balance_general', 'Pasivo a largo plazo (suma)'],
    ['Pasivo a largo plazo (suma)', 237_964_271, 'balance_general', 'Total pasivo'],
    ['Total activo', 787_468_898, 'balance_general'],
  ]);
  const cov = { id: 'k', name: 'Apalancamiento', type: 'financial', operator: 'lte', threshold: 0.5,
    formula: 'expr:' + JSON.stringify(['(', 'ref:banksFundsShortTerm', '+', 'ref:banksFundsLongTerm', ')', '/', 'ref:totalAssets']) } as unknown as Covenant_DB;
  const e = evaluateCovenantForStatement(cov, s, [s]);
  assert.ok(Math.abs((e.value as number) - 3_607_293 / 787_468_898) < 1e-9);
});
