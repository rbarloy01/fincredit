import { isClosedStage } from './crmPipeline';

export interface TransactionMonitoringMeta {
  pipelineStage: string;
  monitoringStatus: string;
  closedAt?: string;
}

export type TransactionMonitoringMap = Record<string, Partial<TransactionMonitoringMeta>>;
export const transactionPipelineKey = (clientId: string) => `finmonitor_transaction_pipeline_meta_${clientId}`;

// Se deriva al leer; no modifica el estado histórico ni agrega columnas en la base de datos.
export function withTransactionMonitoring<T extends { id: string }>(transaction: T, meta: TransactionMonitoringMap): T & { monitoringPaused: boolean } {
  return { ...transaction, monitoringPaused: isClosedStage(meta[transaction.id]?.pipelineStage || '') };
}

export function withCovenantMonitoring<T extends { transactionId?: string }>(covenant: T, meta: TransactionMonitoringMap): T & { monitoringPaused: boolean } {
  return { ...covenant, monitoringPaused: !!covenant.transactionId && isClosedStage(meta[covenant.transactionId]?.pipelineStage || '') };
}

// Cerrar una transacción suspende su monitoreo aunque el cliente tenga otras líneas activas.
export function isTransactionMonitored(meta: Pick<TransactionMonitoringMeta, 'pipelineStage'>, clientMonitored = true): boolean {
  return clientMonitored && !isClosedStage(meta.pipelineStage);
}

export function transactionMonitoringStatus(meta: TransactionMonitoringMeta, clientMonitored = true): string {
  return isTransactionMonitored(meta, clientMonitored) ? meta.monitoringStatus : 'Sin monitoreo';
}

export function applyTransactionMonitoringUpdate<T extends TransactionMonitoringMeta>(current: T, updates: Partial<T>, clientMonitored = true): T {
  const next = { ...current, ...updates };
  // El estatus anterior queda como antecedente; no se presenta como incumplimiento vigente ni se cambia estando cerrado.
  if (!isTransactionMonitored(next, clientMonitored)) next.monitoringStatus = current.monitoringStatus;
  return next;
}
