import test from 'node:test';
import assert from 'node:assert/strict';
import { storedAnalysisFor } from '../src/lib/loanTapeAnalytics';
import type { LoanTape_DB } from '../src/db';

const tape = (id: string, date: string, dpd: number | null): LoanTape_DB => ({
  id, clientId: 'prueba', name: id, fileName: `${date}.xlsx`, uploadDate: date, tapeType: 'credito',
  extractedData: { _standardized: [{ loan_id: 'credito', client: 'A', days_overdue: dpd, outstanding_balance: 100, file_date: date, loan_status: 'ACTIVO', source_granularity: 'loan' }] },
}) as any;

test('mora e IMOR anteriores sin DPD muestran N/D y no producen una mejora o deterioro ficticio', () => {
  const prior = tape('anterior', '2026-01-31', null);
  const latest = tape('actual', '2026-02-28', 120);
  const analysis = storedAnalysisFor(latest, [prior, latest])!;
  for (const name of ['% cartera vencida', '% cartera atrasada', 'IMOR 90+ · total', 'IMOR 30+ · total']) {
    const metric = analysis.metrics.find(metric => metric.name === name)!;
    assert.ok(metric, name);
    assert.equal(metric.previousValue, 'N/D', name);
    assert.equal(metric.change, undefined, name);
    assert.equal(metric.trend, 'stable', name);
  }
  assert.match(analysis.executiveSummary, /sin comparativo de DPD por crédito/);
  assert.doesNotMatch(analysis.executiveSummary, /0 créditos deterioraron/);
  assert.equal(analysis.trendDirection, 'stable');
});

test('corte sin DPD no se presenta como mora cero ni con estado bueno; un cero reportado sí se conserva', () => {
  const missing = tape('faltante', '2026-02-28', null);
  const analysis = storedAnalysisFor(missing)!;
  for (const name of ['% cartera vencida', '% cartera atrasada', 'DPD ponderado por saldo', 'IMOR 90+ · total']) {
    const metric = analysis.metrics.find(metric => metric.name === name)!;
    assert.equal(metric.latestValue, 'N/D', name);
    assert.equal(metric.status, 'neutral', name);
  }
  assert.match(analysis.executiveSummary, /mora y riesgo no evaluables/);
  assert.equal(analysis.riskScore, null);
  assert.equal(analysis.overallStatus, 'neutral');
  const zero = storedAnalysisFor(tape('cero', '2026-02-28', 0))!;
  assert.equal(zero.metrics.find(metric => metric.name === '% cartera vencida')?.latestValue, '0.00%');
  for (const metric of zero.metrics) {
    assert.equal(metric.previousValue, undefined, metric.name);
    assert.equal(metric.change, undefined, metric.name);
    assert.equal(metric.trend, 'stable', metric.name);
  }
});

test('subir desde una mora cero real produce deterioro y cambio absoluto calculable', () => {
  const prior = tape('anterior', '2026-01-31', 0);
  const latest = tape('actual', '2026-02-28', 120);
  const analysis = storedAnalysisFor(latest, [prior, latest])!;
  const metric = analysis.metrics.find(metric => metric.name === '% cartera vencida')!;
  assert.equal(metric.previousValue, '0.00%');
  assert.equal(metric.change, '+100.00 pp');
  assert.equal(metric.trend, 'down');
});
