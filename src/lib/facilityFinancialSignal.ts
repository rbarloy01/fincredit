import type { Covenant_DB, FinancialStatement_DB, Transaction } from '../db';
import { evaluateCovenantAuto, resolveCovenantThreshold } from './financialMetrics';
import { financialCovenantStatements } from './financialCovenantScope';
import type { FacilityDisposition } from './facilityLife';
import { isTransactionMonitored, withCovenantMonitoring, type TransactionMonitoringMap } from './transactionMonitoring';
import { covenantPeriodRules, resolveCovenantPeriod } from './covenantPeriodRules';

// La señal calculada se muestra separada del estado confirmado por el analista.
export function facilityFinancialSignal(
  transaction: Transaction,
  covenants: Covenant_DB[],
  statements: FinancialStatement_DB[],
  dispositions: Record<string, FacilityDisposition[]>,
  stages: TransactionMonitoringMap,
  clientMonitored = true,
) {
  const scoped = financialCovenantStatements({ transactionId: transaction.id }, statements, [transaction], dispositions, stages);
  const latest = [...scoped].sort((a, b) => a.periodDate.localeCompare(b.periodDate)).at(-1);
  const own = covenants.filter(c => {
    if (c.transactionId !== transaction.id || c.type !== 'financial') return false;
    const effective = latest ? resolveCovenantPeriod(c, latest.periodDate, latest.period).covenant : c;
    return (effective.operator !== 'none' && resolveCovenantThreshold(effective) !== null) || (!latest && covenantPeriodRules(c).some(rule => rule.applies && rule.operator !== 'none'));
  });
  if ((!stages[transaction.id]?.pipelineStage && transaction.monitoringPaused) || !isTransactionMonitored({ pipelineStage: stages[transaction.id]?.pipelineStage || '' }, clientMonitored)) {
    return { status: 'pausado' as const, total: own.length, breaches: 0, warnings: 0, missing: 0, level2: 0, excluded: 0 };
  }
  const results = own.map(c => evaluateCovenantAuto(withCovenantMonitoring(c, stages), scoped));
  const breaches = results.filter(r => r.status === 'incumple').length;
  const warnings = results.filter(r => r.status === 'alerta').length;
  const missing = results.filter(r => r.status === 'sin_dato').length;
  const excluded = results.filter(r => r.status === 'no_aplica').length;
  const level2 = results.filter(r => r.status === 'incumple' && r.breachLevel === 2).length;
  const status = !own.length ? 'sin_covenants' : breaches ? 'incumple' : warnings ? 'alerta' : missing ? 'sin_dato' : excluded === own.length ? 'no_aplica' : 'cumple';
  return { status, total: own.length, breaches, warnings, missing, level2, excluded };
}
