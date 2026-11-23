import assert from 'node:assert/strict';
import test from 'node:test';
import { facilityFinancialSignal } from '../src/lib/facilityFinancialSignal';

const old = { id: 'old', clientId: 'c', name: 'Anterior', signedAt: '2024-01-01', maturityAt: '2024-12-31' } as any;
const active = { id: 'active', clientId: 'c', name: 'Nueva', signedAt: '2025-01-01' } as any;
const covenant = { id: 'cov', clientId: 'c', name: 'ICAP', transactionId: 'old', type: 'financial', formula: 'ratio:equity/totalAssets', threshold: '0.30', operator: 'gte' } as any;
const covenants = [covenant, { ...covenant, id: 'new-cov', transactionId: 'active' }];
const statements = ['2024-12-31', '2025-12-31'].map((periodDate, i) => ({ id: String(i), clientId: 'c', period: periodDate, periodDate, rawLineItems: [], extraAccounts: [], mappedData: { equity: i ? 20 : 50, totalAssets: 100 } })) as any;
const stages = { old: { pipelineStage: 'Terminado' }, active: { pipelineStage: 'Monitoring', monitoringStatus: 'Cumplimiento' } };

test('señal calculada detecta incumplimiento en la activa sin reactivar la vieja ni cambiar la decisión del analista', () => {
  assert.equal(facilityFinancialSignal(old, covenants, statements, {}, stages).status, 'pausado');
  assert.equal(facilityFinancialSignal({ ...old, monitoringPaused: true }, covenants, statements, {}, {}).status, 'pausado');
  const signal = facilityFinancialSignal(active, covenants, statements, {}, stages);
  assert.equal(signal.status, 'incumple');
  assert.equal(signal.breaches, 1);
  assert.equal(signal.total, 1);
  assert.equal(stages.active.monitoringStatus, 'Cumplimiento');
  assert.equal(facilityFinancialSignal(active, covenants, statements, {}, stages, false).status, 'pausado');
});

test('sin límite, sin asignación o sin periodos vigentes no se inventa cumplimiento contractual', () => {
  const current = covenants[1];
  assert.equal(facilityFinancialSignal(active, [{ ...current, operator: 'none', threshold: '' }], statements, {}, stages).status, 'sin_covenants');
  assert.equal(facilityFinancialSignal(active, [{ ...current, transactionId: undefined }], statements, {}, stages).status, 'sin_covenants');
  assert.equal(facilityFinancialSignal(active, [current], statements.slice(0, 1), {}, stages).status, 'sin_dato');
});

test('dos transacciones simultáneas comparten fórmula y dato pero cada una evalúa su límite', () => {
  const parallel = { ...active, id: 'parallel' };
  const shared = [...covenants, { ...covenants[1], id: 'parallel-cov', transactionId: 'parallel', threshold: '0.10' }];
  const meta = { ...stages, parallel: { pipelineStage: 'Monitoring' } };
  assert.equal(facilityFinancialSignal(active, shared, statements, {}, meta).status, 'incumple');
  assert.equal(facilityFinancialSignal(parallel, shared, statements, {}, meta).status, 'cumple');
});
