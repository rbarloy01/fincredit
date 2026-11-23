import type { LoanTape_DB } from '../db/index';
import { loanTapeFileDates, parseDate, standardizeLoanTape, type MappingOverrides, type StandardLoan } from './loanTapeAnalytics';
import { reimportFromSource } from './loanTapeImport';

// Las cargas anteriores pueden guardar filas originales, filas estándar o solo las tablas de origen.
// La fecha de subida nunca sustituye una fecha de corte desconocida.
export function availableAforoSources(tapes: LoanTape_DB[], clientId: string, overrides: MappingOverrides = {}) {
  return tapes.filter(t => t.clientId === clientId).map(t => {
    const data = t.extractedData;
    let rows: StandardLoan[] = [];
    let problem = '';
    try {
      if (Array.isArray(data?._standardized) && data._standardized.length) rows = data._standardized;
      else {
        const raw = Array.isArray(data) ? data : Array.isArray(data?.rows) ? data.rows : [];
        if (raw.length) rows = raw.every(r => r && typeof r === 'object' && 'outstanding_balance' in r)
          ? raw : standardizeLoanTape(raw, t.fileName, overrides).standardized;
        else if (Array.isArray(data?._source) && data._source.length) rows = reimportFromSource(t, overrides)?.standardized || [];
      }
      const explicitDates = [...new Set(rows.map(r => parseDate(r.file_date)).filter(Boolean))];
      const fallbackDates = loanTapeFileDates(t).map(parseDate).filter(Boolean);
      const dates = explicitDates.length ? explicitDates : [...new Set(fallbackDates)];
      const fallback = dates.length === 1 ? dates[0] : null;
      rows = rows.filter(r => !r.source_granularity || r.source_granularity === 'loan')
        .map(r => ({ ...r, file_date: parseDate(r.file_date) || fallback }));
      if (!rows.length) problem = 'Sin detalle por crédito. Revisa o reprocesa este archivo en Loan tapes.';
      else if (rows.every(r => !r.file_date)) problem = 'Sin fecha de corte identificable. Corrige la fecha del archivo en Loan tapes.';
    } catch (error) {
      problem = `No se pudo interpretar este archivo: ${error instanceof Error ? error.message : String(error)}`;
    }
    return { id: t.id, name: t.name || t.fileName, fileName: t.fileName, rows, problem,
      cutoffs: [...new Set(rows.map(r => r.file_date).filter((date): date is string => !!date))].sort() };
  });
}
