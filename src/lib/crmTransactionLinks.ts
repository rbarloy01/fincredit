import type { Transaction } from '../db';
import type { MasterOrgPipelineMeta, MonitoringLineMeta } from './pipelineAnalytics';
import { facilityUsage, type FacilityDisposition } from './facilityLife';
import { parseFinancialNumber } from './numberParsing';
import { isTransactionMonitored, type TransactionMonitoringMeta } from './transactionMonitoring';

export const transactionDispositionsKey = (clientId: string) => `finmonitor_transaction_dispositions_${clientId}`;
export type CrmTransactionMeta = Partial<TransactionMonitoringMeta> & {
  currentBalance?: string;
  portfolioConcentrationPct?: string;
  analystName?: string;
  lastUpdate?: string;
};

// El saldo de disposiciones manda; sin disposiciones sólo se usa un saldo capturado, nunca el autorizado ni el saldo global del cliente.
export function transactionMonitoringLine(tx: Transaction, meta: CrmTransactionMeta = {}, dispositions: FacilityDisposition[] = []): MonitoringLineMeta {
  const usage = facilityUsage(tx, dispositions);
  const manualBalance = typeof meta.currentBalance === 'string' && meta.currentBalance.trim() !== ''
    ? parseFinancialNumber(meta.currentBalance, NaN) : NaN;
  const completeDispositions = dispositions.every(item => String(item.amount).trim() !== '' && Number.isFinite(parseFinancialNumber(item.amount, NaN)));
  const balance = dispositions.length ? (completeDispositions ? usage.outstanding : null) : Number.isFinite(manualBalance) ? manualBalance : null;
  const concentration = meta.portfolioConcentrationPct?.trim() ? parseFinancialNumber(meta.portfolioConcentrationPct, NaN) : NaN;
  const paused = !!tx.monitoringPaused || !isTransactionMonitored({ pipelineStage: meta.pipelineStage || 'Monitoring' });
  return {
    transactionId: tx.id, orphaned: false, currency: tx.currency, contrato: tx.name,
    monto: tx.originalAmount, saldoActual: balance,
    pctUtilizacion: balance !== null && tx.originalAmount > 0 ? balance / tx.originalAmount : null,
    concentracionPortafolio: Number.isFinite(concentration) ? concentration / 100 : null,
    pipelineStage: meta.pipelineStage || 'Monitoring', monitoringPaused: paused,
    estatus: paused ? 'Sin monitoreo' : meta.monitoringStatus || 'Sin estatus',
    analista: meta.analystName || '', ultimaActualizacion: meta.lastUpdate || '',
  };
}

// Una fila por ID. Se conservan las capturas manuales sin vínculo; nunca se enlazan por parecido de folio o nombre.
export function connectCrmTransactions(
  clientId: string,
  pipeline: MasterOrgPipelineMeta,
  transactions: Transaction[],
  metadata: Record<string, CrmTransactionMeta> = {},
  dispositions: Record<string, FacilityDisposition[]> = {},
): MasterOrgPipelineMeta {
  const own = [...new Map(transactions.filter(tx => tx.clientId === clientId).map(tx => [tx.id, tx])).values()];
  const stored = pipeline.monitoring || [];
  const linked = own.map(tx => ({
    ...stored.find(line => line.transactionId === tx.id),
    ...transactionMonitoringLine(tx, metadata[tx.id], dispositions[tx.id]),
  }));
  const ids = new Set(own.map(tx => tx.id));
  const historical = stored.filter(line => !line.transactionId || !ids.has(line.transactionId))
    .map(line => line.transactionId ? { ...line, orphaned: true, monitoringPaused: true, estatus: 'Sin monitoreo' } : line);
  return { ...pipeline, monitoring: [...linked, ...historical] };
}

// Vinculación explícita: conserva la captura original como antecedente, sin trasladar sus cifras al contrato.
export function linkCrmMonitoringLine(pipeline: MasterOrgPipelineMeta, index: number, transactionId: string): MasterOrgPipelineMeta {
  const original = pipeline.monitoring[index];
  if (!original || original.transactionId) return pipeline;
  const target = pipeline.monitoring.find(line => line.transactionId === transactionId);
  if (!target) return pipeline;
  return { ...pipeline, monitoring: pipeline.monitoring.filter((_, i) => i !== index).map(line => line === target
    ? { ...line, crmHistory: [...(line.crmHistory || []), original] } : line) };
}

// Permite corregir una vinculación sin perder la transacción ni la captura anterior.
export function unlinkCrmMonitoringHistory(pipeline: MasterOrgPipelineMeta, transactionId: string, historyIndex: number): MasterOrgPipelineMeta {
  const line = pipeline.monitoring.find(item => item.transactionId === transactionId);
  const original = line?.crmHistory?.[historyIndex];
  if (!original) return pipeline;
  return { ...pipeline, monitoring: [...pipeline.monitoring.map(item => item === line
    ? { ...item, crmHistory: item.crmHistory.filter((_, i) => i !== historyIndex) } : item), original] };
}

// Conserva el índice original para editar o vincular antecedentes sin alterar otra fila.
export function groupCrmMonitoringLines(lines: MonitoringLineMeta[]) {
  const entries = lines.map((line, index) => ({ line, index }));
  const hasTransactions = lines.some(line => !!line.transactionId && !line.orphaned);
  return [
    { id: 'current', title: 'Líneas actuales', entries: entries.filter(({ line }) => !!line.transactionId && !line.orphaned && !line.monitoringPaused) },
    { id: 'inactive', title: 'Transacciones cerradas o sin monitoreo', entries: entries.filter(({ line }) => !!line.transactionId && (line.orphaned || line.monitoringPaused)) },
    { id: 'manual', title: hasTransactions ? 'Capturas anteriores sin vincular' : 'Capturas manuales sin vincular', entries: entries.filter(({ line }) => !line.transactionId) },
  ];
}
