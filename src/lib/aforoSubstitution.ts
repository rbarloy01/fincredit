// Sustitución de cartera prendada: liberar créditos de la prenda y meter otros en un solo movimiento.
//
// Reglas:
//  S1. Un movimiento tiene fecha, etiqueta y motivo. Los liberados quedan con fecha de baja = fecha del movimiento
//      (aforoPledgeBook P4: nada se borra, los cortes anteriores no cambian) y el motivo en su nota.
//      Los nuevos entran con "prendado desde" = fecha del movimiento y la etiqueta como ampliación (P5).
//  S2. Sugerencia de qué liberar: solo lo que el propio cálculo del aforo ya no cuenta como elegible
//      (no aparece en el tape, liquidado / sin saldo, mora por encima del límite, no cumple un criterio).
//      El analista decide; la sugerencia no libera nada sola.
//  S3. Propuesta de reemplazos: solo créditos del tape del corte que hoy no están prendados y que el cálculo del
//      aforo consideraría elegibles. Se toman primero los de menos días de atraso y, a igualdad, los de mayor saldo,
//      hasta cubrir el faltante. Es una propuesta: el resultado real (con concentración) se recalcula con la prenda
//      completa antes de aplicar.
import type { StandardLoan } from './loanTapeAnalytics';
import type { AforoLoanRow, LoanAforoStatus } from './aforo';
import { pledgeEntryFromRow, type PledgeEntry } from './aforoPledgeBook';

export interface SubstitutionPlan {
  date: string;          // fecha del movimiento (contrato / convenio de sustitución)
  label: string;         // "Sustitución 11-12-2026"
  reason: string;        // motivo general (se guarda en la nota de los liberados)
  release: string[];     // keys de PledgeEntry a liberar
  add: StandardLoan[];   // créditos del tape que entran
}

const RELEASE_REASON: Partial<Record<LoanAforoStatus, string>> = {
  no_aparece: 'No aparece en el loan tape',
  sin_saldo: 'Liquidado / sin saldo',
  no_elegible_mora: 'Mora por encima del límite',
  no_elegible_criterio: 'No cumple criterio de elegibilidad',
};

// S2. `rows` son las filas del aforo calculado con `active` (mismo orden: computeAforo recorre la prenda activa en orden).
export function releaseSuggestions(active: PledgeEntry[], rows: AforoLoanRow[]): Map<string, string> {
  const out = new Map<string, string>();
  if (rows.length !== active.length) return out;
  rows.forEach((r, i) => {
    const why = RELEASE_REASON[r.status];
    if (why) out.set(active[i].key, r.status === 'no_elegible_criterio' && r.reason ? `${why}: ${r.reason}` : why);
  });
  return out;
}

export interface Candidate { row: StandardLoan; collateral: number; eligible: boolean }

// S3.
export function proposeReplacements(candidates: Candidate[], need: number): StandardLoan[] {
  if (!(need > 0)) return [];
  const pool = candidates.filter(c => c.eligible && c.collateral > 0)
    .sort((a, b) => (a.row.days_overdue ?? 0) - (b.row.days_overdue ?? 0) || b.collateral - a.collateral);
  const picked: StandardLoan[] = [];
  let sum = 0;
  for (const c of pool) {
    if (sum >= need) break;
    picked.push(c.row); sum += c.collateral;
  }
  return picked;
}

// Prenda activa simulada al corte: sin los liberados y con los nuevos (sin importar la fecha del movimiento),
// para ver la cobertura que quedaría.
export function simulateActive(active: PledgeEntry[], plan: Pick<SubstitutionPlan, 'release' | 'add'>, cutoff: string): PledgeEntry[] {
  const out = new Set(plan.release);
  return [...active.filter(e => !out.has(e.key)), ...plan.add.map(r => pledgeEntryFromRow(r, cutoff, { effectiveFrom: cutoff }))];
}

// S1.
export function applySubstitution(book: PledgeEntry[], plan: SubstitutionPlan, cutoff: string): PledgeEntry[] {
  const out = new Set(plan.release);
  const reason = plan.reason.trim();
  const tag = `${plan.label.trim() || 'Sustitución'} (${plan.date})${reason ? `: ${reason}` : ''}`;
  const released = book.map(e => (out.has(e.key) ? { ...e, removedAt: plan.date, note: e.note ? `${e.note} · Liberado en ${tag}` : `Liberado en ${tag}` } : e));
  const added = plan.add.map(r => pledgeEntryFromRow(r, cutoff, { effectiveFrom: plan.date, tranche: plan.label.trim() || `Sustitución ${plan.date}` }));
  return [...released, ...added];
}

// Movimientos registrados (para la bitácora): agrupa por fecha + etiqueta las altas y las bajas.
export function pledgeMovements(book: PledgeEntry[]) {
  const by = new Map<string, { date: string; label: string; added: PledgeEntry[]; released: PledgeEntry[] }>();
  const get = (date: string, label: string) => {
    const k = `${date}|${label}`;
    if (!by.has(k)) by.set(k, { date, label, added: [], released: [] });
    return by.get(k)!;
  };
  for (const e of book) {
    get((e.effectiveFrom || e.addedAt || '').slice(0, 10), e.tranche || 'Prenda inicial').added.push(e);
    if (e.removedAt) {
      const m = /Liberado en (.+?) \((\d{4}-\d{2}-\d{2})\)/.exec(e.note || '');
      get(e.removedAt, m ? m[1] : 'Baja').released.push(e);
    }
  }
  return [...by.values()].sort((a, b) => b.date.localeCompare(a.date));
}
