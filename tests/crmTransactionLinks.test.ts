import test from 'node:test';
import assert from 'node:assert/strict';
import { groupCrmMonitoringLines, connectCrmTransactions, transactionMonitoringLine, linkCrmMonitoringLine, unlinkCrmMonitoringHistory } from '../src/lib/crmTransactionLinks';
import { buildPipelineSummary, type MasterOrgPipelineMeta, type MonitoringLineMeta } from '../src/lib/pipelineAnalytics';
import type { Transaction, Client } from '../src/db';
import type { FacilityDisposition } from '../src/lib/facilityLife';

const tx = (id: string, extra: Partial<Transaction> = {}): Transaction => ({ id, clientId: 'c', name: 'Contrato igual', originalAmount: 100,
  creditType: 'Revolvente', currency: 'MXN', date: '', description: '', signedAt: '', maturityAt: '', createdBy: '', createdAt: '', ...extra });
const manual = (): MonitoringLineMeta => ({ contrato: 'Contrato igual', monto: 999, saldoActual: 888, pctUtilizacion: 0.99,
  concentracionPortafolio: null, estatus: 'Incumplimiento', analista: 'Anterior', ultimaActualizacion: '' });
const pipeline = (): MasterOrgPipelineMeta => ({ underwriting: null, monitoring: [manual()], historial: [] });
const disposition = (amount: string, status: FacilityDisposition['status']): FacilityDisposition => ({ id: amount, date: '', amount, currency: 'MXN', notes: '', status });
const summary = (meta: MasterOrgPipelineMeta) => buildPipelineSummary([{ id: 'c', name: 'Cliente', status: 'activo' } as Client], {}, { c: meta });

test('CRM usa el ID y refleja cambios de monto, nombre y saldo sin heredar otra línea con el mismo folio', () => {
  const first = connectCrmTransactions('c', pipeline(), [tx('a'), tx('b'), tx('ajena', { clientId: 'otro' })], {
    a: { currentBalance: '0', monitoringStatus: 'Cumplimiento' }, b: { currentBalance: '25', monitoringStatus: 'Incumplimiento técnico' },
  });
  assert.deepEqual(first.monitoring.map(line => line.transactionId), ['a', 'b', undefined]);
  assert.equal(first.monitoring[0].saldoActual, 0);
  assert.equal(first.monitoring[1].saldoActual, 25);
  assert.equal(first.monitoring[2].saldoActual, 888);
  const refreshed = connectCrmTransactions('c', first, [tx('a', { name: 'Renombrada', originalAmount: 200 }), tx('b')], {
    a: { currentBalance: '75', monitoringStatus: 'Default' }, b: { currentBalance: '25' },
  });
  assert.equal(refreshed.monitoring[0].contrato, 'Renombrada');
  assert.equal(refreshed.monitoring[0].monto, 200);
  assert.equal(refreshed.monitoring[0].saldoActual, 75);
  assert.equal(refreshed.monitoring[0].pctUtilizacion, 0.375);
  assert.equal(refreshed.monitoring[0].estatus, 'Default');
  assert.equal(refreshed.monitoring[1].saldoActual, 25);
  // Movimientos legacy guardados en CRM no sustituyen el saldo vigente de Transacciones.
  refreshed.monitoring[0].movimientos = [{ id: 'viejo', tipo: 'disposicion', fecha: '', monto: 9999 }];
  assert.equal(summary(refreshed).monitoring.creditosActivos, 2);
  assert.equal(summary(refreshed).monitoring.saldoVigente, 100);
});

test('disposiciones pagadas liberan saldo y mandan sobre una captura manual anterior', () => {
  const before = transactionMonitoringLine(tx('a'), { currentBalance: '999' }, [disposition('60', 'vigente'), disposition('40', 'pagada')]);
  assert.equal(before.saldoActual, 60);
  assert.equal(before.pctUtilizacion, 0.6);
  const after = transactionMonitoringLine(tx('a'), {}, [disposition('60', 'pagada'), disposition('40', 'pagada')]);
  assert.equal(after.saldoActual, 0);
  assert.equal(after.pctUtilizacion, 0);
});

test('cerrar una transacción suspende sólo esa línea, conserva cifras e historial y no reactiva el legado', () => {
  const projected = connectCrmTransactions('c', pipeline(), [tx('vieja'), tx('nueva')], {
    vieja: { pipelineStage: 'Terminado', monitoringStatus: 'Incumplimiento', currentBalance: '50' },
    nueva: { pipelineStage: 'Monitoring', monitoringStatus: 'Cumplimiento', currentBalance: '20' },
  });
  assert.equal(projected.monitoring[0].estatus, 'Sin monitoreo');
  assert.equal(projected.monitoring[0].saldoActual, 50);
  assert.equal(projected.monitoring[1].estatus, 'Cumplimiento');
  assert.equal(summary(projected).monitoring.creditosActivos, 1);
  assert.equal(summary(projected).monitoring.saldoVigente, 20);
  assert.equal(summary(projected).monitoring.clientesIncumplimiento.length, 0);
  assert.equal(projected.monitoring[2].estatus, 'Incumplimiento');
});

test('saldo desconocido es N/D; nunca se supone disposición total ni cumplimiento', () => {
  const line = transactionMonitoringLine(tx('a'), { currentBalance: '' });
  assert.equal(line.saldoActual, null);
  assert.equal(line.pctUtilizacion, null);
  assert.equal(line.estatus, 'Sin estatus');
  const meta = { ...pipeline(), monitoring: [line] };
  assert.equal(summary(meta).monitoring.saldosSinDato, 1);
  assert.equal(summary(meta).monitoring.pctUtilizacionPromedio, null);
  assert.equal(summary(meta).monitoring.clientesIncumplimiento.length, 0);
  assert.equal(transactionMonitoringLine(tx('a', { originalAmount: 0 }), { currentBalance: '0' }).monto, 0);
  assert.equal(transactionMonitoringLine(tx('a'), {}, [disposition('', 'vigente')]).saldoActual, null);
});

test('vincular requiere selección explícita y conserva la captura original con sus movimientos', () => {
  const source = pipeline();
  source.monitoring[0].movimientos = [{ id: 'm', tipo: 'amortizacion', monto: 100, fecha: '2025-01-01' }];
  const original = structuredClone(source);
  const projected = connectCrmTransactions('c', source, [tx('a')], { a: { currentBalance: '20' } });
  const linked = linkCrmMonitoringLine(projected, 1, 'a');
  assert.equal(linked.monitoring.length, 1);
  assert.equal(linked.monitoring[0].saldoActual, 20);
  assert.deepEqual(linked.monitoring[0].crmHistory, original.monitoring);
  assert.deepEqual(source, original);
  assert.equal(linkCrmMonitoringLine(projected, 1, 'ajena'), projected);
  const reload = connectCrmTransactions('c', linked, [tx('a')], { a: { currentBalance: '30' } });
  assert.deepEqual(reload.monitoring[0].crmHistory, original.monitoring);
  assert.equal(reload.monitoring[0].saldoActual, 30);
  const undone = unlinkCrmMonitoringHistory(reload, 'a', 0);
  assert.deepEqual(undone.monitoring[1], original.monitoring[0]);
  assert.equal(undone.monitoring[0].saldoActual, 30);
  assert.equal(undone.monitoring[0].crmHistory?.length, 0);
});

test('una transacción eliminada queda como antecedente, sin contabilizarla ni vincular otra homónima', () => {
  const source = connectCrmTransactions('c', pipeline(), [tx('vieja')], { vieja: { currentBalance: '10' } });
  const reloaded = connectCrmTransactions('c', source, [tx('nueva')], { nueva: { currentBalance: '20' } });
  assert.equal(reloaded.monitoring.find(line => line.transactionId === 'vieja')?.orphaned, true);
  assert.equal(summary(reloaded).monitoring.creditosActivos, 1);
  assert.equal(summary(reloaded).monitoring.saldoVigente, 20);
});

test('CRM separa la línea vigente, la terminada y la captura anterior sin crear otra transacción', () => {
  const stored = pipeline();
  stored.monitoring[0].contrato = '2025LP0007';
  const result = connectCrmTransactions('c', stored, [tx('actual', { name: '2025LP/0007' }), tx('anterior')], {
    actual: { pipelineStage: 'Monitoring' }, anterior: { pipelineStage: 'Terminado' },
  });
  const groups = groupCrmMonitoringLines(result.monitoring);
  assert.deepEqual(groups.map(group => group.entries.length), [1, 1, 1]);
  assert.equal(groups[0].entries[0].line.transactionId, 'actual');
  assert.equal(groups[0].entries[0].line.saldoActual, null);
  assert.equal(groups[2].entries[0].index, 2);
  assert.equal(groups[2].entries[0].line.saldoActual, 888);
  const linked = linkCrmMonitoringLine(result, groups[2].entries[0].index, 'actual');
  assert.equal(groupCrmMonitoringLines(linked.monitoring)[2].entries.length, 0);
  assert.equal(linked.monitoring[0].crmHistory?.[0].saldoActual, 888);
  assert.equal(groupCrmMonitoringLines(unlinkCrmMonitoringHistory(linked, 'actual', 0).monitoring)[2].entries.length, 1);
  assert.equal(stored.monitoring.length, 1);
});

test('lecturas repetidas del mismo ID no duplican créditos ni saldos y los huérfanos quedan fuera de líneas actuales', () => {
  const result = connectCrmTransactions('c', pipeline(), [tx('a'), tx('a')], { a: { currentBalance: '25' } });
  assert.equal(summary(result).monitoring.creditosActivos, 1);
  assert.equal(summary(result).monitoring.saldoVigente, 25);
  const removed = connectCrmTransactions('c', result, []);
  assert.deepEqual(groupCrmMonitoringLines(removed.monitoring).map(group => group.entries.length), [0, 1, 1]);
});
