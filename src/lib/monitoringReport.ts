import type { Transaction } from '../db';

// A saved historical selection must not silently turn the current report off.
// Closed facilities remain available through the explicit report selector.
export function defaultReportTransactionId(transactions: Pick<Transaction, 'id' | 'monitoringPaused'>[], savedId = ''): string {
  const saved = transactions.find(tx => tx.id === savedId);
  return (saved && !saved.monitoringPaused ? saved : transactions.find(tx => !tx.monitoringPaused) || saved || transactions[0])?.id || '';
}

export function fitReportPage(width: number, height: number, pageWidth = 210, pageHeight = 297, margin = 8) {
  if (!(width > 0) || !(height > 0)) throw new Error('El reporte no tiene dimensiones válidas.');
  const scale = Math.min((pageWidth - 2 * margin) / width, (pageHeight - 2 * margin) / height);
  return { width: width * scale, height: height * scale, x: (pageWidth - width * scale) / 2, y: margin };
}

export function reportMonitoringPeriods(anchor: string, frequency: 'mensual' | 'trimestral' | 'semestral' | 'anual', count = 6): string[] {
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(anchor)) return [];
  const step = { mensual: 1, trimestral: 3, semestral: 6, anual: 12 }[frequency];
  const [year, month] = anchor.split('-').map(Number);
  return Array.from({ length: count }, (_, index) => new Date(Date.UTC(year, month - 1 - index * step, 1)).toISOString().slice(0, 7));
}

import type { Client, Covenant_DB, FinancialStatement_DB } from '../db';
import { evaluateCovenantForStatement } from './financialMetrics';
import { aforoObservedRatio, hasEvaluatedAforo, recordedAforoStatus } from './aforoMonitoring';
import { resolveCovenantPeriod } from './covenantPeriodRules';
import { tapePointForPeriod } from './tapePortfolioCache';

const MONTH_RE = /^\d{4}-(0[1-9]|1[0-2])$/;

// Último mes con dato del cliente: estado financiero o loan tape, el que sea más reciente
// (un tape de octubre manda aunque el último estado financiero sea de septiembre).
export function latestDataMonth(statementMonths: Array<string | undefined>, tapeMonths: Array<string | undefined>): string {
  return [...statementMonths, ...tapeMonths].map(m => String(m || '').slice(0, 7)).filter(m => MONTH_RE.test(m)).sort().at(-1) || '';
}

// Mes con estado financiero o tape más reciente que no pasa del periodo del reporte.
export function latestDataMonthUpTo(statementMonths: Array<string | undefined>, tapeMonths: Array<string | undefined>, upTo: string): string {
  const limit = String(upTo || '').slice(0, 7);
  return latestDataMonth([...statementMonths, ...tapeMonths].filter(m => !MONTH_RE.test(limit) || String(m || '').slice(0, 7) <= limit), []);
}

// Mes con loan tape pero sin estado financiero: solo se pueden medir los indicadores que salen del tape;
// los que necesitan cuentas del estado quedan sin dato (nunca se inventan).
function tapeOnlyStatement(clientId: string, period: string): FinancialStatement_DB | null {
  const point = tapePointForPeriod(clientId, `${period}-01`);
  if (!point) return null;
  return { id: `tape:${clientId}:${period}`, clientId, period, periodDate: point.cutoff.slice(0, 10), fileName: point.fileName || '', documentType: 'loan_tape', rawLineItems: [], mappedData: {}, extraAccounts: [], uploadDate: '' } as unknown as FinancialStatement_DB;
}

// Aforo has its own recorded cuts. A missing financial statement must not erase it.
export function reportCovenantEvaluation(cov: Covenant_DB, period: string, statements: FinancialStatement_DB[], scopedAforoHistory: Client['aforoHistory']): { value: number | null; status: string } {
  if (cov.formula !== 'aforo:facility') {
    const statement = statements.filter(item => item.periodDate.slice(0, 7) === period).sort((a, b) => b.periodDate.localeCompare(a.periodDate))[0]
      || tapeOnlyStatement(cov.clientId, period);
    if (!statement) return { value: null, status: cov.monitoringPaused ? 'pausado' : 'sin_dato' };
    const result = evaluateCovenantForStatement(cov, statement, statements);
    // Sin estado financiero un indicador que no sale del tape no tiene valor: sin dato, nunca "cumple".
    return result.value === null && statement.id.startsWith('tape:') && !cov.monitoringPaused ? { value: null, status: 'sin_dato' } : result;
  }
  const resolved = resolveCovenantPeriod(cov, period, period);
  if (!resolved.applicable) return { value: null, status: cov.monitoringPaused ? 'pausado' : 'no_aplica' };
  const entry = scopedAforoHistory.find(item => item.month.slice(0, 7) === period && (!item.transactionId || item.transactionId === cov.transactionId));
  const value = aforoObservedRatio(entry);
  return { value, status: cov.monitoringPaused ? 'pausado' : hasEvaluatedAforo(entry) || entry?.missingAsBreach ? recordedAforoStatus(entry) : 'sin_dato' };
}
