import type { FinancialStatement_DB } from '../db';
import { tapePortfolioCached } from './tapePortfolioCache';

// Corte de un mes que solo tiene loan tape (sin estado financiero). Sirve para medir los indicadores que salen del
// tape; los que necesitan cuentas del estado quedan sin dato (nunca se inventan).
export const TAPE_ONLY_CUT_PREFIX = 'tape-only:';

export function isTapeOnlyCut(stmt: Pick<FinancialStatement_DB, 'id'> & { missingFinancialStatement?: boolean }): boolean {
  return String(stmt.id || '').startsWith(TAPE_ONLY_CUT_PREFIX) || Boolean(stmt.missingFinancialStatement);
}

export function tapeOnlyCut(clientId: string, cutoff: string, fileName = ''): FinancialStatement_DB {
  const periodDate = cutoff.slice(0, 10);
  return {
    id: `${TAPE_ONLY_CUT_PREFIX}${clientId}:${periodDate.slice(0, 7)}`, clientId, periodDate,
    period: new Intl.DateTimeFormat('es-MX', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' }).format(new Date(`${periodDate}T12:00:00Z`)),
    fileName, documentType: 'loan_tape', rawLineItems: [], mappedData: {}, extraAccounts: [], uploadDate: '',
    missingFinancialStatement: true,
  } as unknown as FinancialStatement_DB;
}

// Cortes de loan tape más nuevos que el último estado financiero (lo más nuevo manda).
export function tapeCutsAfter(clientId: string | undefined, afterMonth: string): FinancialStatement_DB[] {
  if (!clientId) return [];
  const portfolio = tapePortfolioCached(clientId) || {};
  const byMonth = new Map<string, { cutoff: string; fileName: string }>();
  Object.values(portfolio).forEach(p => {
    const month = String(p?.cutoff || '').slice(0, 7);
    if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(month) || (afterMonth && month <= afterMonth)) return;
    const prev = byMonth.get(month);
    if (!prev || p.cutoff > prev.cutoff) byMonth.set(month, { cutoff: p.cutoff, fileName: p.fileName || '' });
  });
  return [...byMonth.values()].sort((a, b) => a.cutoff.localeCompare(b.cutoff)).map(p => tapeOnlyCut(clientId, p.cutoff, p.fileName));
}
