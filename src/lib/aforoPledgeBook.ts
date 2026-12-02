// Cartera prendada de una facility: la lista de créditos que respaldan el aforo, guardada una vez y cruzada
// automáticamente contra cada loan tape nuevo.
//
// Reglas:
//  P1. Cada crédito prendado se guarda con su ID y una huella (cliente, monto, fechas, producto, tasa) para cruzarlo
//      contra cortes posteriores aunque el archivo no traiga ID (loanIdentity.pairLoans: ID real primero, luego huella 1:1).
//  P2. Prenda parcial: un crédito puede prendarse por un % de su saldo o hasta un monto. El colateral es
//      saldo × % o min(saldo, monto); sin captura, el saldo completo. Nunca excede el saldo del corte.
//  P3. Un crédito prendado que no aparece en el tape del corte, o que aparece liquidado / sin saldo, se marca para
//      revisión y aporta 0 al colateral. El analista decide darlo de baja; nada se borra solo.
//  P4. Darlo de baja conserva la entrada con fecha de baja (los cortes anteriores no cambian).
//  P5. La prenda entra por ampliaciones: cada crédito trae la fecha desde la que está prendado (contrato de prenda o
//      ampliación) y una etiqueta. Un corte solo cuenta los créditos prendados a esa fecha y no dados de baja; la
//      lista no se supone fija. Los cortes guardados se recalculan con la lista vigente (correcciones incluidas).

import type { StandardLoan } from './loanTapeAnalytics';
import { activeRows } from './loanTapeAnalytics';
import { pairLoans } from './loanIdentity';

export interface PledgeEntry {
  key: string;
  loanId: string | null;
  client: string | null;
  pledgedPct?: number | null;      // 0..1
  pledgedAmount?: number | null;   // tope en pesos
  fp?: Pick<StandardLoan, 'amount' | 'start_date' | 'end_date' | 'loan_type' | 'interest_rate' | 'installment'>;
  addedAt: string;                 // corte en que se agregó
  effectiveFrom?: string;          // fecha desde la que está prendado (contrato o ampliación); sin dato = addedAt
  tranche?: string;                // etiqueta de la ampliación ("Contrato 09-06-2026", "Ampliación 07-10-2026")
  lastSeen?: string;               // último corte en que se encontró
  removedAt?: string;              // fecha de baja (corte)
  note?: string;
}

export type PledgeMatchStatus = 'encontrado' | 'liquidado' | 'no_aparece';

export interface PledgeMatch {
  entry: PledgeEntry;
  row: StandardLoan | null;
  status: PledgeMatchStatus;
  balance: number | null;          // saldo del tape (null si no aparece)
  collateral: number;              // lo que cuenta como colateral (P2/P3)
}

const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : null);

export const pledgeStart = (e: Pick<PledgeEntry, 'effectiveFrom' | 'addedAt'>) => (e.effectiveFrom || e.addedAt || '').slice(0, 10);

// P4-P5: prendado a la fecha del corte y no dado de baja.
export const activePledges = (book: PledgeEntry[], cutoff?: string) =>
  book.filter(e => (!cutoff || !pledgeStart(e) || pledgeStart(e) <= cutoff) && (!e.removedAt || (!!cutoff && e.removedAt > cutoff)));

// Resumen por ampliación (fecha + etiqueta), en orden de fecha.
export function pledgeTranches(book: PledgeEntry[]) {
  const by = new Map<string, { from: string; label: string; count: number; removed: number }>();
  for (const e of book) {
    const from = pledgeStart(e);
    const label = e.tranche?.trim() || '';
    const key = `${from}|${label}`;
    const t = by.get(key) || { from, label, count: 0, removed: 0 };
    if (e.removedAt) t.removed += 1; else t.count += 1;
    by.set(key, t);
  }
  return [...by.values()].sort((a, b) => a.from.localeCompare(b.from) || a.label.localeCompare(b.label));
}

export function pledgedCollateral(entry: Pick<PledgeEntry, 'pledgedPct' | 'pledgedAmount'>, balance: number | null): number {
  const b = Math.max(0, balance ?? 0);
  if (b <= 0) return 0;
  if (entry.pledgedAmount !== null && entry.pledgedAmount !== undefined && Number.isFinite(entry.pledgedAmount)) return Math.min(b, Math.max(0, entry.pledgedAmount));
  if (entry.pledgedPct !== null && entry.pledgedPct !== undefined && Number.isFinite(entry.pledgedPct)) return b * Math.min(1, Math.max(0, entry.pledgedPct));
  return b;
}

// "60%", "0.6", "60" → 0.6 ; "$1,000,000" → monto. Devuelve qué se capturó.
export function parsePledgeInput(input: string): { pledgedPct: number | null; pledgedAmount: number | null } | null {
  const raw = String(input || '').trim();
  if (!raw || /^(100\s*%|total|completo)$/i.test(raw)) return { pledgedPct: null, pledgedAmount: null };
  if (raw.endsWith('%')) {
    const n = Number(raw.slice(0, -1).replace(',', '.').trim());
    return Number.isFinite(n) && n > 0 && n <= 100 ? { pledgedPct: n === 100 ? null : n / 100, pledgedAmount: null } : null;
  }
  const n = Number(raw.replace(/[$,\s]/g, ''));
  if (!Number.isFinite(n) || n <= 0) return null;
  if (n <= 1) return { pledgedPct: n === 1 ? null : n, pledgedAmount: null };
  if (n <= 100 && !/[$,]/.test(raw)) return { pledgedPct: n === 100 ? null : n / 100, pledgedAmount: null };
  return { pledgedPct: null, pledgedAmount: n };
}

export function pledgeLabel(entry: Pick<PledgeEntry, 'pledgedPct' | 'pledgedAmount'>): string {
  if (entry.pledgedAmount !== null && entry.pledgedAmount !== undefined) return `hasta ${entry.pledgedAmount.toLocaleString('es-MX', { style: 'currency', currency: 'MXN', maximumFractionDigits: 0 })}`;
  if (entry.pledgedPct !== null && entry.pledgedPct !== undefined) return `${(entry.pledgedPct * 100).toFixed(2)}%`;
  return '100.00%';
}

let seq = 0;
export function pledgeEntryFromRow(row: StandardLoan, cutoff: string, partial: Partial<Pick<PledgeEntry, 'pledgedPct' | 'pledgedAmount' | 'note' | 'effectiveFrom' | 'tranche'>> = {}): PledgeEntry {
  seq = (seq + 1) % 1e6;
  return {
    key: `p${Date.now().toString(36)}${seq.toString(36)}${Math.random().toString(36).slice(2, 6)}`,
    loanId: row.loan_id ?? null, client: row.client ?? null,
    fp: { amount: row.amount ?? null, start_date: row.start_date ?? null, end_date: row.end_date ?? null, loan_type: row.loan_type ?? null, interest_rate: row.interest_rate ?? null, installment: row.installment ?? null },
    addedAt: cutoff, lastSeen: cutoff,
    ...partial,
  };
}

const entryAsLoan = (e: PledgeEntry): StandardLoan => ({
  loan_id: e.loanId, client: e.client, amount: e.fp?.amount ?? null, outstanding_balance: null, interest_rate: e.fp?.interest_rate ?? null,
  loan_status: null, start_date: e.fp?.start_date ?? null, end_date: e.fp?.end_date ?? null, loan_type: e.fp?.loan_type ?? null,
  days_overdue: null, currency: null, industry: null, state: null, file_date: null, installment: e.fp?.installment ?? null,
  ...(e.loanId && String(e.loanId).startsWith('~') ? { id_source: 'inferred' as const } : {}),
});

// Cruza la cartera prendada contra las filas de UN corte (P1-P3).
export function matchPledgeBook(entries: PledgeEntry[], cutRows: StandardLoan[]): PledgeMatch[] {
  const loans = entries.map(entryAsLoan);
  const pairing = pairLoans(loans, cutRows.filter(r => !r.source_granularity || r.source_granularity === 'loan'));
  return entries.map((entry, i) => {
    const row = pairing.pairs.get(loans[i]) ?? null;
    if (!row) return { entry, row: null, status: 'no_aparece' as const, balance: null, collateral: 0 };
    const balance = num(row.outstanding_balance);
    const paid = !activeRows([row]).length || (balance ?? 0) <= 0;
    return { entry, row, status: paid ? 'liquidado' as const : 'encontrado' as const, balance, collateral: paid ? 0 : pledgedCollateral(entry, balance) };
  });
}

// Copia de la prenda que se guarda en cada corte: sin la nota (vive en el libro), que no interviene en el cálculo.
export const pledgedForCut = (entries: PledgeEntry[]): PledgeEntry[] => entries.map(({ note: _note, ...e }) => e);

// Copia del loan tape que se guarda en un corte con cartera prendada: solo las filas que cruzan con la prenda.
// computeAforo con `pledged` no usa el resto, y guardar el tape completo en cada corte (Red Girasol: 20 meses = 8.7 MB)
// hacía que el guardado tardara más que el límite del navegador y cayera, sin aviso, al respaldo legado.
export function pledgedTapeSnapshot(pledged: PledgeEntry[] | undefined, cutRows: StandardLoan[]): StandardLoan[] {
  if (!pledged?.length) return cutRows;
  return matchPledgeBook(pledged, cutRows).map(m => m.row).filter((r): r is StandardLoan => !!r);
}

// Registra el corte en que se volvió a encontrar cada crédito (no cambia la prenda ni da de baja nada).
export function touchPledgeBook(book: PledgeEntry[], matches: PledgeMatch[], cutoff: string): PledgeEntry[] {
  const seen = new Set(matches.filter(m => m.status === 'encontrado').map(m => m.entry.key));
  return book.map(e => seen.has(e.key) && (!e.lastSeen || e.lastSeen < cutoff) ? { ...e, lastSeen: cutoff } : e);
}

// Primera vez: la cartera prendada se toma de la selección guardada en el último corte (cortes anteriores a esta regla).
export function pledgeBookFromLegacyCut(cut: { cutoff: string; selectedLoanIndexes?: number[]; tapeSnapshot?: StandardLoan[] } | undefined): PledgeEntry[] {
  if (!cut?.selectedLoanIndexes?.length || !cut.tapeSnapshot?.length) return [];
  const rows = cut.selectedLoanIndexes.map(i => cut.tapeSnapshot![i]).filter(r => r && r.file_date === cut.cutoff);
  return rows.map(r => pledgeEntryFromRow(r, cut.cutoff));
}

// Captura explícita de la prenda (evita adivinar si "75" es % o pesos).
export type PledgeMode = 'total' | 'pct' | 'monto';
export const pledgeMode = (e: Pick<PledgeEntry, 'pledgedPct' | 'pledgedAmount'>): PledgeMode =>
  e.pledgedAmount !== null && e.pledgedAmount !== undefined ? 'monto' : e.pledgedPct !== null && e.pledgedPct !== undefined ? 'pct' : 'total';

export function pledgeFromMode(mode: PledgeMode, text: string): { pledgedPct: number | null; pledgedAmount: number | null } | null {
  if (mode === 'total') return { pledgedPct: null, pledgedAmount: null };
  const n = Number(String(text || '').replace(/[$,%\s]/g, ''));
  if (!Number.isFinite(n) || n <= 0) return null;
  if (mode === 'pct') return n > 100 ? null : { pledgedPct: n === 100 ? null : n / 100, pledgedAmount: null };
  return { pledgedPct: null, pledgedAmount: n };
}
