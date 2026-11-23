import type { LoanTape_DB } from '../db';
import { loanTapePeriodDate } from './loanTapeAnalytics';
import { classifyDpd } from './portfolioRules';

export type LifecycleLoanTape = Omit<LoanTape_DB, 'extractedData' | 'analystState'> & {
  periodDate: string;
  stats: { count: number; total: number; overdue: number; severe: number };
};

// Conserva los cálculos de la cronología y descarta las filas después de resumir cada archivo.
export function summarizeLifecycleLoanTape(tape: LoanTape_DB): LifecycleLoanTape {
  const data = tape.extractedData;
  const rows: any[] = Array.isArray(data?._standardized) ? data._standardized
    : Array.isArray(data?.rows) ? data.rows : Array.isArray(data) ? data : [];
  let total = 0;
  let overdue = 0;
  let severe = 0;
  for (const row of rows) {
    total += Number(row.outstanding_balance || row.balance || row.amount || 0);
    if (Number(row.days_overdue || row.dpd || 0) > 0) overdue++;
    if (classifyDpd(Number(row.days_overdue ?? row.dpd ?? 0)) === 'vencida') severe++;
  }
  const { extractedData: _data, analystState: _state, ...metadata } = tape;
  return {
    ...metadata,
    periodDate: loanTapePeriodDate(tape),
    stats: {
      count: rows.length || data?._analysis?.summary?.loan_count || 0,
      total: total || data?._analysis?.summary?.total_balance || 0,
      overdue,
      severe,
    },
  };
}
