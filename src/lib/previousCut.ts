// Corte contra el que se compara el saldo de un tape. Antes se usaba el último archivo SUBIDO: CAPEM nov-26 se comparó contra
// oct-23 y avisó un salto de 79% que no existía (contra oct-26 fue 2.64%). Aquí se elige por fecha de corte, no de carga.
export interface TapeCut { fileName: string; cutoff: string; total: number }   // cutoff AAAA-MM-DD
export interface BalanceChange { previousCutoff: string; previousTotal: number; deltaPct: number }

type Row = { file_date?: string | null; outstanding_balance?: number | null };
const MONTHS = ['ene', 'feb', 'mar', 'abr', 'may', 'jun', 'jul', 'ago', 'sep', 'oct', 'nov', 'dic'];
export const monthLabel = (cutoff: string) => `${MONTHS[Number(cutoff.slice(5, 7)) - 1] || '?'}-${cutoff.slice(2, 4)}`;

// Un archivo puede traer varios meses (matriz mensual): un total por mes. Las filas sin fecha de corte no se comparan.
export function tapeCuts(fileName: string, rows: Row[]): TapeCut[] {
  const byMonth = new Map<string, TapeCut>();
  for (const r of rows) {
    const date = String(r.file_date || '');
    if (!/^\d{4}-\d{2}/.test(date)) continue;
    const cut = byMonth.get(date.slice(0, 7)) || { fileName, cutoff: date, total: 0 };
    cut.total += Number(r.outstanding_balance) || 0;
    if (date > cut.cutoff) cut.cutoff = date;
    byMonth.set(date.slice(0, 7), cut);
  }
  return [...byMonth.values()].sort((a, b) => (a.cutoff < b.cutoff ? -1 : 1));
}

// Nombre del archivo sin fechas: distingue "Loan Tape - Crédito" de "Loan Tape - Factoraje" del mismo mes.
const signature = (name: string) => name.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/\.[a-z]+$/, '')
  .replace(/enero|febrero|marzo|abril|mayo|junio|julio|agosto|septiembre|octubre|noviembre|diciembre/g, ' ').replace(/[^a-z]+/g, ' ').trim();

// Más de 3 meses entre cortes ya no es "el corte anterior": crecer 40% en un año es normal y el aviso sería ruido.
const MAX_GAP_MONTHS = 3;
const monthIndex = (month: string) => Number(month.slice(0, 4)) * 12 + Number(month.slice(5, 7));

// Producto que declara el nombre: un archivo de crédito no se compara contra uno de factoraje (Capital X abr-26 vs mar-26).
const products = (name: string) => (signature(name).match(/credito|factoraje|arrendamiento|nomina/g) || []).filter((p, i, all) => all.indexOf(p) === i).sort().join('+');

export function balanceChange(fileName: string, rows: Row[], others: TapeCut[]): BalanceChange | null {
  const current = tapeCuts(fileName, rows).at(-1);
  if (!current) return null;
  const month = (c: TapeCut) => c.cutoff.slice(0, 7);
  const before = others.filter(c => month(c) < month(current) && c.total > 0);
  if (!before.length) return null;
  const last = before.map(month).sort().at(-1)!;
  if (monthIndex(month(current)) - monthIndex(last) > MAX_GAP_MONTHS) return null;
  let same = before.filter(c => month(c) === last);
  // Varios archivos en ese mes: el del mismo tipo; si no se distingue cuál es, no se compara.
  if (same.length > 1) same = same.filter(c => signature(c.fileName) === signature(fileName));
  same = same.filter(c => products(c.fileName) === products(fileName));
  if (!same.length || same.some(c => Math.abs(c.total - same[0].total) > 1)) return null;
  return { previousCutoff: same[0].cutoff, previousTotal: same[0].total, deltaPct: (current.total - same[0].total) / same[0].total };
}

export const BALANCE_CHANGE_TOLERANCE = 0.4;   // ±40% contra el corte anterior → se avisa
export function balanceChangeMessage(change: BalanceChange | null): string | null {
  if (!change || Math.abs(change.deltaPct) <= BALANCE_CHANGE_TOLERANCE) return null;
  return `⚠ El saldo cambió ${(change.deltaPct * 100).toFixed(2)}% vs. ${monthLabel(change.previousCutoff)} ($${Math.round(change.previousTotal).toLocaleString('es-MX')}) — revisa si es correcto.`;
}
