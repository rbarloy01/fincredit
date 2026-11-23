import type { Covenant_DB } from '../db';
import { computeAforo, parseRequiredRatio, type AforoCut, type AforoTerms, type AforoResult } from './aforo';
import { meetsCovenantLimit, resolveCovenantPeriod, withCovenantPeriodRules, type CovenantPeriodRule } from './covenantPeriodRules';
import { manualGate, resolveAforoTier, type CovenantGate } from './aforoTiers';

export function withAforoPeriodRules(covenant: Covenant_DB, rules: CovenantPeriodRule[]) {
  const normalized = rules.map(rule => {
    const ratio = parseRequiredRatio(rule.threshold);
    if (rule.applies && rule.operator !== 'none' && ratio === null) throw new Error('Captura un aforo positivo para cada vigencia, por ejemplo 1.3x o 130%.');
    const second = rule.level2.trim() ? parseRequiredRatio(rule.level2) : null;
    if (rule.applies && rule.operator !== 'none' && rule.level2.trim() && second === null) throw new Error('El aforo del segundo nivel debe ser positivo.');
    return { ...rule, threshold: ratio === null ? rule.threshold : String(ratio), level2: second === null ? rule.level2 : String(second) };
  });
  return withCovenantPeriodRules(covenant, normalized);
}

// La vigencia cambia el límite; la cartera, deuda y elegibilidad guardadas siguen siendo las del corte.
// Niveles (aforoTiers): el límite de la vigencia es el laxo; si hay aforo estricto y los covenants no están
// confirmados en cumplimiento, se exige el estricto. Un corte puede fijar el resultado de covenants (override).
export function computeAforoForPeriod(cut: AforoCut, terms: AforoTerms, rows: Parameters<typeof computeAforo>[2], covenant?: Covenant_DB, gate?: CovenantGate | null): AforoResult {
  const snap = cut.termsSnapshot ?? terms;
  // Los criterios de elegibilidad son contractuales: siempre se usan los vigentes de la facility (si los hay).
  const base = terms.criteria ? { ...snap, criteria: terms.criteria } : snap;
  const strict = base.strictRatio ?? terms.strictRatio ?? null;
  const effectiveGate = cut.covenantGateOverride ? manualGate(cut.covenantGateOverride, gate ?? cut.covenantGate) : gate ?? cut.covenantGate ?? null;
  const resolved = covenant && covenant.transactionId === cut.transactionId ? resolveCovenantPeriod(covenant, cut.cutoff, cut.cutoff) : null;
  const rule = resolved?.rule;
  const applicable = resolved?.applicable ?? true;
  const operator = rule ? rule.operator : base.requiredOperator;
  const lax = rule ? (applicable && rule.operator !== 'none' ? parseRequiredRatio(rule.threshold) : null) : base.requiredRatio;
  const tier = resolveAforoTier(lax, strict, operator, effectiveGate);
  const result = { ...computeAforo({ ...cut, termsSnapshot: { ...base, requiredRatio: tier.required, requiredOperator: operator } }, terms, rows), tier };
  if (!applicable) return { ...result, status: 'no_aplica' };
  if (!rule || result.status !== 'incumple' || !rule.level2.trim() || result.ratio === null) return result;
  const second = parseRequiredRatio(rule.level2);
  return { ...result, breachLevel: second !== null && !meetsCovenantLimit(result.ratio, rule.operator, second) ? 2 : 1 };
}
