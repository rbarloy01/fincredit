import assert from 'node:assert/strict';
import test from 'node:test';
import type { FinancialStatement_DB } from '../src/db';
import { financialMonitoringCalendar, isMissingFinancialStatement } from '../src/lib/financialMonitoringCalendar';
import { setTapePortfolioCache } from '../src/lib/tapePortfolioCache';
import { buildMonitoreo, buildCovenantsCalculados } from '../src/lib/export';
import { buildCovenantMatrix, buildEvents, type LifeRow } from '../src/lib/lifecycleTimeline';
import { evaluateFormula, covenantPerformanceHistory } from '../src/lib/financialMetrics';

const statement = (date: string, clientId = 'mensual'): FinancialStatement_DB => ({ id: date, clientId, period: date, periodDate: date, uploadDate: '', fileName: '', rawLineItems: [], mappedData: {} as FinancialStatement_DB['mappedData'], extraAccounts: [] });

test('un mes sin EEFF ni corte de loan tape no existe; un mes con solo loan tape sí', () => {
  const actual = [statement('2024-09-30'), statement('2024-12-31')];
  assert.deepEqual(financialMonitoringCalendar(actual, 'mensual').map(s => s.periodDate), ['2024-09-30', '2024-12-31']);
  const calendar = financialMonitoringCalendar(actual, 'mensual', null, ['2024-10-31']);
  assert.deepEqual(calendar.map(s => s.periodDate), ['2024-09-30', '2024-10-31', '2024-12-31']);
  assert.equal(calendar[0], actual[0]);
  assert.ok(isMissingFinancialStatement(calendar[1]));
  assert.equal(actual.length, 2);
});

test('un mes sin EEFF usa únicamente su loan tape y no inventa otros indicadores', () => {
  setTapePortfolioCache('mensual', { '2024-10-31': { cutoff: '2024-10-31', fileName: 'Octubre', loans: 10, balance: 1000, vigente: 800, atrasada: 0, vencida: 200, sinDato: 0, pastDue30: 200 } });
  const calendar = financialMonitoringCalendar([statement('2024-09-30'), statement('2024-12-31')], 'mensual', null, ['2024-10-31']);
  assert.equal(evaluateFormula('ratio:pastDuePortfolio/managedPortfolio', calendar[1]), 0.2);
  assert.equal(evaluateFormula('ratio:pastDuePortfolio/managedPortfolio', calendar[2]), null);
  assert.equal(evaluateFormula('expr:["ref:equity","/","num:100"]', calendar[1]), null);
});

test('vigencia cerrada: solo meses con fuente dentro de la vigencia; excluye datos posteriores y de otra entidad', () => {
  const calendar = financialMonitoringCalendar([statement('2024-09-30'), statement('2025-06-30'), statement('2024-10-31', 'otra')], 'mensual', { start: '2024-09-17', end: '2025-03-28', status: 'terminada' }, ['2025-02-28']);
  assert.deepEqual(calendar.map(s => s.periodDate), ['2024-09-30', '2025-02-28']);
  assert.ok(isMissingFinancialStatement(calendar[1]));
});

test('meses con cartera sin EEFF también delimitan el calendario global, sin proyectar meses futuros', () => {
  const calendar = financialMonitoringCalendar([], 'mensual', null, ['2024-10-31', '2024-12-31']);
  assert.equal(calendar.length, 2);
  assert.deepEqual(financialMonitoringCalendar([], 'mensual'), []);
  assert.deepEqual(financialMonitoringCalendar([statement('2024-12-31')], 'mensual', { start: '2026-10-12', end: null, status: 'sin-fecha' }), []);
});

test('matriz, timeline y Excel conservan meses sin EEFF y evalúan cartera del mes disponible', () => {
  const clientId = 'calendario-integrado';
  const tx = { id: 'linea', clientId, name: 'Línea', signedAt: '2024-09-17', maturityAt: '2024-12-31' } as any;
  const cov = { id: 'cartera', transactionId: tx.id, clientId, type: 'financial', name: 'Cartera vencida', formula: 'ratio:pastDuePortfolio/managedPortfolio', operator: 'lte', threshold: '0.16', description: '', createdAt: '', isCustom: true } as any;
  setTapePortfolioCache(clientId, { '2024-10-31': { cutoff: '2024-10-31', fileName: 'Octubre', loans: 10, balance: 1000, vigente: 800, atrasada: 0, vencida: 200, sinDato: 0, pastDue30: 200 } });
  const statements = [statement('2024-09-30', clientId), statement('2024-12-31', clientId)];
  const row: LifeRow = { client: { id: clientId } as any, transactions: [tx], statements, covenants: [cov], loanTapes: [{ periodDate: '2024-10-31' } as any], dispositions: {}, pipelineMeta: { linea: { pipelineStage: 'Terminado' } } };
  const matrix = buildCovenantMatrix(row, tx);
  assert.equal(matrix.statementCount, 2);
  assert.deepEqual(matrix.missingStatementMonths, ['2024-10-31']);   // noviembre no tiene EEFF ni loan tape: no existe
  assert.equal(matrix.rows[0].cells[1].value, 0.2);
  assert.equal(matrix.rows[0].cells[1].status, 'incumple');
  assert.equal(matrix.rows[0].cells[2].status, 'sin_dato');           // diciembre: EEFF sin loan tape del corte
  assert.ok(!buildEvents(row, tx.id).some(e => e.date === '2024-11-30'));
  const missing = financialMonitoringCalendar(statements, clientId, null, ['2024-10-31'])[1];
  const capital = { ...cov, formula: 'ratio:equity/totalAssets' };
  for (const sheet of [buildMonitoreo([capital], [missing]), buildCovenantsCalculados([capital], [missing])]) {
    const status = sheet.rows.find(r => r[2] === 'Cumple' || r[2] === 'Cumplimiento');
    assert.equal(status?.[5], 'SIN DATO');
  }
});

test('un mes sin dato no convierte una mejora real posterior en deterioro', () => {
  const actual = [statement('2024-09-30'), statement('2024-12-31')];
  actual.forEach((s, i) => { s.rawLineItems = [
    { name: 'Capital contable', value: i ? 25 : 20, statementType: 'balance_general' },
    { name: 'Total activo', value: 100, statementType: 'balance_general' },
  ]; });
  const cov = { id: 'capital', clientId: 'mensual', name: 'Capitalización', type: 'financial', formula: 'ratio:equity/totalAssets', operator: 'gte', threshold: '0.30', description: '', createdAt: '', isCustom: true } as any;
  const history = covenantPerformanceHistory(cov, financialMonitoringCalendar(actual, 'mensual', null, ['2024-10-31']));
  assert.equal(history[1].status, 'sin_dato');
  assert.equal(history[1].movement, 'insufficient');
  assert.equal(history[2].status, 'incumple');
  assert.equal(history[2].previousValue, 0.2);
  assert.equal(history[2].previousStatus, 'incumple');
  assert.equal(history[2].movement, 'betterment');
});
