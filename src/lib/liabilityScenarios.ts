// Análisis adicionales de Pasivos Institucionales (2026-10-23). Todos trabajan sobre los pasivos con su tasa EFECTIVA
// (las líneas "TIIE + sobretasa" ya traen TIIE de Banxico + sobretasa, ver withEffectiveRates).
//   1. Escenarios de TIIE: tasa ponderada, costo anual y margen contra la cartera con choques de −100 a +300 pb.
//   2. Servicio de deuda 12 meses: capital (calendario proyectado) + intereses sobre el saldo de cada mes.
//   3. Muro de vencimientos por fondeador: capital que vence en cada uno de los próximos 8 trimestres.
//   4. Fija vs. variable: mezcla, tasa y plazo remanente de cada bloque.
import type { InstitutionalLiability_DB } from '../db/index';
import { projectPrincipal } from './institutionalLiabilitiesAnalytics';
import { parseRateFormula } from './referenceRates';

const MONTHS_ES = ['ene', 'feb', 'mar', 'abr', 'may', 'jun', 'jul', 'ago', 'sep', 'oct', 'nov', 'dic'];
const label = (asOf: Date, i: number) => { const d = new Date(asOf.getFullYear(), asOf.getMonth() + i, 1); return `${MONTHS_ES[d.getMonth()]}-${String(d.getFullYear()).slice(2)}`; };
const bal = (l: InstitutionalLiability_DB) => Math.max(0, l.currentBalance ?? 0);
const isVariable = (l: InstitutionalLiability_DB) => parseRateFormula(l.rateDescription) !== null;
const remainingMonths = (l: InstitutionalLiability_DB, asOf: Date) => {
  if (!l.maturityDate) return null;
  const t = Date.parse(l.maturityDate);
  return Number.isFinite(t) ? Math.max(0, (t - asOf.getTime()) / (86400000 * 30.44)) : null;
};

export const RATE_SHOCKS_BP = [-100, 0, 100, 200, 300];
export interface RateScenario { shockBp: number; waRate: number | null; annualInterest: number; deltaVsBase: number; spreadVsAsset: number | null; annualMargin: number | null }

export function rateScenarios(liabs: InstitutionalLiability_DB[], asset: { waRate: number | null; annualInterestIncome: number } | null = null, shocks = RATE_SHOCKS_BP): RateScenario[] {
  const rated = liabs.filter(l => l.interestRate !== null && bal(l) > 0);
  const weight = rated.reduce((s, l) => s + bal(l), 0);
  const rows = shocks.map(bp => {
    const interest = rated.reduce((s, l) => {
      let r = l.interestRate as number;
      const f = parseRateFormula(l.rateDescription);
      if (f) {
        r += bp / 10000;
        if (f.floor !== null && r < f.floor) r = f.floor;
        if (f.cap !== null && r > f.cap) r = f.cap;
      }
      return s + bal(l) * r;
    }, 0);
    const waRate = weight > 0 ? interest / weight : null;
    return {
      shockBp: bp, waRate, annualInterest: interest, deltaVsBase: 0,
      spreadVsAsset: asset?.waRate != null && waRate !== null ? asset.waRate - waRate : null,
      annualMargin: asset ? asset.annualInterestIncome - interest : null,
    };
  });
  const base = rows.find(r => r.shockBp === 0)?.annualInterest ?? 0;
  rows.forEach(r => { r.deltaVsBase = r.annualInterest - base; });
  return rows;
}

export interface DebtServiceRow { label: string; principal: number; interest: number; total: number; cumulative: number }
export function debtService12m(liabs: InstitutionalLiability_DB[], asOf: Date = new Date()): { rows: DebtServiceRow[]; unratedBalance: number; unscheduledBalance: number } {
  const H = 12;
  const principal = Array(H).fill(0), interest = Array(H).fill(0);
  let unratedBalance = 0, unscheduledBalance = 0;
  liabs.forEach(l => {
    const p = projectPrincipal(l, asOf, H);
    if (l.interestRate === null) unratedBalance += bal(l);
    if (!p) { unscheduledBalance += bal(l); return; }
    let open = bal(l);
    for (let i = 0; i < H; i++) {
      if (l.interestRate !== null && i > 0) interest[i] += open * (l.interestRate / 12);   // mes 0 = vencido / mes en curso: solo capital
      principal[i] += p[i]; open = Math.max(0, open - p[i]);
    }
  });
  let cum = 0;
  return {
    rows: principal.map((c, i) => { const total = c + interest[i]; cum += total; return { label: i === 0 ? `Vencido / ${label(asOf, 0)}` : label(asOf, i), principal: c, interest: interest[i], total, cumulative: cum }; }),
    unratedBalance, unscheduledBalance,
  };
}

export interface MaturityWall { quarters: string[]; lenders: Array<{ lender: string; amounts: number[]; total: number }>; totals: number[] }
export function maturityWallByLender(liabs: InstitutionalLiability_DB[], asOf: Date = new Date(), top = 6): MaturityWall {
  const H = 25;
  const quarters = Array.from({ length: 8 }, (_, q) => `T${q + 1} (${label(asOf, q * 3 + 1)})`);
  const by = new Map<string, number[]>();
  liabs.forEach(l => {
    const p = projectPrincipal(l, asOf, H);
    if (!p) return;
    const q = Array(8).fill(0);
    p.forEach((v, i) => { const qi = i === 0 ? 0 : Math.floor((i - 1) / 3); if (qi < 8) q[qi] += v; });
    const k = l.lenderName.trim();
    const acc = by.get(k) || Array(8).fill(0);
    q.forEach((v, i) => { acc[i] += v; });
    by.set(k, acc);
  });
  let lenders = [...by.entries()].map(([lender, amounts]) => ({ lender, amounts, total: amounts.reduce((a, b) => a + b, 0) })).filter(r => r.total > 0.5).sort((a, b) => b.total - a.total);
  if (lenders.length > top) {
    const rest = lenders.slice(top);
    lenders = [...lenders.slice(0, top), { lender: 'Otros', amounts: Array.from({ length: 8 }, (_, i) => rest.reduce((s, r) => s + r.amounts[i], 0)), total: rest.reduce((s, r) => s + r.total, 0) }];
  }
  return { quarters, lenders, totals: Array.from({ length: 8 }, (_, i) => lenders.reduce((s, r) => s + r.amounts[i], 0)) };
}

export interface RateMixRow { label: 'Fija' | 'Variable (TIIE)' | 'Sin tasa'; count: number; balance: number; pct: number; waRate: number | null; waRemainingMonths: number | null }
export function fixedVsVariable(liabs: InstitutionalLiability_DB[], asOf: Date = new Date()): RateMixRow[] {
  const total = liabs.reduce((s, l) => s + bal(l), 0);
  const groups: Record<RateMixRow['label'], InstitutionalLiability_DB[]> = { 'Fija': [], 'Variable (TIIE)': [], 'Sin tasa': [] };
  liabs.filter(l => bal(l) > 0).forEach(l => groups[isVariable(l) ? 'Variable (TIIE)' : l.interestRate !== null ? 'Fija' : 'Sin tasa'].push(l));
  return (Object.keys(groups) as RateMixRow['label'][]).map(k => {
    const g = groups[k]; const b = g.reduce((s, l) => s + bal(l), 0);
    const rated = g.filter(l => l.interestRate !== null); const rw = rated.reduce((s, l) => s + bal(l), 0);
    const termed = g.map(l => [l, remainingMonths(l, asOf)] as const).filter(([, m]) => m !== null); const tw = termed.reduce((s, [l]) => s + bal(l), 0);
    return {
      label: k, count: g.length, balance: b, pct: total > 0 ? b / total : 0,
      waRate: rw > 0 ? rated.reduce((s, l) => s + bal(l) * (l.interestRate as number), 0) / rw : null,
      waRemainingMonths: tw > 0 ? termed.reduce((s, [l, m]) => s + bal(l) * (m as number), 0) / tw : null,
    };
  }).filter(r => r.count > 0);
}
