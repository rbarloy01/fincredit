// Parte ligera (sin dependencias) de las métricas de cartera del loan tape: la usa getMetric de forma síncrona.
// El cálculo y la persistencia viven en tapePortfolio.ts.

export const TAPE_PORTFOLIO_KEY = 'finmonitor_tape_portfolio';

export interface TapePortfolioPoint {
  cutoff: string;          // YYYY-MM-DD
  fileName: string;
  loans: number;
  balance: number;         // cartera total viva
  vigente: number;
  atrasada: number;
  vencida: number;         // más de 90 días (portfolioRules)
  sinDato: number;
  pastDue30: number;       // atrasada + vencida (30+ días)
  waRate?: number | null;  // tasa REPORTADA ponderada de la cartera vigente (decimal; sobretasa en créditos a TIIE)
  variableShare?: number;  // % de la cartera vigente con tasa TIIE + sobretasa (loanTapeRates.ts)
  assumedVariable?: number; // de ese %, cuánto es supuesto (columna "sobretasa" sin base)
  productMix?: Record<string, number>; // saldo vivo por producto canónico (benchmarkMath.classifyLoanProduct)
  dpdBuckets?: Record<string, number> | null; // saldo por rango de atraso (DPD_BUCKET_DEFS de portfolioRules)
  top1?: number | null;    // saldo del acreditado más grande
  top10?: number | null;   // saldo de los 10 acreditados más grandes
  originated?: number | null; // monto original de los créditos otorgados en el mes del corte
  originated16Balance?: number | null; // saldo vivo de lo originado en los últimos 16 meses (IMOR 16)
  vencidaOriginated16?: number | null; // de ese saldo, lo que está vencido (más de 90 días, portfolioRules)
  // Monto exigible no pagado (columna del tape) por calidad de cartera; el saldo por calidad está en vigente/atrasada/vencida.
  overdueByQuality?: { vigente: number; atrasada: number; vencida: number; sinDato: number; total: number } | null;
}

export type TapePortfolio = Record<string, TapePortfolioPoint>;

// Regla: el loan tape solo sustituye al estado financiero si trae días de atraso para la gran mayoría del saldo.
// Un tape sin DPD (14 de 27 clientes al 2026-10-12) daría cartera vencida 0% — falta de dato, no cartera sana.
export const TAPE_MIN_DPD_COVERAGE = 0.8;
// Regla: además, el saldo del loan tape debe cuadrar con la cartera del balance del mismo corte (±15%). Un tape incompleto
// (Afix dic-24→abr-25: 120M debajo del balance) o que incluye intereses/IVA (may-25 en adelante: +28-56M) daría un IMOR
// sobre una cartera equivocada; entonces manda el estado financiero.
export const TAPE_MAX_BALANCE_GAP = 0.15;
// Más de +60% sobre el balance no es error del tape: es cartera administrada FUERA de balance (plataforma de
// financiamiento colectivo como Red Girasol, cartera cedida o en fideicomiso). Ahí el tape es la cartera administrada.
export const TAPE_OFF_BALANCE_GAP = 0.6;
export const tapeIsOffBalanceManaged = (gap: number | null) => gap !== null && gap > TAPE_OFF_BALANCE_GAP;
export const tapeBalanceGap = (p: TapePortfolioPoint, statementPortfolio: number | null) =>
  statementPortfolio && statementPortfolio > 0 ? (p.balance - statementPortfolio) / statementPortfolio : null;
export const tapeDpdCoverage = (p: TapePortfolioPoint) => (p.balance > 0 ? 1 - p.sinDato / p.balance : 0);
export const isTapePointUsable = (p: TapePortfolioPoint | null | undefined): boolean => !!p && p.balance > 0 && tapeDpdCoverage(p) >= TAPE_MIN_DPD_COVERAGE;

// Caché en memoria por cliente (getMetric es síncrono).
const cache = new Map<string, TapePortfolio>();
export function setTapePortfolioCache(clientId: string, value: TapePortfolio) { cache.set(clientId, value || {}); }

export const tapePortfolioCached = (clientId: string) => cache.get(clientId);

// Corte del loan tape que corresponde al periodo del estado: misma fecha o mismo mes (cierres 30 vs 31, etc.).
export function tapePointForPeriod(clientId: string | undefined, periodDate: string | undefined): TapePortfolioPoint | null {
  if (!clientId || !periodDate) return null;
  const tp = cache.get(clientId);
  if (!tp) return null;
  if (tp[periodDate]) return tp[periodDate];
  const month = periodDate.slice(0, 7);
  const hit = Object.values(tp).filter(p => p.cutoff.slice(0, 7) === month).sort((a, b) => b.cutoff.localeCompare(a.cutoff))[0];
  return hit || null;
}

// Métricas que el loan tape sustituye en los indicadores (cartera total administrada y vencida 90+).
export function tapeMetric(clientId: string | undefined, periodDate: string | undefined, key: string): number | null {
  const p = tapePointForPeriod(clientId, periodDate);
  if (!isTapePointUsable(p)) return null;
  if (key === 'pastDuePortfolio') return p.vencida;
  if (key === 'managedPortfolio') return p.balance;
  if (key === 'pastDue30Portfolio') return p.pastDue30;
  return null;
}

// ── Referencias de loan tape para fórmulas (`tape:<clave>`) ──────────────────────────────────────────────────────────
// Siempre salen del loan tape del MISMO corte; nunca usan el estado financiero de respaldo. Sin tape, o sin días de atraso
// para las que dependen de ellos, quedan sin dato. Los rangos de atraso son los de portfolioRules (no se redefinen aquí).
export const TAPE_REF_PREFIX = 'tape:';
const DPD_BUCKETS: Array<{ key: string; label: string }> = [
  { key: 'dpd_0', label: '0 días' }, { key: 'dpd_1_30', label: '1-30 días' }, { key: 'dpd_31_60', label: '31-60 días' },
  { key: 'dpd_61_90', label: '61-90 días' }, { key: 'dpd_91_180', label: '91-180 días' }, { key: 'dpd_181_plus', label: '>180 días' },
];
export const tapeBucketKey = (min: number) => DPD_BUCKETS[[0, 1, 31, 61, 91, 181].indexOf(min)]?.key ?? null;
export const TAPE_REFS: Array<{ key: string; label: string; needsDpd: boolean }> = [
  { key: 'tape:balance', label: 'Cartera viva', needsDpd: false },
  { key: 'tape:vigente', label: 'Cartera vigente (0-30 días)', needsDpd: true },
  { key: 'tape:atrasada', label: 'Cartera atrasada (31-90 días)', needsDpd: true },
  { key: 'tape:vencida', label: 'Cartera vencida (más de 90 días)', needsDpd: true },
  { key: 'tape:pastDue30', label: 'Cartera con atraso de 31+ días', needsDpd: true },
  ...DPD_BUCKETS.map(b => ({ key: `tape:${b.key}`, label: `Saldo con ${b.label} de atraso`, needsDpd: true })),
  { key: 'tape:loans', label: 'Número de créditos vivos', needsDpd: false },
  { key: 'tape:top1', label: 'Saldo del acreditado más grande', needsDpd: false },
  { key: 'tape:top10', label: 'Saldo de los 10 acreditados más grandes', needsDpd: false },
  { key: 'tape:originated', label: 'Monto originado en el mes', needsDpd: false },
  { key: 'tape:waRate', label: 'Tasa ponderada de la cartera vigente', needsDpd: true },
  { key: 'tape:originated16', label: 'Saldo originado en los últimos 16 meses', needsDpd: true },
  { key: 'tape:vencida_originated16', label: 'Vencida de lo originado en los últimos 16 meses', needsDpd: true },
  { key: 'tape:imor16', label: 'IMOR 16 (vencida ÷ saldo, originado en los últimos 16 meses)', needsDpd: true },
  { key: 'tape:exigible', label: 'Monto exigible no pagado (toda la cartera)', needsDpd: false },
  { key: 'tape:atrasada_exigible', label: 'Monto no pagado de la cartera atrasada (31-90 días)', needsDpd: true },
  { key: 'tape:vencida_exigible', label: 'Monto no pagado de la cartera vencida (más de 90 días)', needsDpd: true },
  { key: 'tape:pastDue30_exigible', label: 'Monto no pagado de la cartera con atraso de 31+ días', needsDpd: true },
];
export const TAPE_REF_LABELS: Record<string, string> = Object.fromEntries(TAPE_REFS.map(r => [r.key, `${r.label} (loan tape)`]));

export function tapeRefValue(clientId: string | undefined, periodDate: string | undefined, key: string): number | null {
  const ref = TAPE_REFS.find(r => r.key === key);
  const p = tapePointForPeriod(clientId, periodDate);
  if (!ref || !p || !(p.balance > 0)) return null;
  if (ref.needsDpd && !isTapePointUsable(p)) return null;
  const name = key.slice(TAPE_REF_PREFIX.length);
  const raw = name.startsWith('dpd_') ? p.dpdBuckets?.[name]
    : name === 'balance' ? p.balance : name === 'vigente' ? p.vigente : name === 'atrasada' ? p.atrasada : name === 'vencida' ? p.vencida
    : name === 'pastDue30' ? p.pastDue30 : name === 'loans' ? p.loans : name === 'top1' ? p.top1 : name === 'top10' ? p.top10
    : name === 'originated' ? p.originated : name === 'waRate' ? p.waRate
    : name === 'originated16' ? p.originated16Balance : name === 'vencida_originated16' ? p.vencidaOriginated16
    : name === 'exigible' ? p.overdueByQuality?.total : name === 'atrasada_exigible' ? p.overdueByQuality?.atrasada : name === 'vencida_exigible' ? p.overdueByQuality?.vencida
    : name === 'pastDue30_exigible' ? (p.overdueByQuality ? p.overdueByQuality.atrasada + p.overdueByQuality.vencida : null)
    : name === 'imor16' ? (p.originated16Balance && p.vencidaOriginated16 !== null && p.vencidaOriginated16 !== undefined ? p.vencidaOriginated16 / p.originated16Balance : null) : null;
  return typeof raw === 'number' && Number.isFinite(raw) ? raw : null;
}
