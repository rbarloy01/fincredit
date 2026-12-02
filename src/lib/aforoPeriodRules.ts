import type { Covenant_DB } from '../db';
import { computeAforo, parseRequiredRatio, type AforoCut, type AforoTerms, type AforoResult } from './aforo';
import { conditionValue, meetsCovenantLimit, resolveCovenantPeriod, withCovenantPeriodRules, type CovenantPeriodRule } from './covenantPeriodRules';
import { TAPE_REF_LABELS, tapeRefValue } from './tapePortfolioCache';
import { manualGate, resolveAforoTier, type CovenantGate } from './aforoTiers';

export function withAforoPeriodRules(covenant: Covenant_DB, rules: CovenantPeriodRule[]) {
  const normalized = rules.map(rule => {
    const ratio = parseRequiredRatio(rule.threshold);
    if (rule.applies && rule.operator !== 'none' && ratio === null) throw new Error('Captura un aforo positivo para cada vigencia, por ejemplo 1.3x o 130%.');
    const second = rule.level2.trim() ? parseRequiredRatio(rule.level2) : null;
    if (rule.applies && rule.operator !== 'none' && rule.level2.trim() && second === null) throw new Error('El aforo del segundo nivel debe ser positivo.');
    const conditional = rule.condition ? parseRequiredRatio(rule.condition.threshold) : null;
    if (rule.condition && conditional === null) throw new Error('Captura el aforo que aplica cuando se cumple la condición, por ejemplo 1.5x.');
    return { ...rule, threshold: ratio === null ? rule.threshold : String(ratio), level2: second === null ? rule.level2 : String(second), ...(rule.condition ? { condition: { ...rule.condition, threshold: String(conditional) } } : {}) };
  });
  return withCovenantPeriodRules(covenant, normalized);
}

export interface AforoRuleCondition { ref: string; label: string; operator: 'gt' | 'gte' | 'lt' | 'lte'; limit: number | null; value: number | null; met: boolean | null; baseRequired: number; conditionalRequired: number | null }

// El aforo oficial del reporte reemplaza razón, colateral requerido y estatus; filas y elegibilidad de FinMonitor se
// conservan como referencia (computedRatio) para conciliar.
// Numerador = colateral del reporte del fiduciario; denominador = saldo de la deuda del corte en FinMonitor cuando sale
// de disposiciones y pagos (el saldo del fiduciario a veces no trae el pago del mes o repite el del mes anterior).
// La razón del fiduciario queda como referencia (trusteeRatio).
export function withReportedAforo(result: AforoResult, rep: NonNullable<AforoCut['reported']>, debt?: { balance: number; source?: string }): AforoResult {
  const required = result.required;
  const op = result.requiredOperator || 'gte';
  const principal = debt?.source === 'disposiciones' && debt.balance > 0 ? debt.balance : rep.principal;
  const ratio = principal !== rep.principal && principal > 0 ? rep.collateral / principal : rep.ratio;
  const requiredCollateral = required !== null ? required * principal : null;
  const status = required === null ? result.status : meetsCovenantLimit(ratio, op, required) ? 'cumple' : 'incumple';
  return { ...result, totals: { ...result.totals, eligible: rep.collateral }, computedEligible: result.totals.eligible, computedRatio: result.ratio, ratio, trusteeRatio: rep.ratio, debtUsed: principal, requiredCollateral, excess: requiredCollateral !== null ? rep.collateral - requiredCollateral : null, status: result.status === 'no_aplica' || result.status === 'pausado' ? result.status : status, reported: rep };
}

const OP_TEXT = { gt: '>', gte: '≥', lt: '<', lte: '≤' } as const;
const pctOrX = (ref: string, v: number) => (/imor|vencida_originated16$|ratio/.test(ref) || Math.abs(v) < 1 ? `${(v * 100).toFixed(2)}%` : v.toLocaleString('es-MX', { maximumFractionDigits: 2 }));
// "IMOR 16 = 0.91% (condición > 7.50% no se cumple) → se exige 1.35x"
export function aforoConditionText(c: AforoRuleCondition): string {
  const x = (n: number | null) => (n === null ? '—' : `${n.toFixed(2)}x`);
  const cond = `${OP_TEXT[c.operator]} ${c.limit === null ? '—' : pctOrX(c.ref, c.limit)}`;
  if (c.met === null) return `${c.label}: sin dato en el loan tape del corte → se exige ${x(c.conditionalRequired)} (no se puede confirmar ${x(c.baseRequired)})`;
  return `${c.label} = ${c.value === null ? '—' : pctOrX(c.ref, c.value)} (${cond} ${c.met ? 'se cumple' : 'no se cumple'}) → se exige ${x(c.met ? c.conditionalRequired : c.baseRequired)}`;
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
  let lax = rule ? (applicable && rule.operator !== 'none' ? parseRequiredRatio(rule.threshold) : null) : base.requiredRatio;
  // Límite condicionado al loan tape del corte (p. ej. IMOR 16 > 7.5% → 1.5x). Sin dato del indicador no se puede
  // confirmar el límite bajo: se exige el de la condición (el más estricto) y se dice.
  let condition: AforoRuleCondition | undefined;
  if (rule?.condition && applicable && rule.operator !== 'none' && lax !== null) {
    const c = rule.condition;
    // El IMOR 16 del reporte oficial manda sobre el del loan tape cuando la condición es sobre el IMOR 16.
    const value = c.ref === 'tape:imor16' && cut.reported?.imor16 != null ? cut.reported.imor16 : tapeRefValue(covenant?.clientId, cut.cutoff, c.ref);
    const limit = conditionValue(c.value);
    const met = value === null || limit === null ? null : meetsCovenantLimit(value, c.operator, limit);
    const raised = parseRequiredRatio(c.threshold);
    condition = { ref: c.ref, label: c.ref === 'tape:imor16' && cut.reported?.imor16 != null ? `IMOR 16 del reporte del fiduciario${cut.reported.imor16Label ? ` (${cut.reported.imor16Label})` : ''}` : TAPE_REF_LABELS[c.ref] || c.ref, operator: c.operator, limit, value, met, baseRequired: lax, conditionalRequired: raised };
    if ((met === true || met === null) && raised !== null) lax = raised;
  }
  const tier = resolveAforoTier(lax, strict, operator, effectiveGate);
  const computed = { ...computeAforo({ ...cut, termsSnapshot: { ...base, requiredRatio: tier.required, requiredOperator: operator } }, terms, rows), tier, ...(condition ? { condition } : {}) };
  const result = cut.reported ? withReportedAforo(computed, cut.reported, { balance: cut.debtBalance, source: cut.debtSource }) : computed;
  if (!applicable) return { ...result, status: 'no_aplica' };
  if (!rule || result.status !== 'incumple' || !rule.level2.trim() || result.ratio === null) return result;
  const second = parseRequiredRatio(rule.level2);
  return { ...result, breachLevel: second !== null && !meetsCovenantLimit(result.ratio, rule.operator, second) ? 2 : 1 };
}
