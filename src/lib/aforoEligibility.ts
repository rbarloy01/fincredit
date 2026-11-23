// Criterios de elegibilidad del colateral, configurables por facility, y su verificación en cada corte.
//
// Reglas:
//  E1. Criterios por crédito (estado permitido, producto permitido, tasa mínima, plazo remanente máximo, saldo máximo
//      por crédito): un crédito que no cumple no es elegible y se dice por qué. Un dato que el tape no trae no se
//      inventa: el crédito queda «sin dato» para ese criterio y no es elegible (salvo que el criterio no aplique).
//  E2. Límites de concentración (máx. % del colateral elegible por estado, por un estado específico o por cliente):
//      se miden sobre el colateral elegible después de E1. Lo que excede el límite no cuenta como elegible (se descuenta
//      el exceso, no el crédito completo). Una sola pasada: el límite se mide contra el elegible antes de descontar.
//  E3. Cada criterio produce un renglón de verificación (límite, observado, cumple / incumple, monto descontado).

import type { StandardLoan } from './loanTapeAnalytics';
import { mexicanStateId } from './mexicoStates';
import { MEXICO_STATES } from './mexicoStatesGeo';

export interface EligibilityCriteria {
  allowedStates?: string[];                 // ids ISO (MX-JAL); vacío = todos
  maxStatePct?: number | null;              // 0..1, cualquier estado
  stateLimits?: Record<string, number>;     // id → 0..1, estado específico
  maxClientPct?: number | null;             // 0..1
  maxClientAmount?: number | null;          // tope en pesos por cliente (p. ej. 15% de la línea)
  maxClientFrom?: string | null;            // fecha desde la que aplica el tope por cliente
  minRate?: number | null;                  // fracción anual (0.18)
  maxRemainingMonths?: number | null;
  maxLoanBalance?: number | null;           // monto máximo por crédito (se compara el monto prendado)
  allowedProducts?: string[];               // texto del producto (normalizado); vacío = todos
  productLimits?: Record<string, number>;   // producto → máx. % del colateral elegible (p. ej. REESTRUCTURA 25%)
}

export interface EligibilityLoan { key: number; row: StandardLoan | undefined; collateral: number; eligible: boolean }
export interface EligibilityCheck { id: string; label: string; limit: string; observed: string; ok: boolean; excluded: number; loans: number; unknown?: boolean }
export interface EligibilityOutcome {
  reasons: Map<number, string>;             // créditos no elegibles por E1
  haircut: Map<number, number>;             // monto descontado por concentración (E2)
  checks: EligibilityCheck[];
  concentrationExcess: number;
}

export const STATE_NAMES = new Map(MEXICO_STATES.map(s => [s.id, s.name]));
export const stateName = (id: string) => STATE_NAMES.get(id) || id;
const norm = (s: unknown) => String(s ?? '').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/\s+/g, ' ').trim();
const fin = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : null);
const rateOf = (r: StandardLoan) => { const v = fin(r.interest_rate); return v === null || v <= 0 ? null : v > 1 ? v / 100 : v; };
const remainingMonths = (r: StandardLoan, cutoff: string) => {
  if (!r.end_date) return null;
  const a = Date.parse(cutoff), b = Date.parse(r.end_date.slice(0, 10));
  return Number.isFinite(a) && Number.isFinite(b) ? Math.max(0, (b - a) / (86400000 * 30.4375)) : null;
};
const p2 = (v: number) => `${(v * 100).toFixed(2)}%`;
const money = (v: number) => v.toLocaleString('es-MX', { style: 'currency', currency: 'MXN', maximumFractionDigits: 0 });

export const hasCriteria = (c?: EligibilityCriteria | null) => !!c && (
  !!c.allowedStates?.length || c.maxStatePct != null || !!Object.keys(c.stateLimits || {}).length || c.maxClientPct != null || c.maxClientAmount != null
  || c.minRate != null || c.maxRemainingMonths != null || c.maxLoanBalance != null || !!c.allowedProducts?.length || !!Object.keys(c.productLimits || {}).length);

export function evaluateEligibility(loans: EligibilityLoan[], criteria: EligibilityCriteria | null | undefined, cutoff: string): EligibilityOutcome {
  const reasons = new Map<number, string>();
  const haircut = new Map<number, number>();
  const checks: EligibilityCheck[] = [];
  if (!criteria || !hasCriteria(criteria)) return { reasons, haircut, checks, concentrationExcess: 0 };
  const candidates = loans.filter(l => l.eligible && l.row);

  // E1 — criterios por crédito
  const loanRule = (id: string, label: string, limit: string, fails: (r: StandardLoan) => string | null) => {
    let excluded = 0, count = 0;
    for (const l of candidates) {
      if (reasons.has(l.key)) continue;
      const why = fails(l.row!);
      if (why) { reasons.set(l.key, why); excluded += l.collateral; count += 1; }
    }
    checks.push({ id, label, limit, observed: count ? `${count} crédito(s) fuera` : 'Todos cumplen', ok: count === 0, excluded, loans: count });
  };
  if (criteria.allowedStates?.length) {
    const allowed = new Set(criteria.allowedStates);
    loanRule('estados', 'Estados permitidos', criteria.allowedStates.map(stateName).join(', '), r => {
      const id = mexicanStateId(r.state);
      return !id ? 'Estado sin dato' : allowed.has(id) ? null : `Estado no permitido (${stateName(id)})`;
    });
  }
  if (criteria.allowedProducts?.length) {
    const allowed = criteria.allowedProducts.map(norm);
    loanRule('productos', 'Productos permitidos', criteria.allowedProducts.join(', '), r => {
      const p = norm(r.loan_type);
      return !p ? 'Producto sin dato' : allowed.some(a => p.includes(a)) ? null : `Producto no permitido (${r.loan_type})`;
    });
  }
  if (criteria.minRate != null) {
    loanRule('tasa', 'Tasa mínima', p2(criteria.minRate), r => {
      const v = rateOf(r);
      return v === null ? 'Tasa sin dato' : v + 1e-9 >= criteria.minRate! ? null : `Tasa ${p2(v)} < ${p2(criteria.minRate!)}`;
    });
  }
  if (criteria.maxRemainingMonths != null) {
    loanRule('plazo', 'Plazo remanente máximo', `${criteria.maxRemainingMonths.toFixed(2)} meses`, r => {
      const m = remainingMonths(r, cutoff);
      return m === null ? 'Vencimiento sin dato' : m <= criteria.maxRemainingMonths! + 1e-9 ? null : `Plazo remanente ${m.toFixed(2)} meses`;
    });
  }
  if (criteria.maxLoanBalance != null) {
    // Se compara lo que aporta el crédito al colateral (monto prendado), no su saldo total.
    let excluded = 0, count = 0;
    for (const l of candidates) {
      if (reasons.has(l.key) || l.collateral <= criteria.maxLoanBalance + 0.005) continue;
      reasons.set(l.key, `Monto prendado ${money(l.collateral)} > ${money(criteria.maxLoanBalance)}`); excluded += l.collateral; count += 1;
    }
    checks.push({ id: 'saldo', label: 'Monto máximo por crédito', limit: money(criteria.maxLoanBalance), observed: count ? `${count} crédito(s) fuera` : 'Todos cumplen', ok: count === 0, excluded, loans: count });
  }

  // E2 — concentración sobre el elegible restante
  const pool = candidates.filter(l => !reasons.has(l.key));
  const base = pool.reduce((s, l) => s + l.collateral, 0);
  let concentrationExcess = 0;
  const cap = (id: string, label: string, groupOf: (r: StandardLoan) => string | null, limitFor: (g: string) => number | null, describe: (g: string) => string, limitText: string) => {
    const groups = new Map<string, EligibilityLoan[]>();
    for (const l of pool) { const g = groupOf(l.row!); if (g === null) continue; const arr = groups.get(g) || []; arr.push(l); groups.set(g, arr); }
    let excludedTotal = 0; const breaches: string[] = []; let worst = 0, worstName = '';
    for (const [g, ls] of groups) {
      const limit = limitFor(g); if (limit === null) continue;
      const sum = ls.reduce((s, l) => s + l.collateral, 0);
      const share = base > 0 ? sum / base : 0;
      if (share > worst) { worst = share; worstName = describe(g); }
      const excess = sum - limit * base;
      if (excess > 0.005) {
        breaches.push(`${describe(g)} ${p2(share)}`);
        excludedTotal += excess;
        // El exceso se reparte entre los créditos del grupo en proporción a su colateral.
        for (const l of ls) haircut.set(l.key, (haircut.get(l.key) || 0) + (sum > 0 ? excess * l.collateral / sum : 0));
      }
    }
    concentrationExcess += excludedTotal;
    checks.push({ id, label, limit: limitText, observed: breaches.length ? `Excede: ${breaches.join(', ')}` : worstName ? `Mayor: ${worstName} ${p2(worst)}` : base > 0 ? 'Ninguno en el colateral (0.00%)' : 'Sin dato', ok: !breaches.length, excluded: excludedTotal, loans: 0 });
  };
  const stateOf = (r: StandardLoan) => mexicanStateId(r.state);
  if (criteria.maxStatePct != null) cap('conc-estado', 'Concentración máxima por estado', stateOf, () => criteria.maxStatePct!, stateName, p2(criteria.maxStatePct));
  for (const [id, limit] of Object.entries(criteria.stateLimits || {})) {
    cap(`conc-${id}`, `Concentración máxima en ${stateName(id)}`, r => (stateOf(r) === id ? id : null), () => limit, stateName, p2(limit));
  }
  const noProduct = pool.length > 0 && pool.every(l => !norm(l.row!.loan_type));
  for (const [product, limit] of Object.entries(criteria.productLimits || {})) {
    const key = norm(product);
    // Sin columna de producto en el tape no se puede afirmar que cumple (nunca se inventa el dato).
    if (noProduct) { checks.push({ id: `conc-prod-${key}`, label: `Concentración máxima en ${product}`, limit: p2(limit), observed: 'Sin dato: el loan tape de este corte no trae producto', ok: true, unknown: true, excluded: 0, loans: 0 }); continue; }
    cap(`conc-prod-${key}`, `Concentración máxima en ${product}`, r => (norm(r.loan_type).includes(key) ? key : null), () => limit, () => product, p2(limit));
  }
  if (criteria.maxClientPct != null) cap('conc-cliente', 'Concentración máxima por cliente', r => (r.client ? norm(r.client) : null), () => criteria.maxClientPct!,
    g => pool.find(l => norm(l.row!.client) === g)?.row?.client || g, p2(criteria.maxClientPct));
  if (criteria.maxClientAmount != null && (!criteria.maxClientFrom || cutoff >= criteria.maxClientFrom)) {
    const groups = new Map<string, EligibilityLoan[]>();
    for (const l of pool) { const g = l.row!.client ? norm(l.row!.client) : null; if (!g) continue; const arr = groups.get(g) || []; arr.push(l); groups.set(g, arr); }
    let excludedTotal = 0; const breaches: string[] = []; let worst = 0, worstName = '';
    for (const ls of groups.values()) {
      const sum = ls.reduce((s, l) => s + l.collateral, 0);
      const name = String(ls[0].row!.client);
      if (sum > worst) { worst = sum; worstName = name; }
      const excess = sum - criteria.maxClientAmount;
      if (excess > 0.005) {
        breaches.push(`${name} ${money(sum)}`); excludedTotal += excess;
        for (const l of ls) haircut.set(l.key, (haircut.get(l.key) || 0) + excess * l.collateral / sum);
      }
    }
    concentrationExcess += excludedTotal;
    checks.push({ id: 'conc-cliente-monto', label: 'Monto máximo por cliente', limit: `${money(criteria.maxClientAmount)}${criteria.maxClientFrom ? ` desde ${criteria.maxClientFrom}` : ''}`, observed: breaches.length ? `Excede: ${breaches.join(', ')}` : worstName ? `Mayor: ${worstName} ${money(worst)}` : 'Sin dato', ok: !breaches.length, excluded: excludedTotal, loans: 0 });
  }
  return { reasons, haircut, checks, concentrationExcess };
}

// "40%", "0.4", "40" → 0.4
export function parsePct(input: string): number | null {
  const raw = String(input || '').trim().replace('%', '').replace(',', '.');
  if (!raw) return null;
  const n = Number(raw);
  if (!Number.isFinite(n) || n <= 0) return null;
  const v = n > 1 ? n / 100 : n;
  return v > 1 ? null : v;
}
