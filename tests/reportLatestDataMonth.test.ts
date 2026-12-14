import test from 'node:test';
import assert from 'node:assert/strict';
import { latestDataMonth, latestDataMonthUpTo, reportCovenantEvaluation } from '../src/lib/monitoringReport';
import { setTapePortfolioCache } from '../src/lib/tapePortfolioCache';
import type { Covenant_DB, FinancialStatement_DB } from '../src/db';

test('el último mes del reporte es el dato más nuevo: tape de octubre gana a estado de septiembre', () => {
  assert.equal(latestDataMonth(['2026-09', '2026-06'], ['2026-10-31', '2026-09-30']), '2026-10');
  assert.equal(latestDataMonth(['2026-09'], []), '2026-09');
  assert.equal(latestDataMonth([], []), '');
  assert.equal(latestDataMonth(['basura', undefined], ['2026-13-01']), '');
  assert.equal(latestDataMonthUpTo(['2026-09'], ['2026-10-31', '2026-11-30'], '2026-10'), '2026-10');
  assert.equal(latestDataMonthUpTo(['2026-09'], ['2026-10-31'], '2026-09'), '2026-09');
});

test('en un mes con solo loan tape se miden los indicadores del tape y los del estado quedan sin dato', () => {
  const clientId = 'cli-tape-only';
  setTapePortfolioCache(clientId, { '2026-10-31': { cutoff: '2026-10-31', fileName: 'LOAN TAPE OCTUBRE 2026.xlsx', loans: 3, balance: 500, vigente: 500, atrasada: 0, vencida: 0 } as any });
  const base = { clientId, name: 'x', type: 'financial', operator: '>=', threshold: '100', description: '' };
  const tapeCov = { ...base, id: 'c1', formula: 'expr:["ref:tape:balance"]' } as unknown as Covenant_DB;
  const stmtCov = { ...base, id: 'c2', formula: 'expr:["ref:revenue"]' } as unknown as Covenant_DB;
  const statements: FinancialStatement_DB[] = [];
  const tapeResult = reportCovenantEvaluation(tapeCov, '2026-10', statements, []);
  assert.equal(tapeResult.value, 500);
  assert.equal(tapeResult.status, 'cumple');
  assert.deepEqual(reportCovenantEvaluation(stmtCov, '2026-10', statements, []), { value: null, status: 'sin_dato' });
  assert.deepEqual(reportCovenantEvaluation(tapeCov, '2026-11', statements, []), { value: null, status: 'sin_dato' });
});
