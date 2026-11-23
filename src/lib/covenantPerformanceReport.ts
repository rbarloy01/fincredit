import type { Covenant_DB, FinancialStatement_DB } from '../db';
import { evaluateCovenantForStatement, prioritizedLatestCovenantPerformance } from './financialMetrics';

// El cumplimiento de un corte pasado se calcula sin reactivar el monitoreo actual.
export function historicalCovenantResult(covenant: Covenant_DB, statement: FinancialStatement_DB, siblings: FinancialStatement_DB[]) {
  return evaluateCovenantForStatement({ ...covenant, monitoringPaused: false }, statement, siblings);
}

// Pausar las alertas no elimina la evolución histórica del indicador.
export function covenantPerformanceReport(
  covenants: Covenant_DB[],
  statementsForCovenant: (covenant: Covenant_DB) => FinancialStatement_DB[],
  contractKeys: string[] = [],
) {
  const history = covenants.flatMap(covenant =>
    prioritizedLatestCovenantPerformance([{ ...covenant, monitoringPaused: false }], statementsForCovenant(covenant), contractKeys),
  ).sort((a, b) => a.priority - b.priority || a.covenantName.localeCompare(b.covenantName));
  const activeIds = new Set(covenants.filter(covenant => !covenant.monitoringPaused).map(covenant => covenant.id));
  return { history, monitored: history.filter(row => activeIds.has(row.covenantId)) };
}
