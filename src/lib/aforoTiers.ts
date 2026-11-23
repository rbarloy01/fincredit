// Niveles de aforo: un límite laxo mientras los demás covenants de la facility se cumplen y un límite estricto en
// cuanto alguno falla.
//
// Reglas:
//  N1. Laxo = el límite de aforo de la vigencia del corte (o el base). Estricto = `strictRatio` de los términos.
//  N2. Se exige el estricto si algún covenant de la facility incumple en el corte; también si no se puede confirmar
//      que cumplen (sin dato): el aforo laxo solo se concede con los covenants confirmados. Así reproduce el criterio
//      manual del analista en CAPEM (1.20x con covenants en cumplimiento; 1.50x en otro caso).
//  N3. Qué cuenta para el corte: los covenants financieros con límite de la facility (excepto el propio aforo),
//      medidos con el último estado financiero con fecha ≤ corte; el estatus manual del covenant; y la bitácora
//      mensual (hacer / no hacer y revisiones) del mes del corte, que prevalece por ser revisión del analista.
//  N4. El analista puede fijar el resultado en un corte (cumplen / incumplen); queda guardado en el corte.

import type { Covenant_DB, FinancialStatement_DB } from '../db';
import type { ComplianceLog } from './covenantCompliance';
import { evaluateCovenantForStatement, resolveCovenantThreshold } from './financialMetrics';
import { covenantPeriodRules, resolveCovenantPeriod } from './covenantPeriodRules';
import { AFORO_FACILITY_FORMULA } from './aforoFacilities';

export type CovenantGateStatus = 'cumplen' | 'incumplen' | 'sin_dato';

export interface CovenantGate {
  status: CovenantGateStatus;
  source: 'auto' | 'manual';
  statementDate: string | null;
  failing: string[];
  missing: string[];
  passing: string[];
}

export interface AforoTier {
  lax: number | null;
  strict: number | null;
  applied: 'laxo' | 'estricto' | null;
  gate: CovenantGate | null;
  required: number | null;
}

const isAforoCovenant = (c: Covenant_DB) => c.formula === AFORO_FACILITY_FORMULA || /\baforo\b/i.test(c.name);

export function covenantGateForCut(input: {
  covenants: Covenant_DB[];
  statements: FinancialStatement_DB[];
  log?: ComplianceLog;
  transactionId: string;
  cutoff: string;
}): CovenantGate {
  const { covenants, statements, log = {}, transactionId, cutoff } = input;
  const month = cutoff.slice(0, 7);
  const stmt = [...statements].filter(s => s.periodDate && s.periodDate.slice(0, 10) <= cutoff).sort((a, b) => a.periodDate.localeCompare(b.periodDate)).at(-1) || null;
  const failing: string[] = [], missing: string[] = [], passing: string[] = [];
  for (const c of covenants) {
    if (c.transactionId !== transactionId || isAforoCovenant(c)) continue;
    const reviewed = log[c.id]?.[month];
    if (reviewed) {
      if (reviewed.status === 'incumple') failing.push(c.name);
      else if (reviewed.status === 'cumple') passing.push(c.name);
      continue;
    }
    if (c.type !== 'financial') continue;   // hacer / no hacer solo cuentan con revisión del mes
    const effective = stmt ? resolveCovenantPeriod(c, stmt.periodDate, stmt.period).covenant : c;
    const hasLimit = (effective.operator !== 'none' && resolveCovenantThreshold(effective) !== null) || covenantPeriodRules(c).some(r => r.applies && r.operator !== 'none');
    if (!hasLimit) continue;
    const manual = c.complianceStatus?.startsWith('manual:') ? c.complianceStatus.slice(7) : '';
    if (manual === 'incumple') { failing.push(c.name); continue; }
    if (manual === 'cumple' || manual === 'alerta') { passing.push(c.name); continue; }
    if (!stmt) { missing.push(c.name); continue; }
    const r = evaluateCovenantForStatement(c, stmt, statements);
    if (r.status === 'incumple') failing.push(c.name);
    else if (r.status === 'cumple' || r.status === 'alerta') passing.push(c.name);
    else if (r.status === 'sin_dato') missing.push(c.name);
  }
  const status: CovenantGateStatus = failing.length ? 'incumplen' : missing.length ? 'sin_dato' : 'cumplen';
  return { status, source: 'auto', statementDate: stmt?.periodDate?.slice(0, 10) || null, failing, missing, passing };
}

export function manualGate(status: 'cumplen' | 'incumplen', auto?: CovenantGate | null): CovenantGate {
  return { status, source: 'manual', statementDate: auto?.statementDate ?? null, failing: auto?.failing ?? [], missing: auto?.missing ?? [], passing: auto?.passing ?? [] };
}

const stricter = (operator: string | undefined, a: number, b: number) => (operator === 'lt' || operator === 'lte' ? a < b : a > b);

// N1-N2. Sin límite estricto capturado, el aforo tiene un solo nivel.
export function resolveAforoTier(lax: number | null, strict: number | null | undefined, operator: string | undefined, gate: CovenantGate | null | undefined): AforoTier {
  const s = strict ?? null;
  if (s === null || lax === null || operator === 'none') return { lax, strict: s, applied: lax === null ? null : 'laxo', gate: gate ?? null, required: lax };
  const useStrict = !gate || gate.status !== 'cumplen';
  return { lax, strict: s, applied: useStrict ? 'estricto' : 'laxo', gate: gate ?? null, required: useStrict ? s : lax };
}

export function validateStrictRatio(lax: number | null, strict: number | null, operator: string | undefined): string | null {
  if (strict === null) return null;
  if (lax === null) return 'Captura primero el aforo base (laxo).';
  if (!stricter(operator, strict, lax)) return operator === 'lt' || operator === 'lte' ? 'El aforo estricto debe ser menor que el laxo.' : 'El aforo estricto debe ser mayor que el laxo.';
  return null;
}

export const GATE_LABEL: Record<CovenantGateStatus, string> = {
  cumplen: 'Covenants en cumplimiento',
  incumplen: 'Algún covenant incumple',
  sin_dato: 'Covenants sin confirmar',
};
