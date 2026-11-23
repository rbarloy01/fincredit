import assert from 'node:assert/strict';
import test from 'node:test';
import { isTransactionMonitored, transactionMonitoringStatus, applyTransactionMonitoringUpdate, withCovenantMonitoring, withTransactionMonitoring } from '../src/lib/transactionMonitoring';
import { evaluateCovenantAuto, evaluateCovenantForStatement } from '../src/lib/financialMetrics';
import { forecastCovenant } from '../src/lib/covenantForecastModel';
import { computeClientSignal } from '../src/lib/portfolioAnalytics';
import { buildCovenantsCalculados } from '../src/lib/export';

test('transacción terminada o dormant no presenta incumplimiento aunque el cliente siga activo', () => {
  for (const pipelineStage of ['Terminado', 'Dormant']) {
    const meta = { pipelineStage, monitoringStatus: 'Incumplimiento' };
    assert.equal(isTransactionMonitored(meta), false);
    assert.equal(transactionMonitoringStatus(meta), 'Sin monitoreo');
  }
});

test('cerrar conserva antecedentes y bloquea nuevos estatus de incumplimiento', () => {
  const initial = { pipelineStage: 'Monitoring', monitoringStatus: 'Incumplimiento técnico', priority: 'Alto' };
  const closed = applyTransactionMonitoringUpdate(initial, { pipelineStage: 'Terminado' });
  assert.equal(transactionMonitoringStatus(closed), 'Sin monitoreo');
  assert.equal(closed.monitoringStatus, initial.monitoringStatus);
  assert.equal(applyTransactionMonitoringUpdate(closed, { monitoringStatus: 'Incumplimiento' }).monitoringStatus, initial.monitoringStatus);
  assert.equal(closed.priority, 'Alto');
});

test('otras transacciones activas conservan sus alertas y un cliente inactivo pausa todas', () => {
  const active = { pipelineStage: 'Monitoring', monitoringStatus: 'Incumplimiento' };
  assert.equal(transactionMonitoringStatus(active), 'Incumplimiento');
  assert.equal(transactionMonitoringStatus(active, false), 'Sin monitoreo');
  assert.equal(isTransactionMonitored({ pipelineStage: 'Terminado' }), false);
  assert.equal(isTransactionMonitored(active), true);
});

const meta = { cerrada: { pipelineStage: 'Terminado' }, activa: { pipelineStage: 'Monitoring' } };
const cov = { id: 'cov', clientId: 'c', transactionId: 'cerrada', type: 'financial', name: 'Límite', formula: 'ratio:equity/totalAssets', threshold: '0.5', operator: 'gte', description: '', isCustom: true, createdAt: '' } as any;
const statement = { id: 's', clientId: 'c', period: 'septiembre 2026', periodDate: '2026-09-30', rawLineItems: [], extraAccounts: [], mappedData: { equity: 10, totalAssets: 100 } } as any;

test('cerrar pausa covenants automáticos y manuales sin cambiar valores; reabrir restituye la evaluación', () => {
  const closed = withCovenantMonitoring(cov, meta);
  const original = evaluateCovenantForStatement(cov, statement);
  assert.equal(original.status, 'incumple');
  assert.equal(evaluateCovenantForStatement(closed, statement).value, original.value);
  assert.equal(evaluateCovenantAuto(closed, [statement]).status, 'pausado');
  assert.equal(evaluateCovenantAuto({ ...closed, complianceStatus: 'manual:incumple' }, [statement]).status, 'pausado');
  assert.equal(forecastCovenant(closed, [statement]), null);
  const reopened = withCovenantMonitoring(closed, { cerrada: { pipelineStage: 'Monitoring' } });
  assert.equal(evaluateCovenantAuto(reopened, [statement]).status, 'incumple');
  assert.equal(withCovenantMonitoring({ ...cov, transactionId: undefined }, meta).monitoringPaused, false);
});

test('dashboard excluye incumplimientos y vencimientos de la línea cerrada y conserva los de la activa', () => {
  const client = { id: 'c', status: 'activo', currency: 'MXN', frequency: 'mensual', documentation: [], totalCreditValue: 1000 } as any;
  const covenants = [withCovenantMonitoring(cov, meta), withCovenantMonitoring({ ...cov, id: 'activo', transactionId: 'activa' }, meta)];
  const transactions = ['cerrada', 'activa'].map(id => withTransactionMonitoring({ id, clientId: 'c', name: id, maturityAt: '2026-11-01', originalAmount: 500 }, meta)) as any;
  const result = computeClientSignal(client, [statement], covenants, transactions, [], new Date('2026-10-15'), 90, { monthly: 40, quarterly: 75 });
  assert.equal(result.breachCount, 1);
  assert.equal(result.financialCovenantCount, 1);
  assert.deepEqual(result.upcomingMaturities.map(tx => tx.transactionId), ['activa']);
});

test('Excel conserva valores de la línea cerrada pero sus celdas de cumplimiento quedan sin monitoreo', () => {
  const sheet = buildCovenantsCalculados([withCovenantMonitoring(cov, meta)], [statement]);
  const row = sheet.rows.find(r => r[2] === 'Cumple');
  assert.ok(row?.includes('SIN MONITOREO'));
});
