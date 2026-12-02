// Score / Calificación Axcess (metodología de C&R, skill "score-axcess"), calculado por corte para la línea de vida.
//
//   · Score de indicador: 1 + 9 × (ancla_1 − valor) / (ancla_1 − ancla_10), acotado a [1, 10]. bin: 1 → 10, 0 → 1.
//   · Valor vacío = NR: su peso se reparte dentro del rubro; un rubro con más de 40% de su peso en NR no se califica y su
//     peso de etapa se reparte entre los rubros calificados. Nunca se inventa un dato.
//   · Total = Σ rubro × peso de la etapa (0 sin transacciones … 4 más de 18 meses desde la 1ª disposición).
//   · Calificación AAA(ax)…C(ax); ajustes del comité acotados a ±2 notches; un veto "No pasa" deja la calificación Vetada.
//   · Perspectiva: Δ total contra el corte de ~6 meses antes ≥ +0.5 Positiva, ≤ −0.5 Negativa; con veto, Observación negativa.
//
// Los cortes son solo meses con estado financiero o loan tape (misma regla que Indicadores financieros). Indicadores que
// la app puede medir se calculan solos; el resto (Regulatorio, Mgmt, aforo…) los captura el analista con mes de vigencia.

import type { Client, Covenant_DB, FinancialStatement_DB, InstitutionalLiability_DB } from '../db/index';
import { evaluateCovenantForStatement, getMetric, standardRatios } from './financialMetrics';
import type { TapePortfolio, TapePortfolioPoint } from './tapePortfolioCache';
import type { LiabilitySnapshot } from './liabilityHistory';

export type Rubro = 'Financiero' | 'Regulatorio' | 'Mgmt' | 'Transaccional';
export const RUBROS: Rubro[] = ['Financiero', 'Regulatorio', 'Mgmt', 'Transaccional'];
export type IndicatorFmt = 'pct' | 'x' | 'x3' | 'd' | 'n0' | 'n1' | 'bin';

export interface ScoreIndicatorDef {
  id: string; rubro: Rubro; name: string; formula: string; source: string;
  a10: number; a1: number; weight: number; fmt: IndicatorFmt; auto: boolean;
}

// Metodología aprobada (plantilla_score_axcess.xlsx, hoja "indicadores"). No cambiar anclas ni pesos sin C&R.
export const SCORE_INDICATORS: ScoreIndicatorDef[] = [
  { id: 'imor', rubro: 'Financiero', name: 'IMOR', formula: 'Cartera vencida / cartera total', source: 'Loan tape del corte; si no hay, EEFF', a10: 0.015, a1: 0.1, weight: 0.15, fmt: 'pct', auto: true },
  { id: 'imor_ajustado', rubro: 'Financiero', name: 'IMOR ajustado', formula: '(Vencida + castigos 12m) / (cartera + castigos 12m)', source: 'Captura (EEFF, LT)', a10: 0.025, a1: 0.14, weight: 0.1, fmt: 'pct', auto: false },
  { id: 'cobertura', rubro: 'Financiero', name: 'Cobertura de estimaciones', formula: 'Estimaciones preventivas / cartera vencida', source: 'EEFF', a10: 1.5, a1: 0.6, weight: 0.1, fmt: 'x', auto: true },
  { id: 'roa', rubro: 'Financiero', name: 'ROA', formula: 'Utilidad neta anualizada / activo total', source: 'EEFF', a10: 0.04, a1: 0, weight: 0.1, fmt: 'pct', auto: true },
  { id: 'roe', rubro: 'Financiero', name: 'ROE', formula: 'Utilidad neta anualizada / capital contable', source: 'EEFF', a10: 0.2, a1: 0, weight: 0.1, fmt: 'pct', auto: true },
  { id: 'eficiencia', rubro: 'Financiero', name: 'Índice de eficiencia', formula: 'Gastos de administración / margen financiero', source: 'EEFF', a10: 0.4, a1: 0.9, weight: 0.1, fmt: 'pct', auto: true },
  { id: 'capitalizacion', rubro: 'Financiero', name: 'Capitalización', formula: 'Capital contable / activo total', source: 'EEFF', a10: 0.3, a1: 0.1, weight: 0.1, fmt: 'pct', auto: true },
  { id: 'apalancamiento', rubro: 'Financiero', name: 'Apalancamiento', formula: 'Pasivo total / capital contable', source: 'EEFF', a10: 2, a1: 8, weight: 0.05, fmt: 'x', auto: true },
  { id: 'brecha_liquidez', rubro: 'Financiero', name: 'Brecha de liquidez 0–90d', formula: '(Activos − pasivos que vencen en 90d) / activo total', source: 'Captura (analíticos, pasivos)', a10: 0.1, a1: -0.15, weight: 0.1, fmt: 'pct', auto: false },
  { id: 'conc_fondeo', rubro: 'Financiero', name: 'Concentración de fondeo', formula: 'Saldo del fondeador principal / pasivo con costo', source: 'Pasivos institucionales del corte', a10: 0.2, a1: 0.8, weight: 0.05, fmt: 'pct', auto: true },
  { id: 'conc_cartera', rubro: 'Financiero', name: 'Concentración de cartera', formula: 'Saldo top 10 acreditados / cartera total', source: 'Loan tape del corte', a10: 0.08, a1: 0.4, weight: 0.05, fmt: 'pct', auto: true },
  { id: 'pld', rubro: 'Regulatorio', name: 'Hallazgos PLD', formula: 'Coincidencias en listas + observaciones de auditoría PLD', source: 'Captura (Syntage, auditoría PLD)', a10: 0, a1: 3, weight: 0.25, fmt: 'n0', auto: false },
  { id: 'opinion_32d', rubro: 'Regulatorio', name: 'Opinión 32-D', formula: 'Positiva = 1, negativa = 0', source: 'Captura (SAT / Syntage)', a10: 1, a1: 0, weight: 0.15, fmt: 'bin', auto: false },
  { id: 'buro', rubro: 'Regulatorio', name: 'Atraso máximo en buró', formula: 'Días de atraso máximo de la PM en 24 meses', source: 'Captura (Buró de crédito)', a10: 0, a1: 90, weight: 0.2, fmt: 'd', auto: false },
  { id: 'redeco', rubro: 'Regulatorio', name: 'Quejas REDECO', formula: 'Quejas 12m por cada 1,000 créditos vigentes', source: 'Captura (CONDUSEF, LT)', a10: 0.5, a1: 5, weight: 0.1, fmt: 'n1', auto: false },
  { id: 'litigios', rubro: 'Regulatorio', name: 'Contingencia por litigios', formula: 'Monto en litigio / capital contable', source: 'Captura (Syntage, notas)', a10: 0, a1: 0.15, weight: 0.15, fmt: 'pct', auto: false },
  { id: 'gravamenes', rubro: 'Regulatorio', name: 'Gravámenes no revelados', formula: 'Cartera con gravamen no reportado / cartera total', source: 'Captura (RUG / Syntage)', a10: 0, a1: 0.1, weight: 0.15, fmt: 'pct', auto: false },
  { id: 'experiencia', rubro: 'Mgmt', name: 'Experiencia directiva', formula: 'Años promedio en crédito del equipo directivo', source: 'Captura (notas de analistas)', a10: 15, a1: 3, weight: 0.2, fmt: 'n0', auto: false },
  { id: 'consejeros', rubro: 'Mgmt', name: 'Consejeros independientes', formula: 'Independientes / total de consejeros', source: 'Captura (actas)', a10: 0.3, a1: 0, weight: 0.2, fmt: 'pct', auto: false },
  { id: 'rotacion', rubro: 'Mgmt', name: 'Rotación de directivos', formula: 'Salidas de directivos clave en 12 meses', source: 'Captura (reporte trimestral)', a10: 0, a1: 3, weight: 0.15, fmt: 'n0', auto: false },
  { id: 'oportunidad', rubro: 'Mgmt', name: 'Oportunidad de información', formula: 'Días promedio entre fecha límite y entrega', source: 'Captura (control de entregas)', a10: 5, a1: 45, weight: 0.2, fmt: 'd', auto: false },
  { id: 'compromiso', rubro: 'Mgmt', name: 'Compromiso accionario', formula: 'Aportaciones de capital 24m / capital contable', source: 'EEFF (capital social + aportaciones + prima, contra 24 meses antes)', a10: 0.15, a1: 0, weight: 0.1, fmt: 'pct', auto: true },
  { id: 'politicas', rubro: 'Mgmt', name: 'Políticas de crédito y cobranza', formula: 'Hallazgos abiertos en revisión de políticas', source: 'Captura (visita, notas)', a10: 0, a1: 8, weight: 0.15, fmt: 'n0', auto: false },
  { id: 'puntualidad', rubro: 'Transaccional', name: 'Puntualidad de pagos', formula: 'Pagos a Axcess en fecha / pagos exigibles (12 meses)', source: 'Historial de pagos del cliente', a10: 1, a1: 0.9, weight: 0.25, fmt: 'pct', auto: true },
  { id: 'holgura_aforo', rubro: 'Transaccional', name: 'Holgura de aforo', formula: 'Aforo promedio / aforo mínimo contractual', source: 'Captura (reporte de aforo)', a10: 1.1, a1: 1, weight: 0.2, fmt: 'x3', auto: false },
  { id: 'dias_bajo_aforo', rubro: 'Transaccional', name: 'Días bajo aforo', formula: 'Días con aforo bajo el mínimo en 6 meses', source: 'Captura (reporte de aforo)', a10: 0, a1: 30, weight: 0.15, fmt: 'd', auto: false },
  { id: 'covenants', rubro: 'Transaccional', name: 'Cumplimiento de covenants', formula: 'Covenants cumplidos / covenants exigibles', source: 'Covenants con límite evaluados en el corte', a10: 1, a1: 0.5, weight: 0.2, fmt: 'pct', auto: true },
  { id: 'cartera_cedida', rubro: 'Transaccional', name: 'Calidad de cartera cedida', formula: 'IMOR cartera cedida / IMOR cartera total', source: 'Captura (LT, fideicomiso)', a10: 0.5, a1: 1.5, weight: 0.1, fmt: 'x', auto: false },
  { id: 'sustituciones', rubro: 'Transaccional', name: 'Sustituciones de cartera', formula: 'Saldo sustituido 6m / cartera cedida', source: 'Captura (reporte de fideicomiso)', a10: 0.02, a1: 0.25, weight: 0.1, fmt: 'pct', auto: false },
];

export const STAGE_WEIGHTS: Record<number, Record<Rubro, number>> = {
  0: { Financiero: 0.333, Regulatorio: 0.333, Mgmt: 0.334, Transaccional: 0 },
  1: { Financiero: 0.30, Regulatorio: 0.30, Mgmt: 0.30, Transaccional: 0.10 },
  2: { Financiero: 0.30, Regulatorio: 0.30, Mgmt: 0.25, Transaccional: 0.15 },
  3: { Financiero: 0.30, Regulatorio: 0.30, Mgmt: 0.20, Transaccional: 0.20 },
  4: { Financiero: 0.30, Regulatorio: 0.30, Mgmt: 0.15, Transaccional: 0.25 },
};
export const STAGE_LABELS = ['Sin transacciones', '1ª disposición a 6 meses', '6 a 12 meses', '12 a 18 meses', 'Más de 18 meses'];

export const RATING_SCALE: Array<[number, string]> = [
  [9.0, 'AAA'], [8.5, 'AA+'], [8.0, 'AA'], [7.5, 'AA-'], [7.0, 'A+'], [6.5, 'A'], [6.0, 'A-'], [5.5, 'BBB+'], [5.0, 'BBB'], [4.5, 'BBB-'],
  [4.0, 'BB+'], [3.5, 'BB'], [3.0, 'BB-'], [2.5, 'B+'], [2.0, 'B'], [1.5, 'B-'], [1.0, 'C'],
];

export const SCORE_VETOS = [
  { id: 'efos', name: 'Lista 69-B SAT (EFOS/EDOS)', source: 'SAT / Syntage' },
  { id: 'pld_listas', name: 'Listas PLD (OFAC, UIF, PEP)', source: 'Syntage' },
  { id: 'opinion_32d_neg', name: 'Opinión de cumplimiento 32-D negativa', source: 'SAT' },
  { id: 'fraude', name: 'Fraude o información falsa', source: 'Analistas' },
  { id: 'evento_axcess', name: 'Evento de incumplimiento con Axcess', source: 'Fideicomiso' },
  { id: 'imor_8', name: 'IMOR mayor a 8%', source: 'Automático (IMOR del corte)' },
];

// ── Capturas del analista (client_settings) ───────────────────────────────────────────────────────────────────────────
export const SCORE_MANUAL_KEY = 'score_axcess_manual';
export interface ManualValue { month: string; value: number | null; note?: string; by?: string; at?: string }   // vigente desde `month`
export interface ManualVeto { month: string; status: 'pasa' | 'no_pasa'; note?: string; by?: string; at?: string }
export interface ManualAdjustment { month: string; concept: string; notches: number; justification: string; by?: string; at?: string }
export interface ScoreManualStore { values: Record<string, ManualValue[]>; vetos: Record<string, ManualVeto[]>; adjustments: ManualAdjustment[] }
export const emptyManualStore = (): ScoreManualStore => ({ values: {}, vetos: {}, adjustments: [] });

const asOf = <T extends { month: string }>(list: T[] | undefined, month: string): T | null =>
  (list || []).filter(e => e.month <= month).sort((a, b) => a.month.localeCompare(b.month)).at(-1) || null;

// ── Cálculo ────────────────────────────────────────────────────────────────────────────────────────────────────────────
export interface ScoreInputs {
  statements: FinancialStatement_DB[];
  tapePortfolio?: TapePortfolio;
  topTenShare?: Record<string, number>;          // cutoff → saldo top 10 acreditados / cartera (si se calculó del tape)
  covenants?: Covenant_DB[];
  paymentHistory?: Client['paymentHistory'];
  firstDisposition?: string | null;             // YYYY-MM-DD
  liabilitySnapshots?: LiabilitySnapshot[];
  currentLiabilities?: InstitutionalLiability_DB[];
  manual?: ScoreManualStore;
}

export interface IndicatorResult { def: ScoreIndicatorDef; value: number | null; score: number | null; effectiveWeight: number; origin: 'auto' | 'manual' | 'nr'; note?: string }
export interface RubroResult { rubro: Rubro; score: number | null; nrWeight: number; stageWeight: number; effectiveStageWeight: number }
export interface VetoResult { id: string; name: string; status: 'pasa' | 'no_pasa' | 'sin_dato'; origin: 'auto' | 'manual'; note?: string }
export interface CutScore {
  cutoff: string; month: string; stage: number; indicators: IndicatorResult[]; rubros: RubroResult[];
  total: number | null; baseRating: string | null; notches: number; rating: string | null; vetoed: boolean; vetos: VetoResult[];
  coverage: number;                              // % del peso total con dato
  preliminary: boolean;                          // menos de la mitad del peso con dato: la calificación es preliminar
  perspective: 'Positiva' | 'Estable' | 'Negativa' | 'Observación negativa' | 'Sin historia';
  sources: { statement: boolean; tape: boolean };
}

export function indicatorScore(def: Pick<ScoreIndicatorDef, 'a10' | 'a1' | 'fmt'>, value: number | null): number | null {
  if (value === null || Number.isNaN(value)) return null;
  if (def.fmt === 'bin') return value >= 1 ? 10 : 1;
  if (def.a1 === def.a10) return value === def.a10 ? 10 : 1;
  const raw = 1 + 9 * (def.a1 - value) / (def.a1 - def.a10);
  if (!Number.isFinite(raw)) return raw > 0 ? 10 : 1;
  return Math.max(1, Math.min(10, raw));
}

export function ratingFor(total: number | null, notches = 0): string | null {
  if (total === null) return null;
  const idx = RATING_SCALE.findIndex(([min]) => total >= min);
  const base = idx === -1 ? RATING_SCALE.length - 1 : idx;
  const adj = Math.max(0, Math.min(RATING_SCALE.length - 1, base - Math.max(-2, Math.min(2, notches))));
  return RATING_SCALE[adj][1];
}

const monthsBetween = (a: string, b: string) => (Number(b.slice(0, 4)) - Number(a.slice(0, 4))) * 12 + Number(b.slice(5, 7)) - Number(a.slice(5, 7));
export function stageFor(firstDisposition: string | null | undefined, cutoff: string): number {
  if (!firstDisposition || firstDisposition > cutoff) return 0;
  const m = monthsBetween(firstDisposition, cutoff);
  return m <= 6 ? 1 : m <= 12 ? 2 : m <= 18 ? 3 : 4;
}

const ratio = (stmt: FinancialStatement_DB, key: string, siblings: FinancialStatement_DB[]) => standardRatios(stmt, siblings).find(r => r.key === key)?.value ?? null;
const div = (a: number | null, b: number | null) => (a === null || b === null || b === 0 ? null : a / b);
const tapeUsable = (p?: TapePortfolioPoint) => !!p && p.balance > 0 && (p.balance - p.sinDato) / p.balance >= 0.8;

function equityContributions(stmt: FinancialStatement_DB): number | null {
  const items = stmt.rawLineItems.filter(i => i.statementType === 'balance_general' && typeof i.value === 'number');
  const pick = (re: RegExp) => items.filter(i => re.test(i.name.toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, ''))).reduce((a, i) => a + (i.value as number), 0);
  const found = items.some(i => /capital social|aportaciones|prima/.test(i.name.toLowerCase()));
  return found ? pick(/^(capital social|aportaciones para futuros|prima)/) : null;
}

function autoValue(id: string, cut: string, stmt: FinancialStatement_DB | null, siblings: FinancialStatement_DB[], inp: ScoreInputs): { value: number | null; note?: string } {
  const tape = inp.tapePortfolio?.[cut] || Object.values(inp.tapePortfolio || {}).find(p => p.cutoff.slice(0, 7) === cut.slice(0, 7));
  switch (id) {
    case 'imor': {
      if (tapeUsable(tape)) return { value: tape!.vencida / tape!.balance, note: `Loan tape ${tape!.fileName}` };
      if (!stmt) return { value: null };
      const v = div(getMetric(stmt, 'pastDuePortfolio'), getMetric(stmt, 'managedPortfolio') ?? getMetric(stmt, 'loanPortfolio'));
      return { value: v, note: v === null ? undefined : 'Estados financieros' };
    }
    case 'cobertura': return { value: stmt ? ratio(stmt, 'past_due_coverage', siblings) : null };
    case 'roa': return { value: stmt ? ratio(stmt, 'roa', siblings) : null };
    case 'roe': {
      if (!stmt) return { value: null };
      const eq = getMetric(stmt, 'equity');
      if (eq !== null && eq <= 0) return { value: -Infinity, note: 'Capital contable negativo' };
      return { value: ratio(stmt, 'roe', siblings) };
    }
    case 'eficiencia': {
      if (!stmt) return { value: null };
      const g = getMetric(stmt, 'adminSellingOperatingExpenses'), m = getMetric(stmt, 'adjustedFinancialMargin');
      if (g === null || m === null) return { value: null };
      if (m <= 0) return { value: Infinity, note: 'Margen financiero negativo' };
      return { value: Math.abs(g) / m };
    }
    case 'capitalizacion': return { value: stmt ? div(getMetric(stmt, 'equity'), getMetric(stmt, 'totalAssets')) : null };
    case 'apalancamiento': {
      if (!stmt) return { value: null };
      const l = getMetric(stmt, 'totalLiabilities'), e = getMetric(stmt, 'equity');
      if (l === null || e === null) return { value: null };
      return e <= 0 ? { value: Infinity, note: 'Capital contable negativo' } : { value: l / e };
    }
    case 'conc_fondeo': {
      const snap = (inp.liabilitySnapshots || []).find(s => s.cutoff.slice(0, 7) === cut.slice(0, 7));
      const lines = snap ? snap.lines.map(l => ({ lender: l.lender, balance: l.balance })) : null;
      const latestCut = cut >= (inp.statements.map(s => s.periodDate).concat(Object.keys(inp.tapePortfolio || {})).sort().at(-1) || '');
      const current = !lines && latestCut ? (inp.currentLiabilities || []).map(l => ({ lender: l.lenderName, balance: l.currentBalance || 0 })) : null;
      const src = lines || current;
      if (!src || !src.length) return { value: null };
      const by = new Map<string, number>();
      src.forEach(l => by.set(l.lender.trim().toLowerCase(), (by.get(l.lender.trim().toLowerCase()) || 0) + (l.balance || 0)));
      const total = [...by.values()].reduce((a, b) => a + b, 0);
      return total > 0 ? { value: Math.max(...by.values()) / total, note: snap ? `Historial de pasivos ${snap.cutoff}` : 'Pasivos vigentes' } : { value: null };
    }
    case 'conc_cartera': {
      const v = inp.topTenShare?.[cut] ?? Object.entries(inp.topTenShare || {}).find(([k]) => k.slice(0, 7) === cut.slice(0, 7))?.[1];
      return { value: v ?? null, note: v === undefined ? undefined : 'Loan tape del corte' };
    }
    case 'compromiso': {
      if (!stmt) return { value: null };
      const now = equityContributions(stmt);
      const before = siblings.filter(s => { const m = monthsBetween(s.periodDate, stmt.periodDate); return m >= 22 && m <= 26; }).sort((a, b) => Math.abs(monthsBetween(a.periodDate, stmt.periodDate) - 24) - Math.abs(monthsBetween(b.periodDate, stmt.periodDate) - 24))[0];
      const prev = before ? equityContributions(before) : null;
      const eq = getMetric(stmt, 'equity');
      if (now === null || prev === null || eq === null || eq <= 0) return { value: null };
      return { value: Math.max(0, now - prev) / eq, note: `Contra ${before!.periodDate}` };
    }
    case 'puntualidad': {
      const from = `${Number(cut.slice(0, 4)) - 1}-${cut.slice(5, 7)}`;
      const due = (inp.paymentHistory || []).filter(p => p.month > from && p.month <= cut.slice(0, 7) && (p.principalStatus !== 'none' || p.interestStatus !== 'none'));
      if (!due.length) return { value: null };
      const onTime = due.filter(p => !['unpaid', 'late'].includes(p.principalStatus) && !['unpaid', 'late'].includes(p.interestStatus)).length;
      return { value: onTime / due.length, note: `${onTime} de ${due.length} pagos en 12 meses` };
    }
    case 'covenants': {
      if (!stmt) return { value: null };
      const res = (inp.covenants || []).filter(c => c.type === 'financial' && !c.monitoringPaused && c.operator !== 'none' && c.threshold !== '' && c.threshold !== null)
        .map(c => evaluateCovenantForStatement(c, stmt)).filter(r => r.status === 'cumple' || r.status === 'incumple' || r.status === 'alerta');
      if (!res.length) return { value: null };
      const ok = res.filter(r => r.status !== 'incumple').length;
      return { value: ok / res.length, note: `${ok} de ${res.length} covenants con límite` };
    }
    default: return { value: null };
  }
}

export function scoreCut(cutoff: string, inp: ScoreInputs): Omit<CutScore, 'perspective'> {
  const month = cutoff.slice(0, 7);
  const sorted = [...inp.statements].sort((a, b) => a.periodDate.localeCompare(b.periodDate));
  const stmt = sorted.filter(s => s.periodDate.slice(0, 7) === month).at(-1) || null;
  const tape = Object.values(inp.tapePortfolio || {}).some(p => p.cutoff.slice(0, 7) === month);
  const manual = inp.manual || emptyManualStore();
  const stage = stageFor(inp.firstDisposition, cutoff);
  const sw = STAGE_WEIGHTS[stage];

  const raw = SCORE_INDICATORS.map(def => {
    const m = asOf(manual.values[def.id], month);
    if (m) return { def, value: m.value, origin: m.value === null ? 'nr' as const : 'manual' as const, note: m.note };
    if (def.auto) { const a = autoValue(def.id, cutoff, stmt, sorted, inp); return { def, value: a.value, origin: a.value === null ? 'nr' as const : 'auto' as const, note: a.note }; }
    return { def, value: null, origin: 'nr' as const, note: undefined };
  });

  const rubros: RubroResult[] = RUBROS.map(rubro => {
    const list = raw.filter(r => r.def.rubro === rubro);
    const total = list.reduce((a, r) => a + r.def.weight, 0) || 1;
    const nrWeight = list.filter(r => r.value === null).reduce((a, r) => a + r.def.weight, 0) / total;
    const rated = list.filter(r => r.value !== null);
    const rw = rated.reduce((a, r) => a + r.def.weight, 0);
    const score = nrWeight > 0.4 || rw === 0 ? null : rated.reduce((a, r) => a + (indicatorScore(r.def, r.value) as number) * r.def.weight, 0) / rw;
    return { rubro, score, nrWeight, stageWeight: sw[rubro], effectiveStageWeight: 0 };
  });
  const ratedStage = rubros.filter(r => r.score !== null && r.stageWeight > 0).reduce((a, r) => a + r.stageWeight, 0);
  rubros.forEach(r => { r.effectiveStageWeight = r.score !== null && ratedStage > 0 ? r.stageWeight / ratedStage : 0; });
  const total = ratedStage > 0 ? rubros.reduce((a, r) => a + (r.score ?? 0) * r.effectiveStageWeight, 0) : null;

  const indicators: IndicatorResult[] = raw.map(r => {
    const rub = rubros.find(x => x.rubro === r.def.rubro)!;
    const list = raw.filter(x => x.def.rubro === r.def.rubro && x.value !== null);
    const rw = list.reduce((a, x) => a + x.def.weight, 0);
    const effectiveWeight = r.value === null || rub.score === null || rw === 0 ? 0 : (r.def.weight / rw) * rub.effectiveStageWeight;
    return { def: r.def, value: r.value, score: indicatorScore(r.def, r.value), effectiveWeight, origin: r.origin, note: r.note };
  });

  const imor = indicators.find(i => i.def.id === 'imor')!.value;
  const vetos: VetoResult[] = SCORE_VETOS.map(v => {
    if (v.id === 'imor_8') return { id: v.id, name: v.name, status: imor === null ? 'sin_dato' : imor > 0.08 ? 'no_pasa' : 'pasa', origin: 'auto', note: imor === null ? undefined : `IMOR ${(imor * 100).toFixed(2)}%` };
    const m = asOf(manual.vetos[v.id], month);
    return { id: v.id, name: v.name, status: m ? m.status : 'sin_dato', origin: 'manual', note: m?.note };
  });
  const vetoed = vetos.some(v => v.status === 'no_pasa');
  const notches = Math.max(-2, Math.min(2, (manual.adjustments || []).filter(a => a.month <= month).reduce((a, x) => a + (x.notches || 0), 0)));
  const coverage = indicators.reduce((a, i) => a + (i.value === null ? 0 : i.def.weight * sw[i.def.rubro]), 0) / RUBROS.reduce((a, r) => a + sw[r], 0);
  const baseRating = ratingFor(total);
  return {
    cutoff, month, stage, indicators, rubros, total, baseRating, notches,
    rating: vetoed ? 'V' : ratingFor(total, notches), vetoed, vetos, coverage, preliminary: coverage < 0.5, sources: { statement: !!stmt, tape },
  };
}

// Línea de vida: un corte por mes con estado financiero o loan tape, en orden; perspectiva contra el corte de ~6 meses antes.
export function scoreLifeline(inp: ScoreInputs): CutScore[] {
  const months = new Map<string, string>();
  inp.statements.forEach(s => { const m = s.periodDate.slice(0, 7); if (!months.has(m) || s.periodDate > months.get(m)!) months.set(m, s.periodDate); });
  Object.values(inp.tapePortfolio || {}).forEach(p => { const m = p.cutoff.slice(0, 7); if (!months.has(m)) months.set(m, p.cutoff); });
  const cuts = [...months.values()].sort().map(c => scoreCut(c, inp));
  return cuts.map((c, i) => {
    let perspective: CutScore['perspective'] = 'Sin historia';
    const back = cuts.slice(0, i).filter(p => monthsBetween(p.cutoff, c.cutoff) >= 5 && p.total !== null).at(-1);
    if (c.vetoed) perspective = 'Observación negativa';
    else if (back && c.total !== null) {
      const d = c.total - (back.total as number);
      perspective = d >= 0.5 ? 'Positiva' : d <= -0.5 ? 'Negativa' : 'Estable';
    }
    return { ...c, perspective };
  });
}

// Qué movió el score entre dos cortes: Δ de cada indicador ponderado por su peso efectivo (los 3 más grandes).
export function scoreDrivers(prev: CutScore | null, cur: CutScore): Array<{ name: string; rubro: Rubro; delta: number; from: number | null; to: number | null }> {
  if (!prev || prev.total === null || cur.total === null) return [];
  return cur.indicators.map(i => {
    const p = prev.indicators.find(x => x.def.id === i.def.id)!;
    const delta = (i.score ?? 0) * i.effectiveWeight - (p.score ?? 0) * p.effectiveWeight;
    return { name: i.def.name, rubro: i.def.rubro, delta, from: p.value, to: i.value };
  }).filter(d => Math.abs(d.delta) >= 0.01).sort((a, b) => Math.abs(b.delta) - Math.abs(a.delta)).slice(0, 3);
}

export function formatIndicator(fmt: IndicatorFmt, v: number | null): string {
  if (v === null) return 'NR';
  if (!Number.isFinite(v)) return v > 0 ? '∞' : '−∞';
  if (fmt === 'pct') return `${(v * 100).toFixed(2)}%`;
  if (fmt === 'x') return `${v.toFixed(2)}x`;
  if (fmt === 'x3') return `${v.toFixed(3)}x`;
  if (fmt === 'd') return `${Math.round(v)} días`;
  if (fmt === 'n1') return v.toFixed(1);
  if (fmt === 'bin') return v >= 1 ? 'Sí' : 'No';
  return String(Math.round(v));
}

// ── Simulación y factores de alza (pantalla interactiva) ─────────────────────────────────────────────────────────────────
// Simular = recalcular el corte con valores hipotéticos usando EXACTAMENTE el mismo cálculo (se inyectan como capturas
// vigentes desde el mes del corte; nada se guarda).
export function simulateCut(cutoff: string, inp: ScoreInputs, overrides: Record<string, number>): Omit<CutScore, 'perspective'> {
  if (!Object.keys(overrides).length) return scoreCut(cutoff, inp);
  const base = inp.manual || emptyManualStore();
  const month = cutoff.slice(0, 7);
  const values = { ...base.values };
  Object.entries(overrides).forEach(([id, value]) => { values[id] = [...(values[id] || []).filter(e => e.month !== month), { month, value, note: 'Simulación' }]; });
  return scoreCut(cutoff, { ...inp, manual: { ...base, values } });
}

// Metodología §4: para el siguiente escalón, el cambio mínimo de UN indicador (el resto constante). Los 4 más alcanzables.
export function upgradeFactors(cut: Pick<CutScore, 'total' | 'indicators'>, limit = 4): Array<{ id: string; name: string; fmt: IndicatorFmt; from: number; to: number; nextRating: string; scoreChange: number }> {
  if (cut.total === null) return [];
  const next = [...RATING_SCALE].reverse().find(([min]) => min > (cut.total as number) + 1e-9);
  if (!next) return [];
  const need = next[0] - (cut.total as number);
  return cut.indicators
    .filter(i => i.value !== null && Number.isFinite(i.value) && i.score !== null && i.effectiveWeight > 0 && i.def.fmt !== 'bin')
    .map(i => {
      const ds = need / i.effectiveWeight;
      if ((i.score as number) + ds > 10) return null;
      return { id: i.def.id, name: i.def.name, fmt: i.def.fmt, from: i.value as number, to: (i.value as number) - ds * (i.def.a1 - i.def.a10) / 9, nextRating: next[1], scoreChange: ds };
    })
    .filter((x): x is NonNullable<typeof x> => !!x)
    .sort((a, b) => a.scoreChange - b.scoreChange)
    .slice(0, limit);
}
