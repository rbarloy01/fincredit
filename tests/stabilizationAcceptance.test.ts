import assert from 'node:assert/strict';
import test from 'node:test';
import { evaluateCovenantForStatement, evaluateFormula, getMetric } from '../src/lib/financialMetrics';
import { explainFormula } from '../src/lib/indicatorInsights';
import { createLoanTapeWorkspaceBlock, formatLoanTapeBlockValue, refreshLoanTapeWorkspaceBlock } from '../src/lib/loanTapeWorkspace';

const stmt = (lines: Array<[string, number]> = []) => ({
  id: 'corte', clientId: 'aceptacion', period: 'Dic 2025', periodDate: '2025-12-31', mappedData: {}, extraAccounts: [],
  rawLineItems: lines.map(([name, value]) => ({ name, value, statementType: /activo|pasivo/i.test(name) ? 'balance_general' : 'estado_resultados' })),
}) as any;
const covenant = (formula: string) => ({ id: 'limite', clientId: 'aceptacion', name: 'Indicador', formula, threshold: '1', operator: 'gte', type: 'financial' }) as any;

test('aceptación: un insumo financiero ausente nunca produce valor ni cumplimiento', () => {
  const period = stmt([['Pasivo corriente', 100], ['Ingresos por intereses', 100], ['Ingresos por comisiones', 0]]);
  for (const formula of ['ratio:currentAssets/currentLiabilities', 'ratio:adjustedOperatingIncome/coreBusinessIncome', 'expr:["ref:interestIncome","-","ref:interestExpense"]', 'expr:["ref:account:estado_resultados::Cuenta inexistente","+","num:1"]']) {
    assert.equal(evaluateFormula(formula, period), null, formula);
    assert.equal(evaluateCovenantForStatement(covenant(formula), period).status, 'sin_dato');
    assert.equal(explainFormula(covenant(formula), period).result, null);
  }
  const zero = stmt([['Resultado neto', 0], ['Ingresos por intereses', 100], ['Ingresos por comisiones', 0]]);
  assert.equal(evaluateFormula('ratio:netIncome/coreBusinessIncome', zero), 0);
  assert.equal(evaluateCovenantForStatement(covenant('ratio:netIncome/coreBusinessIncome'), zero).status, 'incumple');
});

test('aceptación: intereses y comisiones son conceptos distintos y no se suman dos veces', () => {
  const interest = stmt([['Ingresos por intereses', 100]]);
  assert.equal(getMetric(interest, 'interestIncome'), 100);
  assert.equal(getMetric(interest, 'feeIncome'), null);
  assert.equal(getMetric(interest, 'coreBusinessIncome'), 100);
  const fees = stmt([['Ingresos por comisiones', 20]]);
  assert.equal(getMetric(fees, 'feeIncome'), 20);
  assert.equal(getMetric(fees, 'interestIncome'), null);
  assert.equal(getMetric(fees, 'coreBusinessIncome'), 20);
});

const loan = (days_overdue: number | null, balance = 100, date = '2026-01-31') => ({ loan_id: `id-${days_overdue}`, client: 'Cliente', days_overdue, outstanding_balance: balance, file_date: date, loan_status: 'ACTIVO', source_granularity: 'loan' }) as any;

test('aceptación: workspace, tablas y tendencias distinguen mora cero de información ausente', () => {
  for (const rows of [[loan(null)], [loan(0, 0)], [{ ...loan(0), source_granularity: 'product_summary' }], [loan(0, 79), loan(null, 21)]]) {
    const summary = createLoanTapeWorkspaceBlock('Resumen ejecutivo', rows, null);
    for (const label of ['Con atraso >0 días', 'Cartera vencida', 'Puntaje de riesgo']) {
      const kpi = summary.data.find(item => item.label === label)!;
      assert.equal(kpi.value, null, label);
      assert.equal(formatLoanTapeBlockValue(kpi.value, kpi.format), 'N/D');
    }
    const trend = createLoanTapeWorkspaceBlock('Evolución por periodo', rows, null);
    assert.equal(trend.data[0].overduePct, null);
    assert.equal(trend.data[0].severePct, null);
  }
  const valid = createLoanTapeWorkspaceBlock('Resumen ejecutivo', [loan(0)], null);
  assert.equal(valid.data.find(item => item.label === 'Cartera vencida')!.value, 0);
  assert.equal(formatLoanTapeBlockValue(0, 'pct'), '0.00%');
  const trend = createLoanTapeWorkspaceBlock('Evolución', [loan(null), loan(180, 100, '2026-02-28')], null);
  assert.equal(trend.data[0].severePct, null);
  assert.equal(trend.data[1].severePct, 1);
});

test('aceptación: los bloques guardados se recalculan sin perder su identidad o tipo elegido', () => {
  const old = createLoanTapeWorkspaceBlock('Resumen ejecutivo', [loan(0)], null);
  const current = refreshLoanTapeWorkspaceBlock({ ...old, type: 'table' }, [loan(null)], null);
  assert.equal(current.id, old.id);
  assert.equal(current.createdAt, old.createdAt);
  assert.equal(current.type, 'table');
  assert.equal(current.data.find(item => item.label === 'Cartera vencida')!.value, null);
  assert.equal(old.data.find(item => item.label === 'Cartera vencida')!.value, 0);
});
