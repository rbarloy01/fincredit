// Bitácora de comentarios por línea (facility) y periodo. Se guarda como un JSON en client_settings (sin migración).
//
//  - 'analista': el comentario del analista para ese corte. Es el que sale en la primera hoja del reporte.
//    Uno por línea × periodo; editarlo lo reemplaza, los de otros periodos quedan como historial.
//  - 'interno': notas cuantitativas / generadas por la app o por IA. Se guardan con el mismo detalle pero
//    NUNCA salen en el reporte; se consultan en Company Overview.
import { db } from '../db/index';

export type LineCommentKind = 'analista' | 'interno';

export interface LineComment {
  id: string;
  transactionId: string;
  period: string; // YYYY-MM
  kind: LineCommentKind;
  text: string;
  author: string;
  createdAt: string;
  updatedAt: string;
}

export const lineCommentsKey = (clientId: string) => `finmonitor_line_comments_${clientId}`;

const newId = () => (globalThis.crypto?.randomUUID?.() || `lc_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`);

export function normalizeLineComments(saved: unknown): LineComment[] {
  if (!Array.isArray(saved)) return [];
  return saved.filter((c): c is LineComment => !!c && typeof c === 'object'
    && typeof (c as LineComment).text === 'string'
    && ((c as LineComment).kind === 'analista' || (c as LineComment).kind === 'interno')
    && /^\d{4}-\d{2}$/.test(String((c as LineComment).period)));
}

export async function loadLineComments(clientId: string): Promise<LineComment[]> {
  return normalizeLineComments(await db.getClientSetting<LineComment[]>(clientId, lineCommentsKey(clientId), []));
}

export async function saveLineComments(clientId: string, comments: LineComment[]): Promise<void> {
  await db.setClientSetting(clientId, lineCommentsKey(clientId), comments);
}

const sameLine = (c: LineComment, transactionId: string) => (c.transactionId || '') === (transactionId || '');

/** Comentario del analista de esa línea y ese periodo (el que va en el reporte), si existe. */
export function analystCommentFor(comments: LineComment[], transactionId: string, period: string): LineComment | undefined {
  return comments.find(c => c.kind === 'analista' && sameLine(c, transactionId) && c.period === period);
}

/** Reemplaza (o borra, si el texto queda vacío) el comentario del analista de la línea y el periodo. */
export function upsertAnalystComment(comments: LineComment[], input: { transactionId: string; period: string; text: string; author: string }): LineComment[] {
  const now = new Date().toISOString();
  const existing = analystCommentFor(comments, input.transactionId, input.period);
  const rest = comments.filter(c => c !== existing);
  if (!input.text.trim()) return rest;
  return [...rest, existing
    ? { ...existing, text: input.text, author: input.author || existing.author, updatedAt: now }
    : { id: newId(), transactionId: input.transactionId, period: input.period, kind: 'analista', text: input.text, author: input.author, createdAt: now, updatedAt: now }];
}

export function addInternalNote(comments: LineComment[], input: { transactionId: string; period: string; text: string; author: string }): LineComment[] {
  if (!input.text.trim()) return comments;
  const now = new Date().toISOString();
  return [...comments, { id: newId(), transactionId: input.transactionId, period: input.period, kind: 'interno', text: input.text.trim(), author: input.author, createdAt: now, updatedAt: now }];
}

export function removeLineComment(comments: LineComment[], id: string): LineComment[] {
  return comments.filter(c => c.id !== id);
}

/** Más reciente primero: periodo y luego fecha de captura. */
export function sortLineComments(comments: LineComment[]): LineComment[] {
  return [...comments].sort((a, b) => b.period.localeCompare(a.period) || b.updatedAt.localeCompare(a.updatedAt));
}
