import type { FinancialStatement_DB } from '../db';
import { statementsDuringLife, type FacilityLife } from './facilityLife';

type CalendarCut = FinancialStatement_DB & { missingFinancialStatement?: boolean };

// Calendario de evaluación, sin crear ni guardar estados financieros ficticios.
// Cada mes conserva sus propias fuentes; nunca se arrastra el dato del mes anterior.
// Regla de negocio (2026-10-26): un mes existe SOLO si tiene estado financiero o corte de loan tape (`sourceDates`). Los meses
// sin ninguna de las dos fuentes no se muestran ("si no hay LT de ese corte ni EEFF, el mes muere"); los créditos viejos dentro
// de un loan tape no crean cortes.
export function financialMonitoringCalendar(
  statements: FinancialStatement_DB[], clientId: string,
  life?: Pick<FacilityLife, 'start' | 'end' | 'status'> | null,
  sourceDates: string[] = [],
): CalendarCut[] {
  const actual = statements.filter(s => s.clientId === clientId).sort((a, b) => a.periodDate.localeCompare(b.periodDate));
  const scoped = life ? statementsDuringLife(actual, life) : actual;
  const dates = [...actual.map(s => s.periodDate), ...sourceDates].filter(d => /^\d{4}-(0[1-9]|1[0-2])-\d{2}$/.test(d)).sort();
  const tapeMonths = new Set(sourceDates.filter(d => /^\d{4}-(0[1-9]|1[0-2])-\d{2}$/.test(d)).map(d => d.slice(0, 7)));
  const closed = life?.end && life.status !== 'vigente' && life.status !== 'sin-fecha';
  const from = (life?.start || dates[0] || '').slice(0, 7);
  const to = (closed ? life!.end! : dates.at(-1) || '').slice(0, 7);
  if (!from || !to || from > to) return [];
  const result: CalendarCut[] = [];
  for (let month = from; month <= to;) {
    const [year, number] = month.split('-').map(Number);
    const periodDate = new Date(Date.UTC(year, number, 0)).toISOString().slice(0, 10);
    const cuts = scoped.filter(s => s.periodDate.slice(0, 7) === month);
    if (cuts.length) result.push(...cuts);
    else if (tapeMonths.has(month)) result.push({
      id: `monitoring-month:${clientId}:${month}`, clientId, periodDate,
      period: new Intl.DateTimeFormat('es-MX', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' }).format(new Date(`${periodDate}T12:00:00Z`)),
      missingFinancialStatement: true, uploadDate: '', fileName: '', rawLineItems: [],
      mappedData: {} as FinancialStatement_DB['mappedData'], extraAccounts: [],
    });
    month = new Date(Date.UTC(year, number, 1)).toISOString().slice(0, 7);
  }
  return result;
}

export const isMissingFinancialStatement = (statement: FinancialStatement_DB) =>
  Boolean((statement as CalendarCut).missingFinancialStatement);
