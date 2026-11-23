import assert from 'node:assert/strict';
import test from 'node:test';
import { readClientConcepts } from '../src/lib/clientConcepts';
import { getMetric, standardRatios } from '../src/lib/financialMetrics';
import { setAccountFeedbackCache } from '../src/lib/accountFeedback';
import { formatStandardMetricValue } from '../src/lib/covenantFormat';

test('los conceptos se leen con la misma clave por cliente que guarda db; no se heredan datos antiguos', () => {
  const concept = { id: 'margen', name: 'Margen financiero ajustado', tokens: ['ref:account:estado_resultados::Margen real'] };
  const values = new Map([
    ['finmonitor_defined_concepts_aviva::aviva', JSON.stringify([concept])],
    ['finmonitor_defined_concepts_otro', JSON.stringify([concept])],
  ]);
  const storage = { getItem: (key: string) => values.get(key) ?? null };
  assert.deepEqual(readClientConcepts('aviva', storage), [concept]);
  assert.deepEqual(readClientConcepts('otro', storage), []);
  assert.deepEqual(readClientConcepts('', storage), []);
  const original = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: storage });
  try {
    const stmt = { clientId: 'aviva', rawLineItems: [{ name: 'Margen real', statementType: 'estado_resultados', value: 25423652 }], mappedData: {} } as any;
    assert.equal(getMetric(stmt, 'concept:margen'), 25423652);
    assert.equal(getMetric({ ...stmt, clientId: 'otro' }, 'concept:margen'), null);
  } finally { if (original) Object.defineProperty(globalThis, 'localStorage', original); else Reflect.deleteProperty(globalThis, 'localStorage'); }
});

test('márgenes e ICAP muestran porcentajes consistentes con covenants; cero sigue siendo un dato', () => {
  assert.equal(formatStandardMetricValue('ifnb_financial_margin', 0.4007243399645314), '40.07%');
  assert.equal(formatStandardMetricValue('capitalization', 0.2820390944940214), '28.20%');
  assert.equal(formatStandardMetricValue('immediate_liquidity', 0), '0.00x');
  assert.equal(formatStandardMetricValue('ifnb_financial_margin', null), 'N/D');
});

test('la fórmula única de margen ajustado del cliente alimenta el ratio sin reemplazarla por cuentas parecidas', () => {
  const concept = { id: 'definido', name: 'Margen Financiero Ajustado', tokens: ['ref:account:estado_resultados::Net Interest Income adjusted by Credit Losses'] };
  let definitions = [concept];
  const original = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: { getItem: (key: string) => key === 'finmonitor_defined_concepts_holdings::holdings' ? JSON.stringify(definitions) : null } });
  try {
    const stmt = { id: 'dic', clientId: 'holdings', period: 'Dic 2025', periodDate: '2025-12-31', mappedData: {}, extraAccounts: [], rawLineItems: [
      { name: 'Net Interest Income adjusted by Credit Losses', statementType: 'estado_resultados', value: 29298736 },
      { name: 'Ingresos por intereses', statementType: 'estado_resultados', value: 74672747 },
      { name: 'Ingresos por comisiones', statementType: 'estado_resultados', value: 0 },
      { name: 'Margen financiero', statementType: 'estado_resultados', value: 90000000 },
      { name: 'Utilidad operativa ajustada', statementType: 'estado_resultados', value: -1000000 },
    ] } as any;
    assert.equal(getMetric(stmt, 'adjustedFinancialMargin'), 29298736);
    assert.equal(standardRatios(stmt).find(r => r.key === 'ifnb_financial_margin')?.value, 29298736 / 74672747);
    assert.equal(getMetric({ ...stmt, clientId: 'otra-entidad' }, 'adjustedFinancialMargin'), null);
    assert.equal(getMetric({ ...stmt, rawLineItems: [] }, 'adjustedFinancialMargin'), null);
    const zero = { ...stmt, rawLineItems: [{ ...stmt.rawLineItems[0], value: 0 }] };
    assert.equal(getMetric(zero, 'adjustedFinancialMargin'), 0);
    definitions = [concept, { ...concept, id: 'duplicado' }];
    assert.equal(getMetric(stmt, 'adjustedFinancialMargin'), null);
    definitions = [{ ...concept, tokens: ['ref:adjustedFinancialMargin'] }];
    assert.equal(getMetric(stmt, 'adjustedFinancialMargin'), null);
    definitions = [concept];
    setAccountFeedbackCache('holdings', { adjustedFinancialMargin: ['margen financiero'] });
    assert.equal(getMetric(stmt, 'adjustedFinancialMargin'), 90000000);
  } finally {
    setAccountFeedbackCache('holdings', {});
    if (original) Object.defineProperty(globalThis, 'localStorage', original); else Reflect.deleteProperty(globalThis, 'localStorage');
  }
});
