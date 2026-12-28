// Índice de cartera crédito × corte de un cliente (buscador de loan tapes).
// Un renglón compacto por crédito y por tape cargado; se guarda en Storage junto a los tapes
// (<org>/<cliente>/loan_tape_data/_loan_index.json) y se actualiza solo con los tapes nuevos o editados.
// La calidad (vigente/atrasada/vencida) sale de portfolioRules.classifyDpd: nunca umbrales propios.
import { PAID_STATUSES, WRITTEN_OFF_STATUS_RE, type StandardLoan } from './loanTapeAnalytics';
import { classifyDpd, type QualityKey } from './portfolioRules';
import { mexicanStateId } from './mexicoStates';

// v2: además de la fecha de carga, el índice guarda cuándo se editó cada tape (_editedAt) para releerlo.
export const LOAN_INDEX_VERSION = 2;

// [llave, id de crédito, acreditado, estado, saldo, días de atraso, estatus, producto, monto original, originación, vencimiento, tasa, vivo,
//  y solo si el tape los trae: pagos atrasados, monto vencido total, intereses vencidos, moratorios, monto original en su moneda (USD)]
export type LoanIndexRow = [string, string | null, string | null, string | null, number | null, number | null, string | null, string | null, number | null, string | null, string | null, number | null, 0 | 1,
  (number | null)?, (number | null)?, (number | null)?, (number | null)?, (number | null)?];

export interface LoanIndexTape {
  id: string;
  uploadDate: string;
  editedAt?: string | null;
  fileName: string;
  cutoff: string;
  rows: LoanIndexRow[];
}

export interface LoanIndex {
  v: number;
  clientId: string;
  builtAt: string;
  tapes: LoanIndexTape[];
}

export interface TapeMeta { id: string; uploadDate: string; editedAt?: string | null; fileName: string }

const norm = (s: unknown) => String(s ?? '').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/\s+/g, ' ').trim();
const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : null);
const text = (v: unknown) => (v === null || v === undefined || String(v).trim() === '' ? null : String(v).trim());

const isLoanRow = (r: StandardLoan) => !r.source_granularity || r.source_granularity === 'loan';
// Castigados (write-off) tampoco son cartera viva.
const isPaid = (status: unknown) => PAID_STATUSES.includes(norm(status)) || WRITTEN_OFF_STATUS_RE.test(norm(status));

// Llave estable entre cortes: el ID de crédito del archivo; si no trae ID, una huella (acreditado + monto + originación).
export function loanKey(r: Pick<StandardLoan, 'loan_id' | 'client' | 'amount' | 'start_date'>): string {
  const id = text(r.loan_id);
  if (id && !/^\(?cr[eé]dito\)?$/i.test(id)) return `id:${norm(id)}`;
  return `fp:${norm(r.client)}|${num(r.amount) ?? ''}|${text(r.start_date) ?? ''}`;
}

export function indexRowsFromTape(rows: StandardLoan[]): LoanIndexRow[] {
  return rows.filter(isLoanRow).map(r => {
    const live = !isPaid(r.loan_status) && !(num(r.outstanding_balance) === 0 && !text(r.loan_status));
    const row: LoanIndexRow = [
      loanKey(r), text(r.loan_id), text(r.client), text(r.state),
      num(r.outstanding_balance), num(r.days_overdue), text(r.loan_status), text(r.loan_type),
      num(r.amount), text(r.start_date), text(r.end_date), num(r.interest_rate), live ? 1 : 0,
    ];
    if (num(r.overdue_payments) !== null || num(r.overdue_total) !== null) row.push(num(r.overdue_payments), num(r.overdue_total), num(r.overdue_interest), num(r.overdue_penalty));
    if (num(r.source_amount) !== null) { while (row.length < 17) row.push(null); row.push(num(r.source_amount)); }
    return row;
  });
}

export function tapeCutoffOf(rows: StandardLoan[], fallback?: string | null): string {
  const dates = [...new Set(rows.map(r => r.file_date).filter(Boolean) as string[])].sort();
  return dates.at(-1) || fallback || '';
}

// Qué tapes hay que (re)leer: nuevos, con fecha de carga distinta o editados después (mapeo corregido, reproceso).
// Los que ya no existen en prod salen del índice.
export function staleTapes(index: LoanIndex | null, current: TapeMeta[]): TapeMeta[] {
  if (!index || index.v !== LOAN_INDEX_VERSION) return current;
  const sig = (t: { uploadDate: string; editedAt?: string | null }) => `${t.uploadDate}|${t.editedAt || ''}`;
  const have = new Map(index.tapes.map(t => [t.id, sig(t)]));
  return current.filter(t => have.get(t.id) !== sig(t));
}

export function mergeLoanIndex(clientId: string, index: LoanIndex | null, current: TapeMeta[], built: LoanIndexTape[], now = new Date().toISOString()): LoanIndex {
  const keep = new Set(current.map(t => t.id));
  const builtIds = new Set(built.map(t => t.id));
  const prev = index && index.v === LOAN_INDEX_VERSION ? index.tapes : [];
  const tapes = [...prev.filter(t => keep.has(t.id) && !builtIds.has(t.id)), ...built]
    .sort((a, b) => a.cutoff.localeCompare(b.cutoff) || a.fileName.localeCompare(b.fileName));
  return { v: LOAN_INDEX_VERSION, clientId, builtAt: now, tapes };
}

export interface LoanPoint {
  cutoff: string;
  fileName: string;
  balance: number | null;
  dpd: number | null;
  status: string | null;
  live: boolean;
  quality: QualityKey;
  overduePayments: number | null;   // pagos atrasados según el archivo
  overdueTotal: number | null;      // capital + intereses + moratorios vencidos según el archivo
  overdueInterest: number | null;
  overduePenalty: number | null;
}

export interface LoanSummary {
  key: string;
  loanId: string | null;
  borrower: string | null;
  state: string | null;
  product: string | null;
  amount: number | null;
  sourceAmount: number | null;     // monto en dólares cuando el crédito se otorgó en USD
  startDate: string | null;
  endDate: string | null;
  rate: number | null;
  firstCutoff: string;
  lastCutoff: string;
  appearances: number;
  last: LoanPoint;
  maxDpd: number | null;
  maxDpdCutoff: string | null;
  inLatest: boolean;
  prev: LoanPoint | null;          // punto en el corte anterior de la cartera (para movimientos del mes)
  monthsByQuality: Record<QualityKey, number>;
}

const pointOf = (t: LoanIndexTape, r: LoanIndexRow): LoanPoint => ({
  cutoff: t.cutoff, fileName: t.fileName, balance: r[4], dpd: r[5], status: r[6], live: r[12] === 1,
  quality: r[12] === 1 ? classifyDpd(r[5]) : 'vigente',
  overduePayments: r[13] ?? null, overdueTotal: r[14] ?? null, overdueInterest: r[15] ?? null, overduePenalty: r[16] ?? null,
});

export function latestCutoff(index: LoanIndex): string {
  return index.tapes.map(t => t.cutoff).filter(Boolean).sort().at(-1) || '';
}

export function cutoffsOf(index: LoanIndex): string[] {
  return [...new Set(index.tapes.map(t => t.cutoff).filter(Boolean))].sort();
}

const emptyMonths = (): Record<QualityKey, number> => ({ vigente: 0, atrasada: 0, vencida: 0, sin_dato: 0 });

export function summarizeLoans(index: LoanIndex): LoanSummary[] {
  const cuts = cutoffsOf(index);
  const latest = cuts.at(-1) || '';
  const prevCut = cuts.at(-2) || null;
  const by = new Map<string, LoanSummary>();
  for (const t of index.tapes) {
    for (const r of t.rows) {
      const p = pointOf(t, r);
      const s = by.get(r[0]);
      if (!s) {
        const months = emptyMonths();
        if (p.live) months[p.quality] += 1;
        by.set(r[0], {
          key: r[0], loanId: r[1], borrower: r[2], state: r[3], product: r[7], amount: r[8], sourceAmount: r[17] ?? null, startDate: r[9], endDate: r[10], rate: r[11],
          firstCutoff: t.cutoff, lastCutoff: t.cutoff, appearances: 1, last: p, maxDpd: r[5], maxDpdCutoff: r[5] !== null ? t.cutoff : null,
          inLatest: t.cutoff === latest, prev: t.cutoff === prevCut ? p : null, monthsByQuality: months,
        });
        continue;
      }
      s.appearances += 1;
      if (p.live) s.monthsByQuality[p.quality] += 1;
      if (t.cutoff === prevCut) s.prev = p;
      if (r[5] !== null && (s.maxDpd === null || r[5] > s.maxDpd)) { s.maxDpd = r[5]; s.maxDpdCutoff = t.cutoff; }
      if (t.cutoff < s.firstCutoff) s.firstCutoff = t.cutoff;
      if (t.cutoff >= s.lastCutoff) {
        s.lastCutoff = t.cutoff; s.last = p; s.inLatest = t.cutoff === latest;
        // El dato más reciente manda (nombre, estado, producto pueden corregirse entre cortes).
        s.borrower = r[2] ?? s.borrower; s.state = r[3] ?? s.state; s.product = r[7] ?? s.product;
        if (r[8] !== null) { s.amount = r[8]; s.sourceAmount = r[17] ?? null; } s.startDate = r[9] ?? s.startDate; s.endDate = r[10] ?? s.endDate; s.rate = r[11] ?? s.rate;
        s.loanId = r[1] ?? s.loanId;
      }
    }
  }
  return [...by.values()];
}

// Situación que se muestra de un crédito. "Liquidado" solo si el archivo lo dice (estatus pagado o saldo en cero): un crédito
// que deja de venir sin marcarse pagado (CAPEM 7056, con 50 días de atraso) no se sabe si se pagó, se renovó o lo quitaron.
export type LoanSituation = 'vivo' | 'liquidado' | 'castigado' | 'ausente';
export function situationOf(p: Pick<LoanPoint, 'live' | 'status'>, inLatest: boolean): LoanSituation {
  if (p.live) return inLatest ? 'vivo' : 'ausente';
  return WRITTEN_OFF_STATUS_RE.test(norm(p.status)) ? 'castigado' : 'liquidado';
}

export interface LoanFilters {
  query?: string;
  stateId?: string | null; // id del catálogo de estados (mexicoStates), el mismo que usa el mapa
  product?: string | null;
  onlyLive?: boolean;
  quality?: QualityKey | null;
  movement?: Movement | null;
}

// Movimientos del último corte contra el anterior.
export type Movement = 'nuevos' | 'liquidados' | 'desaparecieron' | 'empeoraron' | 'curaron' | 'vencidos_plazo';
export const MOVEMENT_LABELS: Record<Movement, string> = {
  nuevos: 'Nuevos en el corte',
  liquidados: 'Liquidados en el corte',
  desaparecieron: 'Desaparecieron sin liquidarse',
  empeoraron: 'Empeoraron de calidad',
  curaron: 'Se curaron',
  vencidos_plazo: 'Vencidos por plazo con saldo',
};
const RANK: Record<QualityKey, number> = { vigente: 0, atrasada: 1, vencida: 2, sin_dato: -1 };
const liveNow = (l: LoanSummary) => l.inLatest && l.last.live;

export function movementOf(l: LoanSummary, latest: string, prevCut: string | null): Movement[] {
  const out: Movement[] = [];
  const wasLive = !!l.prev?.live;
  if (liveNow(l) && l.firstCutoff === latest && prevCut) out.push('nuevos');
  if (wasLive && l.inLatest && !l.last.live) out.push('liquidados');
  if (wasLive && !l.inLatest) out.push('desaparecieron');
  if (wasLive && liveNow(l) && RANK[l.last.quality] >= 0 && RANK[l.prev!.quality] >= 0) {
    if (RANK[l.last.quality] > RANK[l.prev!.quality]) out.push('empeoraron');
    if (RANK[l.last.quality] < RANK[l.prev!.quality]) out.push('curaron');
  }
  if (liveNow(l) && l.endDate && l.endDate < latest && (l.last.balance ?? 0) > 0) out.push('vencidos_plazo');
  return out;
}

export function movementCounts(index: LoanIndex, loans: LoanSummary[]): Record<Movement, { count: number; balance: number }> {
  const cuts = cutoffsOf(index); const latest = cuts.at(-1) || ''; const prevCut = cuts.at(-2) || null;
  const out = Object.fromEntries(Object.keys(MOVEMENT_LABELS).map(k => [k, { count: 0, balance: 0 }])) as Record<Movement, { count: number; balance: number }>;
  for (const l of loans) for (const m of movementOf(l, latest, prevCut)) {
    out[m].count += 1;
    out[m].balance += (m === 'liquidados' || m === 'desaparecieron' ? l.prev?.balance : l.last.balance) ?? 0;
  }
  return out;
}

const tokensOf = (q: unknown) => norm(q).split(' ').filter(Boolean);
const matchesText = (tokens: string[], ...fields: unknown[]) => {
  if (!tokens.length) return true;
  const hay = fields.map(norm).join(' ');
  return tokens.every(t => hay.includes(t));
};

// Búsqueda por palabras (sin acentos ni mayúsculas) sobre ID de crédito, acreditado, estado y producto.
export function searchLoans(loans: LoanSummary[], f: LoanFilters, cuts?: { latest: string; prev: string | null }): LoanSummary[] {
  const tokens = tokensOf(f.query);
  const pr = f.product ? norm(f.product) : null;
  const latest = cuts?.latest ?? loans.reduce((a, l) => (l.lastCutoff > a ? l.lastCutoff : a), '');
  return loans.filter(l => {
    if (f.movement) return movementOf(l, latest, cuts?.prev ?? null).includes(f.movement) && (!f.stateId || mexicanStateId(l.state) === f.stateId) && (!pr || norm(l.product) === pr) && matchesText(tokens, l.loanId, l.borrower, l.state, l.product);
    if (f.onlyLive && !(l.inLatest && l.last.live)) return false;
    if (f.stateId && mexicanStateId(l.state) !== f.stateId) return false;
    if (pr && norm(l.product) !== pr) return false;
    if (f.quality && !(l.last.live && l.last.quality === f.quality)) return false;
    return matchesText(tokens, l.loanId, l.borrower, l.state, l.product);
  }).sort((a, b) => Number(b.inLatest && b.last.live) - Number(a.inLatest && a.last.live) || (b.last.balance ?? 0) - (a.last.balance ?? 0));
}

const rowMatches = (r: LoanIndexRow, tokens: string[], stateId: string | null | undefined, pr: string | null) =>
  (!stateId || mexicanStateId(r[3]) === stateId) && (!pr || norm(r[7]) === pr) && matchesText(tokens, r[1], r[2], r[3], r[7]);

export interface SeriesPoint {
  cutoff: string;
  count: number;
  balance: number;
  atrasada: number;
  vencida: number;
  sinDato: number;
  vencidaPct: number | null;
  share: number | null; // participación en el saldo vivo total del corte
}

// Desempeño mes a mes de la selección (texto, estado, producto): solo créditos vivos en cada corte.
export function seriesFor(index: LoanIndex, f: LoanFilters): SeriesPoint[] {
  const tokens = tokensOf(f.query);
  const pr = f.product ? norm(f.product) : null;
  const by = new Map<string, SeriesPoint & { total: number }>();
  for (const t of index.tapes) {
    if (!t.cutoff) continue;
    const p = by.get(t.cutoff) || { cutoff: t.cutoff, count: 0, balance: 0, atrasada: 0, vencida: 0, sinDato: 0, vencidaPct: null, share: null, total: 0 };
    for (const r of t.rows) {
      if (r[12] !== 1) continue;
      const bal = r[4] ?? 0;
      p.total += bal;
      if (!rowMatches(r, tokens, f.stateId, pr)) continue;
      p.count += 1; p.balance += bal;
      const q = classifyDpd(r[5]);
      if (q === 'atrasada') p.atrasada += bal; else if (q === 'vencida') p.vencida += bal; else if (q === 'sin_dato') p.sinDato += bal;
    }
    by.set(t.cutoff, p);
  }
  return [...by.values()].sort((a, b) => a.cutoff.localeCompare(b.cutoff)).map(({ total, ...p }) => ({
    ...p, vencidaPct: p.balance ? p.vencida / p.balance : null, share: total ? p.balance / total : null,
  }));
}

// Renglones vivos del último corte que cumplen texto y producto (sin filtro de estado): alimentan el mapa.
export function latestRowsFor(index: LoanIndex, f: LoanFilters): StandardLoan[] {
  const latest = latestCutoff(index);
  const tokens = tokensOf(f.query);
  const pr = f.product ? norm(f.product) : null;
  return index.tapes.filter(t => t.cutoff === latest).flatMap(t => t.rows)
    .filter(r => r[12] === 1 && rowMatches(r, tokens, null, pr))
    .map(r => ({ loan_id: r[1], client: r[2], state: r[3], outstanding_balance: r[4], days_overdue: r[5], loan_status: r[6], loan_type: r[7] } as StandardLoan));
}

const addKnown = (a: number | null, b: number | null) => (a === null && b === null ? null : (a ?? 0) + (b ?? 0));

// Historia de un crédito en todos los cortes cargados; los cortes intermedios donde no aparece se marcan.
export function loanHistory(index: LoanIndex, key: string): Array<LoanPoint & { present: boolean }> {
  const cutoffs = [...new Set(index.tapes.map(t => t.cutoff).filter(Boolean))].sort();
  const points = new Map<string, LoanPoint>();
  for (const t of index.tapes) for (const r of t.rows) if (r[0] === key) {
    const p = pointOf(t, r);
    const prev = points.get(t.cutoff);
    // Dos tapes del mismo corte (p. ej. crédito y factoraje): se suma el saldo.
    points.set(t.cutoff, prev ? { ...p, balance: (prev.balance ?? 0) + (p.balance ?? 0), overdueTotal: addKnown(prev.overdueTotal, p.overdueTotal), overdueInterest: addKnown(prev.overdueInterest, p.overdueInterest), overduePenalty: addKnown(prev.overduePenalty, p.overduePenalty) } : p);
  }
  const present = [...points.keys()].sort();
  if (!present.length) return [];
  return cutoffs.filter(c => c >= present[0])
    .map(c => (points.has(c) ? { ...points.get(c)!, present: true } : { cutoff: c, fileName: '', balance: null, dpd: null, status: null, live: false, quality: 'sin_dato' as QualityKey, overduePayments: null, overdueTotal: null, overdueInterest: null, overduePenalty: null, present: false }));
}

export function borrowerLoans(loans: LoanSummary[], borrower: string | null): LoanSummary[] {
  if (!borrower) return [];
  const b = norm(borrower);
  return loans.filter(l => norm(l.borrower) === b).sort((x, y) => (y.last.balance ?? 0) - (x.last.balance ?? 0));
}

export function distinctValues(loans: LoanSummary[], pick: (l: LoanSummary) => string | null): string[] {
  return [...new Set(loans.map(pick).filter((v): v is string => !!v))].sort((a, b) => a.localeCompare(b, 'es'));
}

// ---- Ficha del crédito: señales calculadas solo con datos del archivo (sin supuestos de calendario) ----

export interface LoanEvent { cutoff: string; kind: 'alta' | 'empeora' | 'mejora' | 'ausente' | 'reaparece' | 'liquidado' | 'monto'; text: string }

const daysBetween = (a: string, b: string) => (Date.parse(b) - Date.parse(a)) / 86400000;

export interface LoanInsights {
  amortizedPct: number | null;      // 1 − saldo / monto original
  termElapsedPct: number | null;    // tiempo transcurrido del plazo al corte
  daysToMaturity: number | null;    // negativo = vencido por plazo
  pastMaturity: boolean;
  balanceRank: number | null;       // lugar por saldo entre los créditos vivos del último corte
  liveCount: number;
  shareOfPortfolio: number | null;
  borrowerRank: number | null;      // lugar del acreditado por saldo
  borrowerCount: number;
  borrowerShare: number | null;
  peerRate: number | null;          // tasa promedio ponderada por saldo de su producto
  peerVencidaPct: number | null;    // % vencida del saldo de su producto
  cohortVencidaPct: number | null;  // % vencida de los créditos originados el mismo año
  cohortYear: string | null;
  events: LoanEvent[];
}

export function loanInsights(index: LoanIndex, loans: LoanSummary[], loan: LoanSummary): LoanInsights {
  const latest = latestCutoff(index);
  const live = loans.filter(liveNow);
  const bal = (l: LoanSummary) => l.last.balance ?? 0;
  const total = live.reduce((a, l) => a + bal(l), 0);
  const isLive = liveNow(loan);
  const ranked = [...live].sort((a, b) => bal(b) - bal(a));
  const byBorrower = new Map<string, number>();
  for (const l of live) if (l.borrower) byBorrower.set(norm(l.borrower), (byBorrower.get(norm(l.borrower)) ?? 0) + bal(l));
  const borrowers = [...byBorrower.entries()].sort((a, b) => b[1] - a[1]);
  const bKey = loan.borrower ? norm(loan.borrower) : null;
  const bIdx = bKey ? borrowers.findIndex(([k]) => k === bKey) : -1;
  const group = (pred: (l: LoanSummary) => boolean) => {
    const g = live.filter(pred); const b = g.reduce((a, l) => a + bal(l), 0);
    const ven = g.filter(l => l.last.quality === 'vencida').reduce((a, l) => a + bal(l), 0);
    const rated = g.filter(l => l.rate !== null); const rb = rated.reduce((a, l) => a + bal(l), 0);
    return { n: g.length, vencidaPct: b ? ven / b : null, rate: rb ? rated.reduce((a, l) => a + (l.rate as number) * bal(l), 0) / rb : null };
  };
  const peers = loan.product ? group(l => norm(l.product) === norm(loan.product)) : null;
  const year = loan.startDate?.slice(0, 4) || null;
  const cohort = year ? group(l => l.startDate?.slice(0, 4) === year) : null;
  const ref = isLive ? latest : loan.lastCutoff;
  const termElapsed = loan.startDate && loan.endDate && daysBetween(loan.startDate, loan.endDate) > 0
    ? Math.max(0, Math.min(1.5, daysBetween(loan.startDate, ref) / daysBetween(loan.startDate, loan.endDate))) : null;
  const toMat = loan.endDate && isLive ? Math.round(daysBetween(latest, loan.endDate)) : null;

  const events: LoanEvent[] = [];
  const hist = loanHistory(index, loan.key);
  let prev: (typeof hist)[number] | null = null;
  let lastAmount: number | null = null, lastInUsd = false;
  for (const h of hist) {
    const row = index.tapes.filter(t => t.cutoff === h.cutoff).flatMap(t => t.rows).find(r => r[0] === loan.key);
    if (!prev) events.push({ cutoff: h.cutoff, kind: 'alta', text: `Aparece por primera vez${h.dpd !== null ? ` con ${h.dpd} días de atraso` : ''}` });
    else if (!h.present && prev.present) events.push({ cutoff: h.cutoff, kind: 'ausente', text: 'No aparece en este corte' });
    else if (h.present && !prev.present) events.push({ cutoff: h.cutoff, kind: 'reaparece', text: 'Vuelve a aparecer' });
    if (h.present && prev?.present) {
      if (prev.live && !h.live) events.push({ cutoff: h.cutoff, kind: 'liquidado', text: `${situationOf(h, true) === 'castigado' ? 'Castigado' : 'Liquidado'}${h.status ? ` (${h.status})` : ''}` });
      else if (h.live && prev.live && RANK[h.quality] >= 0 && RANK[prev.quality] >= 0 && RANK[h.quality] !== RANK[prev.quality]) {
        events.push({ cutoff: h.cutoff, kind: RANK[h.quality] > RANK[prev.quality] ? 'empeora' : 'mejora', text: `${RANK[h.quality] > RANK[prev.quality] ? 'Pasa' : 'Regresa'} de ${prev.quality} a ${h.quality} (${prev.dpd ?? 'sin dato'} → ${h.dpd ?? 'sin dato'} días)` });
      }
    }
    // En créditos USD se compara el monto en dólares: en pesos cambia cada mes con el tipo de cambio y no es reestructura.
    const inUsd = (row?.[17] ?? null) !== null;
    const amt = (inUsd ? row![17] : row?.[8]) ?? null;
    if (amt !== null && lastAmount !== null && inUsd === lastInUsd && Math.abs(amt - lastAmount) > 1) events.push({ cutoff: h.cutoff, kind: 'monto', text: `El monto original cambia de ${lastAmount.toFixed(2)} a ${amt.toFixed(2)} (¿reestructura o ampliación?)` });
    if (amt !== null) { lastAmount = amt; lastInUsd = inUsd; }
    if (h.present) prev = h; else if (prev?.present) prev = { ...prev, present: false };
  }

  const rank = isLive ? ranked.findIndex(l => l.key === loan.key) : -1;
  return {
    amortizedPct: loan.amount && loan.amount > 0 && loan.last.balance !== null ? 1 - loan.last.balance / loan.amount : null,
    termElapsedPct: termElapsed,
    daysToMaturity: toMat,
    pastMaturity: toMat !== null && toMat < 0 && (loan.last.balance ?? 0) > 0,
    balanceRank: rank >= 0 ? rank + 1 : null,
    liveCount: live.length,
    shareOfPortfolio: isLive && total ? bal(loan) / total : null,
    borrowerRank: bIdx >= 0 ? bIdx + 1 : null,
    borrowerCount: borrowers.length,
    borrowerShare: bIdx >= 0 && total ? borrowers[bIdx][1] / total : null,
    peerRate: peers?.rate ?? null,
    peerVencidaPct: peers?.vencidaPct ?? null,
    cohortVencidaPct: cohort?.vencidaPct ?? null,
    cohortYear: year,
    events,
  };
}

// Saldo del acreditado en cada corte (todos sus créditos vivos).
export function borrowerSeries(index: LoanIndex, borrower: string | null): Array<{ cutoff: string; balance: number; loans: number; vencida: number }> {
  if (!borrower) return [];
  const b = norm(borrower);
  const by = new Map<string, { cutoff: string; balance: number; loans: number; vencida: number }>();
  for (const t of index.tapes) {
    if (!t.cutoff) continue;
    const p = by.get(t.cutoff) || { cutoff: t.cutoff, balance: 0, loans: 0, vencida: 0 };
    for (const r of t.rows) if (r[12] === 1 && norm(r[2]) === b) {
      p.balance += r[4] ?? 0; p.loans += 1;
      if (classifyDpd(r[5]) === 'vencida') p.vencida += r[4] ?? 0;
    }
    by.set(t.cutoff, p);
  }
  const out = [...by.values()].sort((a, c) => a.cutoff.localeCompare(c.cutoff));
  const first = out.findIndex(p => p.loans > 0);
  return first < 0 ? [] : out.slice(first);
}
