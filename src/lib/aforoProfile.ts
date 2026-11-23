// Perfil de la cartera prendada (vista corta, no el análisis completo del loan tape): ubicación, tasa, plazo,
// buckets de atraso y antecedentes de mora en tapes anteriores. Todo ponderado por el colateral que aporta cada
// crédito. Un campo que el tape no trae se muestra «sin dato»; nunca se rellena.

import type { StandardLoan } from './loanTapeAnalytics';
import { classifyDpd, DPD_BUCKET_DEFS, QUALITY_RULES } from './portfolioRules';
import { mexicanStateId } from './mexicoStates';
import { MEXICO_STATES } from './mexicoStatesGeo';
import { isRealLoanId } from './loanIdentity';

export interface ProfileLoan { row: StandardLoan; collateral: number; tranche?: string }
export interface ProfileSlice { label: string; collateral: number; count: number; pct: number }

export interface PriorDefault { loanId: string; client: string; maxDpd: number; cutoff: string; scope: 'credito' | 'cliente'; otherLoanId?: string }

export interface PledgedProfile {
  loans: number;
  collateral: number;
  byState: Array<{ name: string; collateral: number; count: number; pct: number }>;
  stateCoverage: number;            // share del colateral con estado identificado
  rate: { weighted: number | null; simple: number | null; coverage: number };
  term: { avgMonths: number | null; weightedMonths: number | null; weightedRemainingMonths: number | null; coverage: number };
  buckets: Array<{ label: string; collateral: number; count: number; pct: number }>;
  prior: { cutsChecked: string[]; loans: PriorDefault[]; clients: PriorDefault[] };
  maturities: ProfileSlice[];       // colateral por año de vencimiento
  rateBands: ProfileSlice[];        // colateral por rango de tasa
  topClients: ProfileSlice[];       // 10 clientes con más colateral
  tranches: ProfileSlice[];         // colateral por acta de prenda
}

const STATE_NAME = new Map(MEXICO_STATES.map(s => [s.id, s.name]));
const normClient = (s: unknown) => String(s ?? '').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^a-z0-9]+/g, ' ').replace(/\b(s a p i|sapi|s a|sa|de|c v|cv|s de r l|rl|sofom|enr|er)\b/g, ' ').replace(/\s+/g, ' ').trim();
const months = (from: string | null | undefined, to: string | null | undefined) => {
  if (!from || !to) return null;
  const a = Date.parse(from.slice(0, 10)), b = Date.parse(to.slice(0, 10));
  return Number.isFinite(a) && Number.isFinite(b) ? (b - a) / (86400000 * 30.4375) : null;
};
const fin = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : null);

export function originalTermMonths(r: StandardLoan): number | null {
  const t = fin(r.term_months);
  if (t !== null && t > 0) return t;
  const m = months(r.start_date, r.end_date);
  return m !== null && m > 0 ? m : null;
}

// Tasa del tape: fracción (0.25) o porcentaje (25) → fracción.
const rateOf = (r: StandardLoan) => { const v = fin(r.interest_rate); return v === null || v <= 0 ? null : v > 1 ? v / 100 : v; };

export function pledgedPortfolioProfile(loans: ProfileLoan[], cutoff: string, historyRows: StandardLoan[] = []): PledgedProfile {
  const total = loans.reduce((s, l) => s + l.collateral, 0);
  const share = (v: number) => (total > 0 ? v / total : 0);

  const states = new Map<string, { collateral: number; count: number }>();
  let stateKnown = 0;
  for (const l of loans) {
    const id = mexicanStateId(l.row.state);
    const name = id ? STATE_NAME.get(id) || id : 'Sin dato';
    if (id) stateKnown += l.collateral;
    const s = states.get(name) || { collateral: 0, count: 0 };
    s.collateral += l.collateral; s.count += 1; states.set(name, s);
  }
  const byState = [...states.entries()].map(([name, s]) => ({ name, ...s, pct: share(s.collateral) })).sort((a, b) => b.collateral - a.collateral);

  const weighted = (get: (r: StandardLoan) => number | null) => {
    let w = 0, sum = 0, n = 0, simple = 0;
    for (const l of loans) { const v = get(l.row); if (v === null) continue; n++; simple += v; if (l.collateral > 0) { w += l.collateral; sum += v * l.collateral; } }
    return { weighted: w > 0 ? sum / w : null, simple: n ? simple / n : null, coverage: share(loans.filter(l => get(l.row) !== null).reduce((s, l) => s + l.collateral, 0)) };
  };
  const rate = weighted(rateOf);
  const term = weighted(originalTermMonths);
  const remaining = weighted(r => { const m = months(cutoff, r.end_date); return m === null ? null : Math.max(0, m); });

  const bucketDefs = [...DPD_BUCKET_DEFS.map(b => ({ label: b.label, test: (d: number | null) => d !== null && d >= b.min && d <= b.max })), { label: 'Sin dato', test: (d: number | null) => d === null }];
  const buckets = bucketDefs.map(b => {
    const hit = loans.filter(l => b.test(fin(l.row.days_overdue)));
    const c = hit.reduce((s, l) => s + l.collateral, 0);
    return { label: b.label, collateral: c, count: hit.length, pct: share(c) };
  }).filter(b => b.count > 0 || b.label !== 'Sin dato');

  // Antecedentes: cortes anteriores al actual. Mora = más de 30 días (atrasada o vencida, portfolioRules).
  const past = historyRows.filter(r => r.file_date && r.file_date < cutoff && (!r.source_granularity || r.source_granularity === 'loan'));
  const cutsChecked = [...new Set(past.map(r => r.file_date as string))].sort();
  const worstByLoan = new Map<string, { dpd: number; cutoff: string }>();
  const worstByClient = new Map<string, { dpd: number; cutoff: string; loanId: string }>();
  for (const r of past) {
    const d = fin(r.days_overdue);
    if (d === null || d <= QUALITY_RULES.vigenteMaxDpd) continue;
    if (isRealLoanId(r)) { const k = String(r.loan_id).trim(); const w = worstByLoan.get(k); if (!w || d > w.dpd) worstByLoan.set(k, { dpd: d, cutoff: r.file_date as string }); }
    const c = normClient(r.client);
    if (c) { const w = worstByClient.get(c); if (!w || d > w.dpd) worstByClient.set(c, { dpd: d, cutoff: r.file_date as string, loanId: String(r.loan_id ?? '') }); }
  }
  const priorLoans: PriorDefault[] = [], priorClients: PriorDefault[] = [];
  const seenClients = new Set<string>();
  for (const l of loans) {
    const id = isRealLoanId(l.row) ? String(l.row.loan_id).trim() : '';
    const own = id ? worstByLoan.get(id) : undefined;
    if (own) priorLoans.push({ loanId: id, client: String(l.row.client ?? ''), maxDpd: own.dpd, cutoff: own.cutoff, scope: 'credito' });
    const c = normClient(l.row.client);
    const cw = c ? worstByClient.get(c) : undefined;
    if (cw && !seenClients.has(c) && cw.loanId !== id) {
      seenClients.add(c);
      priorClients.push({ loanId: id || '—', client: String(l.row.client ?? ''), maxDpd: cw.dpd, cutoff: cw.cutoff, scope: 'cliente', otherLoanId: cw.loanId || undefined });
    }
  }
  priorLoans.sort((a, b) => b.maxDpd - a.maxDpd); priorClients.sort((a, b) => b.maxDpd - a.maxDpd);

  const slices = (keyOf: (l: ProfileLoan) => string | null, order?: string[]) => {
    const m = new Map<string, { collateral: number; count: number }>();
    for (const l of loans) { const k = keyOf(l) ?? 'Sin dato'; const v = m.get(k) || { collateral: 0, count: 0 }; v.collateral += l.collateral; v.count += 1; m.set(k, v); }
    const out = [...m.entries()].map(([label, v]) => ({ label, ...v, pct: share(v.collateral) }));
    return order ? out.sort((a, b) => (order.indexOf(a.label) + 1 || 999) - (order.indexOf(b.label) + 1 || 999) || a.label.localeCompare(b.label)) : out.sort((a, b) => b.collateral - a.collateral);
  };
  const RATE_BANDS = ['< 18%', '18% – 22%', '22% – 26%', '26% – 30%', '≥ 30%', 'Sin dato'];
  const rateBand = (r: StandardLoan) => { const v = rateOf(r); if (v === null) return null; const p = v * 100; return p < 18 ? RATE_BANDS[0] : p < 22 ? RATE_BANDS[1] : p < 26 ? RATE_BANDS[2] : p < 30 ? RATE_BANDS[3] : RATE_BANDS[4]; };
  const maturities = slices(l => (l.row.end_date && /^\d{4}/.test(l.row.end_date) ? l.row.end_date.slice(0, 4) : null)).sort((a, b) => (a.label === 'Sin dato' ? 1 : b.label === 'Sin dato' ? -1 : a.label.localeCompare(b.label)));
  const rateBands = slices(l => rateBand(l.row), RATE_BANDS);
  const clientsAll = slices(l => (l.row.client ? String(l.row.client).trim() : null));
  const topClients = clientsAll.slice(0, 10);
  const tranches = loans.some(l => l.tranche) ? slices(l => l.tranche || null).sort((a, b) => a.label.localeCompare(b.label)) : [];

  return {
    maturities, rateBands, topClients, tranches,
    loans: loans.length, collateral: total, byState, stateCoverage: share(stateKnown),
    rate, term: { avgMonths: term.simple, weightedMonths: term.weighted, weightedRemainingMonths: remaining.weighted, coverage: term.coverage },
    buckets, prior: { cutsChecked, loans: priorLoans, clients: priorClients },
  };
}

export const priorDefaultLabel = (dpd: number) => (classifyDpd(dpd) === 'vencida' ? `Vencida (${dpd} días)` : `Atrasada (${dpd} días)`);
