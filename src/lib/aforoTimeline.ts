// Línea de tiempo mensual del aforo de una facility: cada mes desde el inicio de la prenda (o el primer corte) hasta el
// último loan tape o corte disponible. Un mes está «calculado» si tiene corte guardado, «pendiente» si hay loan tape de
// ese mes pero no corte, y «sin_tape» si no hay cartera para medirlo (nunca se inventa un valor).

export type AforoMonthStatus = 'calculado' | 'pendiente' | 'sin_tape';
export interface AforoMonth { month: string; status: AforoMonthStatus; cutId?: string; cutoff?: string; tapeCutoff?: string }

const ym = (d: string | null | undefined) => (d && /^\d{4}-\d{2}/.test(d) ? d.slice(0, 7) : null);
const nextMonth = (m: string) => { const [y, mo] = m.split('-').map(Number); return mo === 12 ? `${y + 1}-01` : `${y}-${String(mo + 1).padStart(2, '0')}`; };

export function aforoMonths(starts: Array<string | null | undefined>, cuts: Array<{ id: string; cutoff: string }>, tapeCutoffs: string[], maxMonths = 60): AforoMonth[] {
  const startMonths = [...starts.map(ym), ...cuts.map(c => ym(c.cutoff))].filter((m): m is string => !!m).sort();
  const endMonths = [...cuts.map(c => ym(c.cutoff)), ...tapeCutoffs.map(ym)].filter((m): m is string => !!m).sort();
  const start = startMonths[0], end = endMonths.at(-1);
  if (!start || !end || end < start) return [];
  const out: AforoMonth[] = [];
  for (let m = start; m <= end && out.length < maxMonths; m = nextMonth(m)) {
    const cut = [...cuts].filter(c => ym(c.cutoff) === m).sort((a, b) => b.cutoff.localeCompare(a.cutoff))[0];
    const tapeCutoff = tapeCutoffs.filter(c => ym(c) === m).sort().at(-1);
    out.push(cut ? { month: m, status: 'calculado', cutId: cut.id, cutoff: cut.cutoff, tapeCutoff } : tapeCutoff ? { month: m, status: 'pendiente', tapeCutoff } : { month: m, status: 'sin_tape' });
  }
  return out;
}

const MONTHS = ['ene', 'feb', 'mar', 'abr', 'may', 'jun', 'jul', 'ago', 'sep', 'oct', 'nov', 'dic'];
export const monthLabel = (m: string) => `${MONTHS[Number(m.slice(5, 7)) - 1]}-${m.slice(2, 4)}`;
