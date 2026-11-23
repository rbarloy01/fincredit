import assert from 'node:assert/strict';
import test from 'node:test';
import { appendTransactionHistory, type TransactionHistoryEvent } from '../src/lib/transactionHistory';

const event: TransactionHistoryEvent = { id: 'd', type: 'default', date: '2025-01-31', createdAt: '2025-02-01T00:00:00Z', text: 'Falta de pago' };
test('declarar default y regularizar conserva ambos hechos; un evento atrasado no sobreescribe el estado posterior', () => {
  const initial = { pipelineStage: 'Monitoring', monitoringStatus: 'Cumplimiento' };
  const defaulted = appendTransactionHistory(initial, event);
  assert.equal(defaulted.monitoringStatus, 'Default');
  const recovered = appendTransactionHistory(defaulted, { ...event, id: 'r', type: 'regularizacion', date: '2025-03-01' });
  assert.equal(recovered.monitoringStatus, 'Cumplimiento');
  const backdated = appendTransactionHistory(recovered, { ...event, id: 'otro', date: '2025-02-01' });
  assert.equal(backdated.monitoringStatus, 'Cumplimiento');
  assert.equal((backdated as any).monitoringHistory.length, 3);
  assert.ok(!('monitoringHistory' in initial));
});
test('comentarios y defaults históricos de líneas cerradas no reactivan alertas', () => {
  const closed = { pipelineStage: 'Terminado', monitoringStatus: 'Cumplimiento' };
  const result = appendTransactionHistory(closed, event);
  assert.equal(result.monitoringStatus, 'Cumplimiento');
  assert.equal((result as any).monitoringHistory[0].type, 'default');
  assert.equal(appendTransactionHistory(result, { ...event, id: 'c', type: 'comment' }).monitoringStatus, 'Cumplimiento');
});
test('rechaza registros incompletos y duplicados', () => {
  assert.throws(() => appendTransactionHistory({}, { ...event, text: '' }));
  assert.throws(() => appendTransactionHistory({}, { ...event, date: '' }));
  assert.throws(() => appendTransactionHistory({}, { ...event, date: '2025-02-31' }));
  assert.throws(() => appendTransactionHistory(appendTransactionHistory({}, event), event));
});
