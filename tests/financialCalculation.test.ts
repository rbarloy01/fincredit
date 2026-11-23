import assert from 'node:assert/strict';
import test from 'node:test';
import { financialCalculationValue, withFinancialCalculation } from '../src/lib/financialCalculation';
import { getMetric, standardRatios } from '../src/lib/financialMetrics';
import { setAccountFeedbackCache } from '../src/lib/accountFeedback';

test('un reporte reutiliza cada métrica por estado sin mezclar clientes, cero o ausencia', () => {
  const a = {}, b = {};
  let calls = 0;
  withFinancialCalculation(() => {
    for (let i = 0; i < 100; i++) {
      assert.equal(financialCalculationValue(a, 'saldo', () => { calls++; return 0; }), 0);
      assert.equal(financialCalculationValue(b, 'saldo', () => { calls++; return null; }), null);
    }
  });
  assert.equal(calls, 2);
  assert.equal(financialCalculationValue(a, 'saldo', () => 7), 7);
});

test('la caché se libera tras errores y cada nueva evaluación toma las correcciones actuales', () => {
  const stmt = { clientId: 'correccion', periodDate: '2026-12-31', rawLineItems: [{ name: 'Margen corregido', statementType: 'estado_resultados', value: 20 }], mappedData: {}, extraAccounts: [] } as any;
  setAccountFeedbackCache('correccion', { adjustedFinancialMargin: ['margen corregido'] });
  assert.equal(withFinancialCalculation(() => getMetric(stmt, 'adjustedFinancialMargin')), 20);
  stmt.rawLineItems[0].value = 35;
  assert.equal(withFinancialCalculation(() => getMetric(stmt, 'adjustedFinancialMargin')), 35);
  assert.throws(() => withFinancialCalculation(() => { getMetric(stmt, 'adjustedFinancialMargin'); throw new Error('interrumpido'); }));
  stmt.rawLineItems[0].value = 40;
  assert.equal(withFinancialCalculation(() => getMetric(stmt, 'adjustedFinancialMargin')), 40);
  setAccountFeedbackCache('correccion', {});
});

test('el reporte completo conserva cifras y anualización con evaluación compartida', () => {
  const stmt = { clientId: 'calculo', period: 'septiembre acumulado', periodDate: '2026-09-30', rawLineItems: [
    { name: 'Ingresos por intereses', statementType: 'estado_resultados', value: 100 },
    { name: 'Margen financiero ajustado', statementType: 'estado_resultados', value: 40 },
    { name: 'Resultado neto', statementType: 'estado_resultados', value: 10 },
    { name: 'Total activo', statementType: 'balance_general', value: 500 },
    { name: 'Total capital contable', statementType: 'balance_general', value: 100 },
  ], mappedData: {}, extraAccounts: [] } as any;
  assert.deepEqual(withFinancialCalculation(() => standardRatios(stmt, [stmt])), standardRatios(stmt, [stmt]));
});
