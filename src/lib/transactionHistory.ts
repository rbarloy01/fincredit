import { isClosedStage } from './crmPipeline';

export interface TransactionHistoryEvent {
  id: string;
  date: string;
  createdAt: string;
  type: 'default' | 'regularizacion' | 'comment' | 'status';
  text: string;
  status?: string;
}
export interface TransactionHistoryMeta {
  pipelineStage?: string;
  monitoringStatus?: string;
  monitoringHistory?: TransactionHistoryEvent[];
  closedAt?: string;
}

// El evento tiene fecha de ocurrencia y fecha de captura; nunca borra antecedentes al regularizar.
export function appendTransactionHistory<T extends TransactionHistoryMeta>(meta: T, event: TransactionHistoryEvent): T {
  if (!event.id || !/^\d{4}-\d{2}-\d{2}$/.test(event.date) || !Number.isFinite(Date.parse(event.date)) || new Date(`${event.date}T00:00:00Z`).toISOString().slice(0, 10) !== event.date || !event.text.trim()) throw new Error('Captura la fecha y el motivo o comentario del evento.');
  const history = [...(meta.monitoringHistory || [])];
  if (history.some(item => item.id === event.id)) throw new Error('Este evento ya está registrado.');
  const status = event.type === 'default' ? 'Default' : event.type === 'regularizacion' ? 'Cumplimiento' : event.type === 'status' ? event.status : undefined;
  history.push({ ...event, text: event.text.trim(), status });
  const latest = [...history].filter(item => item.status).sort((a, b) => b.date.localeCompare(a.date) || b.createdAt.localeCompare(a.createdAt))[0];
  return { ...meta, monitoringHistory: history, ...(!isClosedStage(meta.pipelineStage || '') && latest?.status ? { monitoringStatus: latest.status } : {}) };
}
