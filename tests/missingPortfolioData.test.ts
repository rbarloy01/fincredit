import assert from 'node:assert/strict';
import test from 'node:test';
import type { Covenant_DB, FinancialStatement_DB } from '../src/db';
import { setTapePortfolioCache, type TapePortfolioPoint } from '../src/lib/tapePortfolioCache';
import { evaluateFormula, evaluateCovenantForStatement, covenantPerformanceHistory, getMetric } from '../src/lib/financialMetrics';
import { buildCovenantsCalculados, buildMonitoreo } from '../src/lib/export';
import { buildCovenantMatrix, buildEvents, type LifeRow } from '../src/lib/lifecycleTimeline';

const covenant: Covenant_DB = { id: 'cv', clientId: 'sin-enero', transactionId: 'old', name: 'Cartera Vencida', type: 'financial', formula: 'ratio:pastDuePortfolio/managedPortfolio', operator: 'lte', threshold: '0.16', description: '', isCustom: true, createdAt: '' };
function statement(date: string): FinancialStatement_DB {
  return { id: date, clientId: covenant.clientId, period: date, periodDate: date, uploadDate: '', fileName: '', mappedData: {} as FinancialStatement_DB['mappedData'], extraAccounts: [], rawLineItems: [
    { name: 'Total cartera de crédito', value: 1000, statementType: 'balance_general' },
    { name: 'Total activo', value: 2000, statementType: 'balance_general' },
  ] };
}
function point(date: string, vencida: number): TapePortfolioPoint {
  return { cutoff: date, fileName: date, loans: 10, balance: 1000, vigente: 1000 - vencida, atrasada: 0, vencida, sinDato: 0, pastDue30: vencida };
}

test('sin loan tape de enero ni dato contable equivalente: N/D y sin cumplimiento ni mejora ficticia', () => {
  setTapePortfolioCache(covenant.clientId, { '2024-12-31': point('2024-12-31', 180), '2025-02-28': point('2025-02-28', 190) });
  const january = statement('2025-01-31');
  assert.equal(getMetric(january, 'pastDuePortfolio'), null);
  assert.equal(getMetric(january, 'managedPortfolio'), 1000);
  assert.equal(evaluateFormula(covenant.formula, january), null);
  assert.equal(evaluateFormula('expr:["ref:pastDuePortfolio","/","ref:managedPortfolio"]', january), null);
  const result = evaluateCovenantForStatement(covenant, january);
  assert.equal(result.status, 'sin_dato');
  assert.equal(result.value, null);
  const history = covenantPerformanceHistory(covenant, [statement('2024-12-31'), january, statement('2025-02-28')]);
  assert.equal(history[0].status, 'incumple');
  assert.equal(history[1].movement, 'insufficient');
  assert.equal(history[1].delta, null);
  assert.equal(history[2].value, 0.19);
});

test('un cero de un loan tape válido sí puede acreditar cumplimiento y otro mes no lo sustituye', () => {
  setTapePortfolioCache(covenant.clientId, { '2025-02-28': point('2025-02-28', 0) });
  assert.equal(evaluateCovenantForStatement(covenant, statement('2025-01-31')).status, 'sin_dato');
  const realZero = evaluateCovenantForStatement(covenant, statement('2025-02-28'));
  assert.equal(realZero.value, 0);
  assert.equal(realZero.status, 'cumple');
});

test('una cartera vencida explícita en el estado financiero conserva el respaldo contable válido', () => {
  setTapePortfolioCache(covenant.clientId, {});
  const cut = statement('2025-01-31');
  cut.rawLineItems.push({ name: 'Cartera de crédito vencida', value: 50, statementType: 'balance_general' });
  assert.equal(evaluateCovenantForStatement(covenant, cut).value, 0.05);
});

test('Excel, matriz y timeline no afirman cumplimiento cuando falta la cartera del corte', () => {
  setTapePortfolioCache(covenant.clientId, {});
  const cut = statement('2025-01-31');
  for (const sheet of [buildCovenantsCalculados([covenant], [cut]), buildMonitoreo([covenant], [cut])]) {
    const status = sheet.rows.find(row => row[2] === 'Cumple' || row[2] === 'Cumplimiento');
    assert.equal(status?.[5], 'SIN DATO');
  }
  const tx = { id: 'old', clientId: covenant.clientId, name: 'Anterior', signedAt: '2024-01-01', maturityAt: '2025-03-31' } as any;
  const row: LifeRow = { client: { id: covenant.clientId, currency: 'MXN' } as any, transactions: [tx], statements: [cut], covenants: [{ ...covenant, monitoringPaused: true }], loanTapes: [], dispositions: {}, pipelineMeta: { old: { pipelineStage: 'Terminado' } } };
  assert.equal(buildCovenantMatrix(row, tx).rows[0].cells[0].status, 'sin_dato');
  const event = buildEvents(row, 'old').find(event => event.type === 'covenant');
  assert.ok(event?.title.startsWith('Sin dato:'));
  assert.equal(event?.severity, 'info');
});
