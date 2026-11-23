import type { Client } from '../db';
import { parseNullableFinancialNumber } from './numberParsing';
type Entry = Client['aforoHistory'][number];

export function aforoObservedRatio(entry?: Pick<Entry, 'value'>): number | null {
  const text = String(entry?.value ?? '').trim();
  if (!text || /^(N\/?D|N\/?A|sin dato|—|-)$/i.test(text)) return null;
  const value = parseNullableFinancialNumber(text.replace(/x$/i, ''));
  return value === null || value < 0 ? null : text.includes('%') ? value / 100 : value;
}
export function hasRecordedAforo(entry?: Pick<Entry, 'value'>): boolean {
  return aforoObservedRatio(entry) !== null;
}
export function hasEvaluatedAforo(entry?: Entry): boolean {
  return hasRecordedAforo(entry) && entry?.evaluated !== false;
}
// El analista puede decidir que un mes sin aforo compartido cuente como incumplimiento (sale «Sin dato» en rojo).
// Solo aplica mientras no haya un aforo registrado para ese mes: en cuanto se registra, manda el valor.
export function aforoMissingAsBreach(entry?: Entry): boolean {
  return !hasEvaluatedAforo(entry) && entry?.missingAsBreach === true;
}
export function recordedAforoStatus(entry?: Entry) {
  if (aforoMissingAsBreach(entry)) return 'incumple' as const;
  if (!hasEvaluatedAforo(entry)) return 'sin_dato' as const;
  return entry?.status === 'good' ? 'cumple' as const : entry?.status === 'bad' ? 'incumple' as const : 'alerta' as const;
}
// Una plantilla vacía no registra un aforo ni genera una alerta.
export function aforoHistoryForMonths(history: Entry[], months: string[], transactionId: string, allowLegacy: boolean, configured: boolean): Entry[] {
  const scoped = history.filter(item => transactionId ? item.transactionId === transactionId || (allowLegacy && !item.transactionId) : !item.transactionId);
  if (!configured && !scoped.some(hasEvaluatedAforo)) return [];
  return months.map(month => {
    const rows = scoped.filter(item => item.month.slice(0, 7) === month);
    const selected = rows.find(item => item.transactionId === transactionId) || rows[0];
    return selected ? { ...selected, month } : { month, value: '', status: 'warning', transactionId: transactionId || undefined };
  });
}

// Formato único del aforo en reportes y pantallas: veces con 2 decimales ("1.25x"). Acepta lo guardado como
// "124.71%", "1.2471", "1.25x"; un texto que no es número se muestra tal cual y vacío es «—».
export function formatAforoX(value?: string | number | null): string {
  if (value === null || value === undefined || String(value).trim() === '') return '—';
  if (typeof value === 'number') return Number.isFinite(value) ? `${value.toFixed(2)}x` : '—';
  const ratio = aforoObservedRatio({ value });
  return ratio === null ? String(value) : `${ratio.toFixed(2)}x`;
}

// Ícono del reporte para inversionistas: sin cifra, solo ✓ / ! / ✗. En o arriba del requerido es ✓; hasta 10% abajo es «!»;
// más de 10% abajo es ✗. Sin requerido, manda el estatus guardado.
export type InvestorAforoMark = 'good' | 'warning' | 'bad' | 'sin_dato' | 'sin_dato_incumple';
export const INVESTOR_AFORO_BAND = 0.10;
export function investorAforoMark(entry: Entry | undefined, required: string | number | null | undefined): InvestorAforoMark {
  if (aforoMissingAsBreach(entry)) return 'sin_dato_incumple';
  if (!hasEvaluatedAforo(entry)) return 'sin_dato';
  const observed = aforoObservedRatio(entry);
  const req = typeof required === 'number' ? required : aforoObservedRatio({ value: String(required ?? '') });
  if (observed === null || req === null || !(req > 0)) return entry!.status;
  const gap = (observed - req) / req;
  if (gap >= -1e-9) return 'good';
  return gap >= -INVESTOR_AFORO_BAND - 1e-9 ? 'warning' : 'bad';
}

// Último aforo registrado hasta el periodo del reporte (para mostrarlo aunque el mes del reporte no lo tenga).
export function lastReportedAforo(history: Entry[], upToMonth: string): Entry | null {
  return history.filter(h => hasEvaluatedAforo(h) && h.month.slice(0, 7) <= upToMonth.slice(0, 7)).sort((a, b) => a.month.localeCompare(b.month)).at(-1) ?? null;
}
