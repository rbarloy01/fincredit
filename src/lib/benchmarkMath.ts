// Reglas de cálculo del benchmarking (pantalla y contexto del asistente).
//
//  B1. El mes de cada corte sale de su fecha de corte (periodDate). El texto del periodo solo se usa si no hay fecha:
//      "Ene-Sep 2023" es septiembre, no enero.
//  B2. Mensual vs acumulado es la misma base con la que se anualizan los flujos (incomeSpan): un solo criterio en
//      toda la app.
//  B3. Un ratio con base negativa o cero no se compara: Deuda/EBITDA con EBITDA ≤ 0, ROE y Deuda/Capital con capital
//      ≤ 0, ICAP ajustado con cartera neta ≤ 0. Se cuentan como "no significativos" en lugar de entrar a la mediana
//      (una pérdida entre un capital negativo da un ROE positivo enorme).
//  B4. El promedio ponderado pesa por exposición real (línea del cliente o, si no está capturada, la suma de sus
//      transacciones). Clientes sin exposición no entran al ponderado; si nadie tiene exposición, no hay ponderado.

import type { Client, FinancialStatement_DB, Transaction } from '../db/index';
import { getMetric, incomeSpan } from './financialMetrics';

export type BenchmarkPeriodType = 'mensual' | 'acumulado';

export function benchmarkPeriodBasis(stmt: FinancialStatement_DB, siblings: FinancialStatement_DB[] = []): { type: BenchmarkPeriodType; months: number; basis: string } {
  const span = incomeSpan(stmt, siblings);
  return { type: span.months === 1 ? 'mensual' : 'acumulado', months: span.months, basis: span.basis };
}

export function periodFromCutoff(periodDate: string | undefined): { year: number; month: number } | null {
  const m = String(periodDate || '').match(/^(\d{4})-(\d{2})-\d{2}/);
  if (!m) return null;
  const month = Number(m[2]);
  return month >= 1 && month <= 12 ? { year: Number(m[1]), month } : null;
}

// Denominador de cada ratio que lo vuelve no comparable cuando es ≤ 0.
const NON_POSITIVE_BASE: Record<string, string> = {
  debt_ebitda: 'ebitda',
  roe: 'equity',
  debt_equity: 'equity',
  adjusted_capitalization: 'netPortfolio',
};

export function isMeaningfulBenchmarkRatio(key: string, stmt: FinancialStatement_DB): boolean {
  const base = NON_POSITIVE_BASE[key];
  if (!base) return true;
  const v = getMetric(stmt, base);
  return v === null || v > 0;
}

export function sanitizeBenchmarkRatio(key: string, value: number | null, stmt: FinancialStatement_DB): number | null {
  if (value === null || !Number.isFinite(value)) return null;
  return isMeaningfulBenchmarkRatio(key, stmt) ? value : null;
}

export function clientExposure(client: Pick<Client, 'totalCreditValue'>, transactions: Array<Pick<Transaction, 'originalAmount'>> = []): number {
  const line = client.totalCreditValue || 0;
  if (line > 0) return line;
  return transactions.reduce((s, t) => s + (t.originalAmount > 0 ? t.originalAmount : 0), 0);
}

export function exposureWeightedAverage(items: Array<{ value: number | null; weight: number }>): { value: number | null; weightedObservations: number } {
  let num = 0, den = 0, n = 0;
  for (const { value, weight } of items) {
    if (value === null || !Number.isFinite(value) || !(weight > 0)) continue;
    num += value * weight; den += weight; n += 1;
  }
  return { value: den ? num / den : null, weightedObservations: n };
}

// Meses entre el corte y una fecha de referencia (para avisar de cortes viejos).
export function monthsBetween(fromDate: string, toDate: string): number | null {
  const a = periodFromCutoff(fromDate), b = periodFromCutoff(toDate);
  if (!a || !b) return null;
  return (b.year - a.year) * 12 + (b.month - a.month);
}

// ── Perfil del cliente inferido de fuentes reales (B5) ─────────────────────────────────────────────────────────────
// Cuando el analista no capturó el campo, se toma de una fuente del propio cliente y se marca como inferido:
//  - Entidad jurídica: razón social del estado financiero ("…, S.A.P.I. de C.V., SOFOM, ENR" → SOFOM).
//  - Producto principal: tipo de crédito del loan tape, ponderado por saldo. Un producto con ≥ 60% del saldo
//    clasificado es el principal; si ninguno llega, "Mix". Si menos del 70% del saldo se puede clasificar, sin dato.
//  - Ticket promedio de cartera: saldo vivo / número de créditos del último loan tape.
// Nunca se inventa: sin fuente, queda "Sin dato".

const plain = (s: unknown) => String(s ?? '').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '');

export function legalEntityFromName(name: string | null | undefined): string | null {
  const n = plain(name).replace(/\./g, '').replace(/\s+/g, ' ');
  if (!n.trim()) return null;
  if (/\bsofom\b/.test(n)) return 'SOFOM';
  if (/\bsofipo\b/.test(n)) return 'SOFIPO';
  if (/\bsapi\b|s a p i\b/.test(n)) return 'SAPI';
  if (/\bsa de cv\b|s a de c v\b/.test(n)) return 'SA de CV';
  return null;
}

export function classifyLoanProduct(loanType: string | null | undefined): string | null {
  const t = plain(loanType);
  if (!t.trim()) return null;
  if (/factor|\bfac\b|recourse|descuento|cesion de derechos/.test(t)) return 'Factoraje';
  if (/arrend|leasing|\bs&lb\b|sale.*lease/.test(t)) return 'Arrendamiento';
  if (/hipotec|mortgage/.test(t)) return 'Hipotecario';
  if (/cuenta corriente|revolvente|revolving|\bccc\b/.test(t)) return 'Cuenta Corriente';
  // Microfinanzas: banca comunal, grupal o solidario (Pro Mujer "PROMUJER3 BC", "INDIVIDUAL PLATA").
  if (/banca comunal|\bbc\b|comunal|grupal|solidari|microcr|microfin/.test(t) || /^individual\b/.test(t)) return 'Microcrédito';
  // Tarjeta de crédito / consumo de personas físicas (VEXI "PF: Consumo Tarjeta Credito").
  if (/tarjeta|credit card|\bconsumo\b/.test(t)) return 'Consumo';
  if (/simple|term loan|largo plazo|prendari|refaccionari|habilitaci|avio|pyme|solar|nomina|personal/.test(t)) return 'Crédito Simple';
  return null;
}

export function productMixOf(rows: Array<{ loan_type?: string | null; outstanding_balance?: number | null }>): Record<string, number> {
  const mix: Record<string, number> = {};
  rows.forEach(r => {
    const b = typeof r.outstanding_balance === 'number' && Number.isFinite(r.outstanding_balance) ? r.outstanding_balance : 0;
    if (b <= 0) return;
    const k = classifyLoanProduct(r.loan_type) || 'Sin clasificar';
    mix[k] = (mix[k] || 0) + b;
  });
  return mix;
}

export function mainProductFromMix(mix: Record<string, number> | null | undefined): string | null {
  if (!mix) return null;
  const total = Object.values(mix).reduce((s, v) => s + v, 0);
  const classified = Object.entries(mix).filter(([k]) => k !== 'Sin clasificar');
  const classifiedTotal = classified.reduce((s, [, v]) => s + v, 0);
  if (!total || classifiedTotal / total < 0.7) return null;
  const [top, topValue] = classified.sort((a, b) => b[1] - a[1])[0];
  return topValue / classifiedTotal >= 0.6 ? top : 'Mix';
}

export function portfolioTicketRange(balance: number | null | undefined, loans: number | null | undefined): string | null {
  if (!balance || !loans || balance <= 0 || loans <= 0) return null;
  const t = balance / loans;
  if (t < 100_000) return '< 100 mil';
  if (t < 1_000_000) return '100 mil - 1MM';
  if (t < 5_000_000) return '1-5MM';
  return '5MM+';
}

// ── Cartera vencida del loan tape más cercano (B6) ─────────────────────────────────────────────────────────────────
// La mayoría de los estados financieros de arrendadoras y SOFOM chicas no separa la cartera vencida (86 de 128 últimos
// cortes). Si el estado no la trae y no hay loan tape del mismo corte, el benchmark usa el loan tape con días de atraso
// más cercano, hasta 3 meses de distancia: vencida (90+) / saldo vivo de ese tape. Se marca como "loan tape cercano".
export function nearestUsableTapePoint<T extends { cutoff: string; balance: number; sinDato: number }>(points: T[], periodDate: string, maxMonths = 3): T | null {
  const ref = periodFromCutoff(periodDate);
  if (!ref) return null;
  const refN = ref.year * 12 + ref.month;
  const usable = points
    .filter(p => p.balance > 0 && 1 - p.sinDato / p.balance >= 0.8)
    .map(p => { const c = periodFromCutoff(p.cutoff); return c ? { p, d: Math.abs(c.year * 12 + c.month - refN) } : null; })
    .filter((x): x is { p: T; d: number } => !!x && x.d <= maxMonths)
    .sort((a, b) => a.d - b.d || b.p.cutoff.localeCompare(a.p.cutoff));
  return usable[0]?.p ?? null;
}

// Producto por texto de la fuente (razón social o cuentas del estado financiero), cuando no hay loan tape: una
// arrendadora se nombra "Leasing"/"Arrendamiento" o reporta "cartera de arrendamiento"; una factorera, "factoraje".
export function productFromText(texts: Array<string | null | undefined>): string | null {
  const t = texts.map(plain).join(' | ');
  const leasing = /\bleasing\b|arrendador|\barrendamiento\b(?! de inmuebles)|cartera de arrendamiento|ingresos por arrendamiento/.test(t);
  const factoring = /\bfactor(aje|ing)?\b|cartera de factoraje|ingresos por factoraje/.test(t);
  if (leasing && !factoring) return 'Arrendamiento';
  if (factoring && !leasing) return 'Factoraje';
  return null;
}
