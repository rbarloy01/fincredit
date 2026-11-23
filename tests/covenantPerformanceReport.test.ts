import assert from 'node:assert/strict';
import test from 'node:test';
import type { Covenant_DB, FinancialStatement_DB } from '../src/db';
import { covenantPerformanceReport, historicalCovenantResult } from '../src/lib/covenantPerformanceReport';
import { evaluateCovenantAuto } from '../src/lib/financialMetrics';

const covenant: Covenant_DB = {
  id: 'capital', clientId: 'c', transactionId: 'cerrada', name: 'Capitalización', type: 'financial',
  formula: 'ratio:equity/totalAssets', operator: 'gte', threshold: '0.30',
  description: '', isCustom: true, createdAt: '', monitoringPaused: true,
};
function statements(values: number[]): FinancialStatement_DB[] {
  return values.map((equity, i) => ({
    id: `s${i}`, clientId: 'c', period: `2025-0${i + 1}`, periodDate: `2025-0${i + 1}-28`,
    rawLineItems: [
      { name: 'Capital contable', value: equity, statementType: 'balance_general' },
      { name: 'Total activo', value: 100, statementType: 'balance_general' },
    ], extraAccounts: [], mappedData: {},
  } as FinancialStatement_DB));
}

test('una transacción cerrada conserva mejoras, deterioros y estabilidad sin alertas vigentes', () => {
  for (const [values, movement] of [
    [[31.59, 62.43, 62.91], 'betterment'],
    [[31.59, 20], 'deterioration'],
    [[31.59, 31.59], 'stable'],
  ] as const) {
    const result = covenantPerformanceReport([covenant], () => statements([...values]));
    assert.equal(result.history.length, 1);
    assert.equal(result.history[0].movement, movement);
    assert.notEqual(result.history[0].status, 'pausado');
    assert.equal(evaluateCovenantAuto(covenant, statements([...values])).status, 'pausado');
    assert.equal(result.monitored.length, 0);
  }
});

test('el cumplimiento histórico se conserva por corte sin reactivar la línea cerrada', () => {
  const cuts = statements([40, 20, 50]);
  assert.deepEqual(cuts.map(cut => historicalCovenantResult(covenant, cut, cuts).status), ['cumple', 'incumple', 'cumple']);
  assert.equal(covenant.monitoringPaused, true);
  assert.equal(evaluateCovenantAuto(covenant, cuts).status, 'pausado');
});

test('el reporte respeta los cortes de cada transacción y mantiene las alertas de la activa', () => {
  const active = { ...covenant, id: 'activa', transactionId: 'nueva', monitoringPaused: false };
  const result = covenantPerformanceReport([covenant, active], cov =>
    cov.id === covenant.id ? statements([31.59, 62.43]) : statements([40, 20]),
  );
  assert.equal(result.history.find(row => row.covenantId === covenant.id)?.movement, 'betterment');
  assert.equal(result.monitored.length, 1);
  assert.equal(result.monitored[0].covenantId, active.id);
  assert.equal(result.monitored[0].movement, 'deterioration');
  assert.equal(result.monitored[0].status, 'incumple');
});

test('sin cortes o con un solo corte no se inventa una tendencia', () => {
  assert.deepEqual(covenantPerformanceReport([covenant], () => []).history, []);
  const row = covenantPerformanceReport([covenant], () => statements([31.59])).history[0];
  assert.equal(row.movement, 'new');
  assert.equal(row.delta, null);
});
