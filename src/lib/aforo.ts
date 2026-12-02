// Aforo: colateral elegible ÷ saldo de la deuda, contra el mínimo del contrato.
//
// Fuentes, en orden: 1) reporte de cartera CEDIDA (si el cliente lo entrega); 2) se cruza crédito por crédito contra el
// LOAN TAPE del mismo corte (por ID; sin ID, por huella — loanIdentity.pairLoans); el loan tape manda en saldo y mora;
// 3) sin cartera cedida, el colateral es el loan tape completo. Reglas de elegibilidad configurables por facility
// (se irán afinando con el analista). Se guarda por cliente en client_settings (sin migración).

import { db, type Client, type LoanTape_DB } from '../db/index';
import type { StandardLoan } from './loanTapeAnalytics';
import { activeRows } from './loanTapeAnalytics';
import { pairLoans } from './loanIdentity';
import { availableAforoSources } from './aforoSources';
import { meetsCovenantLimit } from './covenantPeriodRules';
import { activePledges, matchPledgeBook, type PledgeEntry } from './aforoPledgeBook';
import type { AforoTier, CovenantGate } from './aforoTiers';
import type { AforoDebtLine } from './aforoDebt';
import { evaluateEligibility, hasCriteria, type EligibilityCheck, type EligibilityCriteria } from './aforoEligibility';

export const aforoKey = (clientId: string) => `finmonitor_aforo_${clientId}`;

export interface AforoTerms {
  requiredRatio: number | null;     // 1.3 = 130%
  requiredOperator?: 'gt' | 'gte' | 'lt' | 'lte' | 'none';
  maxDpdEligible: number;           // días de atraso máximos para ser elegible
  excludeNotInTape: boolean;        // crédito cedido que no aparece en el loan tape → no elegible
  balanceTolerancePct: number;      // diferencia de saldo cedido vs. loan tape que se marca
  criteria?: EligibilityCriteria;   // criterios de elegibilidad y concentración (aforoEligibility)
  strictRatio?: number | null;      // aforo estricto: se exige si algún covenant de la facility falla (aforoTiers N1-N2)
}

export const defaultAforoTerms = (): AforoTerms => ({ requiredRatio: null, maxDpdEligible: 90, excludeNotInTape: true, balanceTolerancePct: 0.01 });

export type CompactLoan = Pick<StandardLoan, 'loan_id' | 'client' | 'outstanding_balance' | 'days_overdue' | 'amount' | 'start_date' | 'end_date' | 'loan_status'>;

export interface AforoCut {
  id: string;
  transactionId: string;            // '' = general del cliente
  cutoff: string;                   // YYYY-MM-DD
  debtBalance: number;
  ceded?: { fileName: string; fileNames?: string[]; rows: CompactLoan[] };
  notes?: string;
  selectedLoanIndexes?: number[];
  loanTapeId?: string;
  loanTapeName?: string;
  termsSnapshot?: AforoTerms;
  tapeSnapshot?: StandardLoan[];
  pledged?: PledgeEntry[];          // cartera prendada vigente al corte (aforoPledgeBook)
  covenantGateOverride?: 'cumplen' | 'incumplen';
  covenantGate?: CovenantGate;      // evaluación de covenants al guardar (informativa)
  debtSource?: 'disposiciones' | 'manual';
  debtLines?: AforoDebtLine[];
  createdAt: string;
  createdBy?: string;
  snapshot?: { ratio: number | null; eligible: number; required: number | null; status: AforoStatus };
  reported?: ReportedAforo;         // aforo oficial del reporte del fiduciario / administrador (manda sobre el cálculo)
}

// Aforo calculado por el fiduciario o administrador con la fórmula completa del contrato (VPN, IMOR 16, reservas,
// excesos de concentración). Cuando existe, es el aforo del corte; el cálculo de FinMonitor queda como referencia.
export interface ReportedAforo {
  source: string;                   // "Reporte CxC fideicomiso F/1403 (CXC)"
  fileName: string;
  reportDate: string;               // fecha del reporte
  ratio: number;
  principal: number;                // saldo del principal que usa el reporte
  collateral: number;               // numerador del aforo
  imor16?: number | null;           // IMOR 16 que usa el reporte (define el aforo aplicable)
  imor16Label?: string;             // mes del IMOR 16 (el reporte lo trae con desfase)
  components?: Array<{ label: string; value: number; sign: 1 | -1 }>;
  notes?: string;
}

export interface AforoStore { terms: Record<string, AforoTerms>; cuts: AforoCut[]; books?: Record<string, PledgeEntry[]> }

export type LoanAforoStatus = 'elegible' | 'no_elegible_mora' | 'no_en_loan_tape' | 'sin_saldo' | 'no_aparece' | 'no_elegible_criterio';
export type AforoStatus = 'cumple' | 'incumple' | 'sin_requerido' | 'sin_deuda' | 'sin_colateral' | 'pausado' | 'no_aplica';

export interface AforoLoanRow {
  loanId: string;
  client: string;
  cededBalance: number | null;
  tapeBalance: number | null;
  collateral: number;               // saldo que cuenta como colateral (loan tape si se encontró, si no el cedido)
  dpd: number | null;
  status: LoanAforoStatus;
  balanceDiff: number | null;       // cedido − loan tape
  flagBalance: boolean;
  pledgedPct?: number | null;       // prenda parcial (aforoPledgeBook P2)
  pledgedAmount?: number | null;
  reason?: string;                  // por qué no cumple un criterio de elegibilidad
  concentrationHaircut?: number;    // exceso de concentración descontado de este crédito
}

export interface AforoResult {
  mode: 'cedida' | 'loan_tape' | 'seleccion';
  rows: AforoLoanRow[];
  totals: { loans: number; collateral: number; eligible: number; ineligibleDpd: number; notInTape: number; balanceDiffs: number; missing?: number; ineligibleCriteria?: number; concentrationExcess?: number };
  matched: number;
  matchedByFingerprint: number;
  ratio: number | null;
  required: number | null;
  requiredOperator?: AforoTerms['requiredOperator'];
  requiredCollateral: number | null;
  excess: number | null;            // + exceso / − faltante de colateral elegible
  status: AforoStatus;
  breachLevel?: 1 | 2;
  tier?: AforoTier;
  condition?: import('./aforoPeriodRules').AforoRuleCondition;
  reported?: ReportedAforo;         // presente si el aforo es el del reporte oficial
  computedRatio?: number | null;    // aforo que calcula FinMonitor (referencia cuando hay reporte oficial)
  computedEligible?: number;        // colateral elegible que calcula FinMonitor (referencia)
  trusteeRatio?: number;            // razón que reporta el fiduciario con su propio saldo de principal
  debtUsed?: number;                // saldo de la deuda con el que se calculó la razón oficial
  eligibilityChecks?: EligibilityCheck[];
  tapeAvailable: boolean;
}

// Fila del loan tape que respalda cada renglón del aforo (perfil de la cartera). Fuera del renglón para que
// los renglones sigan siendo datos planos y comparables.
const ROW_TAPE = new WeakMap<AforoLoanRow, StandardLoan>();
export const aforoRowTape = (row: AforoLoanRow) => ROW_TAPE.get(row);

const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : null);

// "1.3", "1.3x", "130%", "130" → 1.3
export function parseRequiredRatio(input: string): number | null {
  const raw = String(input || '').trim().replace(/x$/i, '').replace(',', '.');
  if (!raw) return null;
  const pct = raw.endsWith('%');
  const n = Number(raw.replace('%', ''));
  if (!Number.isFinite(n) || n <= 0) return null;
  return pct || n > 10 ? n / 100 : n;
}

export function computeAforo(cut: AforoCut, terms: AforoTerms, tapeRowsAll: StandardLoan[]): AforoResult {
  terms = cut.termsSnapshot ?? terms;
  tapeRowsAll = cut.tapeSnapshot ?? tapeRowsAll;
  const tapeRows = activeRows(tapeRowsAll).filter(r => !cut.cutoff || r.file_date === cut.cutoff);
  const tapeAvailable = tapeRowsAll.some(r => !cut.cutoff || r.file_date === cut.cutoff);
  const rows: AforoLoanRow[] = [];
  let matched = 0, matchedByFingerprint = 0;

  const statusFor = (dpd: number | null, inTape: boolean, balance: number): LoanAforoStatus => {
    if (balance <= 0) return 'sin_saldo';
    if (!inTape && terms.excludeNotInTape && tapeAvailable) return 'no_en_loan_tape';
    if (dpd !== null && dpd > terms.maxDpdEligible) return 'no_elegible_mora';
    return 'elegible';
  };

  if (cut.ceded?.rows.length) {
    const ceded = activeRows(cut.ceded.rows as StandardLoan[]);
    const pairing = pairLoans(ceded, tapeRows);
    matched = pairing.pairs.size; matchedByFingerprint = pairing.byFingerprint;
    ceded.forEach(c => {
      const t = pairing.pairs.get(c);
      const cededBalance = num(c.outstanding_balance);
      const tapeBalance = t ? num(t.outstanding_balance) : null;
      const collateral = Math.max(0, tapeBalance ?? cededBalance ?? 0);
      const dpd = t ? num(t.days_overdue) : num(c.days_overdue);
      const diff = cededBalance !== null && tapeBalance !== null ? cededBalance - tapeBalance : null;
      rows.push({
        loanId: String(c.loan_id ?? t?.loan_id ?? '—'), client: String(c.client ?? t?.client ?? ''),
        cededBalance, tapeBalance, collateral, dpd, balanceDiff: diff,
        flagBalance: diff !== null && Math.abs(diff) > Math.max(1, Math.abs(tapeBalance || 0) * terms.balanceTolerancePct),
        status: statusFor(dpd, !!t, collateral),
      });
      if (t) ROW_TAPE.set(rows[rows.length - 1], t);
    });
  } else if (cut.pledged) {
    const cutRows = tapeRowsAll.filter(r => r.file_date === cut.cutoff);
    matchPledgeBook(activePledges(cut.pledged, cut.cutoff), cutRows).forEach(m => {
      const dpd = m.row ? num(m.row.days_overdue) : null;
      rows.push({
        loanId: String(m.row?.loan_id ?? m.entry.loanId ?? '—'), client: String(m.row?.client ?? m.entry.client ?? ''), cededBalance: null,
        tapeBalance: m.balance, collateral: m.collateral, dpd, balanceDiff: null, flagBalance: false,
        pledgedPct: m.entry.pledgedPct ?? null, pledgedAmount: m.entry.pledgedAmount ?? null,
        status: m.status === 'no_aparece' ? 'no_aparece' : m.status === 'liquidado' ? 'sin_saldo' : statusFor(dpd, true, m.collateral),
      });
      if (m.row) ROW_TAPE.set(rows[rows.length - 1], m.row);
    });
  } else {
    const selectedIndexes = cut.selectedLoanIndexes ? new Set(cut.selectedLoanIndexes) : null;
    const collateralRows = selectedIndexes ? activeRows(tapeRowsAll.filter((r, i) => selectedIndexes.has(i) && r.file_date === cut.cutoff)) : tapeRows;
    collateralRows.forEach(t => {
      const collateral = Math.max(0, num(t.outstanding_balance) ?? 0);
      rows.push({
        loanId: String(t.loan_id ?? '—'), client: String(t.client ?? ''), cededBalance: null, tapeBalance: num(t.outstanding_balance),
        collateral, dpd: num(t.days_overdue), balanceDiff: null, flagBalance: false, status: statusFor(num(t.days_overdue), true, collateral),
      });
      if (t) ROW_TAPE.set(rows[rows.length - 1], t);
    });
  }

  // Criterios de elegibilidad y concentración (aforoEligibility E1-E3).
  let eligibilityChecks: EligibilityCheck[] | undefined;
  let concentrationExcess = 0;
  if (hasCriteria(terms.criteria)) {
    const outcome = evaluateEligibility(rows.map((r, i) => ({ key: i, row: ROW_TAPE.get(r), collateral: r.collateral, eligible: r.status === 'elegible' })), terms.criteria, cut.cutoff);
    outcome.reasons.forEach((why, i) => { rows[i].status = 'no_elegible_criterio'; rows[i].reason = why; });
    outcome.haircut.forEach((amount, i) => { rows[i].concentrationHaircut = amount; });
    eligibilityChecks = outcome.checks;
    concentrationExcess = outcome.concentrationExcess;
  }
  const sumBy = (pred: (r: AforoLoanRow) => boolean) => rows.filter(pred).reduce((a, r) => a + r.collateral, 0);
  const eligible = Math.max(0, sumBy(r => r.status === 'elegible') - concentrationExcess);
  const totals = {
    loans: rows.length,
    collateral: sumBy(() => true),
    eligible,
    ineligibleDpd: sumBy(r => r.status === 'no_elegible_mora'),
    notInTape: sumBy(r => r.status === 'no_en_loan_tape'),
    missing: rows.filter(r => r.status === 'no_aparece').length,
    ineligibleCriteria: sumBy(r => r.status === 'no_elegible_criterio'),
    concentrationExcess,
    balanceDiffs: rows.filter(r => r.flagBalance).length,
  };
  const debt = cut.debtBalance;
  const ratio = Number.isFinite(debt) && debt > 0 && rows.length > 0 ? eligible / debt : null;
  const requiredOperator = terms.requiredOperator || 'gte';
  const required = requiredOperator === 'none' ? null : terms.requiredRatio;
  const requiredCollateral = required !== null && Number.isFinite(debt) && debt > 0 ? required * debt : null;
  const excess = requiredCollateral !== null && rows.length > 0 ? eligible - requiredCollateral : null;
  const status: AforoStatus = !Number.isFinite(debt) || debt <= 0 ? 'sin_deuda' : !rows.length ? 'sin_colateral' : required === null ? 'sin_requerido' : (requiredOperator === 'gte' ? (ratio as number) + 1e-9 >= required : meetsCovenantLimit(ratio as number, requiredOperator, required)) ? 'cumple' : 'incumple';
  return { mode: cut.ceded?.rows.length ? 'cedida' : cut.pledged || cut.selectedLoanIndexes ? 'seleccion' : 'loan_tape', rows, totals, matched, matchedByFingerprint, ratio, required, requiredOperator, requiredCollateral, excess, status, tapeAvailable, eligibilityChecks };
}

// Holgura positiva: margen disponible; negativa: distancia que excede el límite.
export function aforoHeadroom(result: AforoResult) {
  const upper = result.requiredOperator === 'lt' || result.requiredOperator === 'lte';
  const ratio = result.ratio === null || result.required === null ? null : upper ? result.required - result.ratio : result.ratio - result.required;
  const collateral = result.excess === null ? null : upper ? -result.excess : result.excess;
  return { ratio, collateral, upper };
}

export function aforoRequirementLabel(result: AforoResult): string {
  if (result.required === null) return 'Sin límite';
  const operator = result.requiredOperator || 'gte';
  const symbol = { gt: '>', gte: '≥', lt: '<', lte: '≤', none: '' }[operator];
  return `${symbol} ${result.required.toFixed(2)}x`;
}

export function aforoForMonitoring(result: AforoResult, paused: boolean): AforoResult {
  return paused ? { ...result, status: 'pausado', breachLevel: undefined } : result;
}

export function aforoSourcesForCut(tapes: LoanTape_DB[], clientId: string, cutoff: string) {
  return availableAforoSources(tapes, clientId).map(t => ({
    id: t.id, name: t.fileName, rows: t.rows.filter(r => r.file_date === cutoff),
  })).filter(t => t.rows.length > 0);
}

export function validateAforoTerms(requiredText: string, maxDpdText: string): string | null {
  if (requiredText.trim() && parseRequiredRatio(requiredText) === null) return 'Captura un aforo requerido positivo, por ejemplo 1.3x o 130%.';
  const maxDpd = Number(maxDpdText);
  if (!maxDpdText.trim() || !Number.isInteger(maxDpd) || maxDpd < 0) return 'Los días máximos de atraso deben ser un entero mayor o igual a cero.';
  return null;
}

export const compactLoans = (rows: StandardLoan[]): CompactLoan[] =>
  rows.map(r => ({ loan_id: r.loan_id, client: r.client, outstanding_balance: r.outstanding_balance, days_overdue: r.days_overdue, amount: r.amount, start_date: r.start_date, end_date: r.end_date, loan_status: r.loan_status }));

export async function loadAforo(clientId: string): Promise<AforoStore> {
  const s = await db.getClientSetting<AforoStore>(clientId, aforoKey(clientId), { terms: {}, cuts: [] });
  // Se conserva todo lo guardado (cartera prendada incluida); antes se descartaba `books` y la lista se veía vacía.
  return { ...s, terms: s?.terms || {}, cuts: Array.isArray(s?.cuts) ? s.cuts : [], books: s?.books && typeof s.books === 'object' ? s.books : {} };
}

export async function saveAforo(clientId: string, store: AforoStore): Promise<void> {
  await db.setClientSetting(clientId, aforoKey(clientId), store);
}

// El histórico de aforo del reporte de monitoreo (client.aforoHistory) se alimenta de los cortes calculados.
export function aforoHistoryEntry(cut: AforoCut, result: AforoResult): Client['aforoHistory'][number] {
  return {
    month: cut.cutoff.slice(0, 7),
    value: result.ratio === null ? 'N/D' : `${result.ratio.toFixed(2)}x`,
    status: result.status === 'cumple' ? 'good' : result.status === 'incumple' ? 'bad' : 'warning',
    evaluated: result.status === 'cumple' || result.status === 'incumple',
    ...(cut.transactionId ? { transactionId: cut.transactionId } : {}),
  };
}

// El reporte mensual conserva el último corte de cada línea y no borra otras líneas del cliente.
export function mergeAforoMonthlyHistory(existing: Client['aforoHistory'], transactionId: string, history: Array<{ cut: AforoCut; result: AforoResult }>, previousMonths: string[] = []): Client['aforoHistory'] {
  const byMonth = new Map<string, Client['aforoHistory'][number]>();
  for (const item of [...history].filter(h => h.cut.transactionId === transactionId).sort((a, b) => a.cut.cutoff.localeCompare(b.cut.cutoff))) {
    const entry = aforoHistoryEntry(item.cut, item.result);
    byMonth.set(entry.month, entry);
  }
  const managedMonths = new Set([...previousMonths, ...byMonth.keys()]);
  return [...existing.filter(h => (h.transactionId || '') !== transactionId || !managedMonths.has(h.month)), ...byMonth.values()];
}

// ── Reporte Excel (mismo estilo Axcess que loan tapes) ───────────────────────────────────────────────────────────────
import type { SheetDef } from './export';
import { F, FMT, SheetBuilder } from './loanTapeReport';
import { AXC } from './xlsxCharts';

export const STATUS_LABEL: Record<LoanAforoStatus, string> = { elegible: 'Elegible', no_elegible_mora: 'No elegible (mora)', no_en_loan_tape: 'No está en el loan tape', sin_saldo: 'Liquidado / sin saldo', no_aparece: 'No aparece en el tape (¿liquidado?)', no_elegible_criterio: 'No cumple criterio de elegibilidad' };

export function buildAforoSheets(clientName: string, facilityName: string, cut: AforoCut, terms: AforoTerms, r: AforoResult, history: Array<{ cut: AforoCut; result: AforoResult }>): SheetDef[] {
  terms = cut.termsSnapshot ?? terms;
  const sheets: SheetDef[] = [];
  {
    const s = new SheetBuilder('Resumen', [44, 20, 16]);
    s.title(`AFORO — ${clientName.toUpperCase()} · ${facilityName}`);
    s.text(`Corte ${cut.cutoff} · colateral: ${r.mode === 'cedida' ? `cartera cedida (${cut.ceded?.fileName}) cruzada contra el loan tape` : r.mode === 'seleccion' ? 'créditos seleccionados del loan tape' : 'loan tape completo (sin reporte de cartera cedida)'}`);
    s.blank();
    const base = s.baseCell('Saldo de la deuda', cut.debtBalance);
    const eligibleRow = s.next + 6;   // subtítulo, encabezado y 5º renglón de datos = colateral elegible
    s.table('CÁLCULO', ['Concepto', 'Valor'], [
      ['Créditos en el colateral', r.totals.loans],
      ['Colateral total', F(r.totals.collateral, FMT.money)],
      ['   No elegible por mora (> ' + terms.maxDpdEligible + ' días)', F(r.totals.ineligibleDpd, FMT.money)],
      ['   No está en el loan tape', F(r.totals.notInTape, FMT.money)],
      ['Colateral elegible', F(r.totals.eligible, FMT.money)],
      ['Aforo = colateral elegible ÷ deuda', r.ratio === null ? 'N/D' : { __fmtNum: true, raw: `=IFERROR(B${eligibleRow}/${base},0)`, fmt: '0.00"x"', result: r.ratio ?? 0 } as any],
      ['Aforo requerido', r.required === null ? 'Sin capturar' : F(r.required, '0.00"x"')],
      ['Condición del aforo', aforoRequirementLabel(r)],
      ['Holgura de aforo (veces)', aforoHeadroom(r).ratio === null ? 'N/D' : F(aforoHeadroom(r).ratio!, '0.00\"x\"')],
      ['Holgura de colateral', aforoHeadroom(r).collateral === null ? 'N/D' : F(aforoHeadroom(r).collateral!, FMT.money)],
      ['Colateral requerido', r.requiredCollateral === null ? '—' : F(r.requiredCollateral, FMT.money)],
      ['Exceso (+) / faltante (−)', r.excess === null ? '—' : F(r.excess, FMT.money)],
      ['Estatus', r.status === 'no_aplica' ? 'NO APLICA' : r.status === 'pausado' ? 'SIN MONITOREO' : r.status === 'cumple' ? 'CUMPLE' : r.status === 'incumple' ? `INCUMPLE${r.breachLevel ? ` · NIVEL ${r.breachLevel}` : ''}` : r.status === 'sin_requerido' ? 'Falta capturar el aforo requerido' : r.status === 'sin_colateral' ? 'Sin colateral para evaluar' : 'Falta el saldo de la deuda'],
      ['Créditos cruzados con el loan tape', r.mode === 'cedida' ? `${r.matched} de ${r.totals.loans}${r.matchedByFingerprint ? ` (${r.matchedByFingerprint} por huella)` : ''}` : '—'],
      ['Diferencias de saldo cedido vs. loan tape', r.totals.balanceDiffs],
      ['Nivel de aforo exigido', r.tier?.strict != null ? `${r.tier.applied === 'estricto' ? 'Estricto' : 'Laxo'} · laxo ${r.tier.lax === null ? 'N/D' : r.tier.lax.toFixed(2) + 'x'} / estricto ${r.tier.strict.toFixed(2)}x` : 'Un solo nivel'],
      ['Covenants de la facility', r.tier?.gate ? `${r.tier.gate.status === 'cumplen' ? 'En cumplimiento' : r.tier.gate.status === 'incumplen' ? 'Algún covenant incumple' : 'Sin confirmar'}${r.tier.gate.source === 'manual' ? ' (fijado por el analista)' : ''}${r.tier.gate.failing.length ? ` · incumplen: ${r.tier.gate.failing.join(', ')}` : ''}` : '—'],
      ['Saldo de la deuda: fuente', cut.debtSource === 'disposiciones' ? 'Disposiciones y pagos de capital (Transacciones)' : 'Captura manual'],
      ['Créditos prendados que no aparecen en el tape', r.totals.missing ?? 0],
      ['Descontado por criterios de elegibilidad', F((r.totals.ineligibleCriteria ?? 0) + (r.totals.concentrationExcess ?? 0), FMT.money)],
      ...(r.eligibilityChecks || []).map(c => [`   ${c.label} (${c.limit})`, `${c.ok ? 'Cumple' : 'No cumple'} · ${c.observed}`]),
    ], []);
    sheets.push(s.done());
  }
  {
    const s = new SheetBuilder('Créditos', [18, 34, 16, 16, 16, 10, 22, 16, 16], AXC.cyan);
    s.title(`CRÉDITOS DEL COLATERAL — corte ${cut.cutoff}`);
    s.blank();
    const prenda = (x: AforoLoanRow) => x.pledgedAmount != null ? `Hasta ${x.pledgedAmount.toFixed(2)}` : x.pledgedPct != null ? `${(x.pledgedPct * 100).toFixed(2)}%` : '100.00%';
    s.table('DETALLE', ['Crédito', 'Cliente', 'Saldo cedido', 'Saldo loan tape', 'Colateral', 'Días atraso', 'Estatus', 'Dif. saldo', 'Prenda'],
      r.rows.map(x => [x.loanId, x.client, x.cededBalance, x.tapeBalance, x.collateral, x.dpd, STATUS_LABEL[x.status], x.balanceDiff, prenda(x)]),
      [undefined, undefined, 'money', 'money', 'money', 'int', undefined, 'money'],
      ['TOTAL', '', r.rows.reduce((a, x) => a + (x.cededBalance || 0), 0), r.rows.reduce((a, x) => a + (x.tapeBalance || 0), 0), r.totals.collateral, null, '', null, ''], { sum: [2, 3, 4] });
    sheets.push(s.done({ freezeRows: 4 }));
  }
  {
    const issues = r.rows.filter(x => x.status !== 'elegible' || x.flagBalance);
    const s = new SheetBuilder('Discrepancias', [18, 34, 16, 16, 10, 26], AXC.red);
    s.title('DISCREPANCIAS Y NO ELEGIBLES');
    s.blank();
    s.table('CRÉDITOS A REVISAR', ['Crédito', 'Cliente', 'Saldo cedido', 'Saldo loan tape', 'Días atraso', 'Motivo'],
      issues.length ? issues.map(x => [x.loanId, x.client, x.cededBalance, x.tapeBalance, x.dpd, x.status !== 'elegible' ? STATUS_LABEL[x.status] : 'Saldo cedido ≠ loan tape']) : [['—', 'Sin discrepancias', null, null, null, '']],
      [undefined, undefined, 'money', 'money', 'int']);
    sheets.push(s.done());
  }
  if (history.length) {
    const s = new SheetBuilder('Histórico', [14, 18, 18, 12, 12, 14, 16, 16, 18, 18], AXC.green);
    s.title('HISTÓRICO DE AFORO');
    s.blank();
    const t = s.table('POR CORTE', ['Corte', 'Deuda', 'Colateral elegible', 'Aforo', 'Requerido', 'Estatus', 'Condición', 'Holgura (veces)', 'Holgura de colateral', 'Nivel de incumplimiento'],
      history.map(h => [h.cut.cutoff, h.cut.debtBalance, h.result.totals.eligible, h.result.ratio, h.result.required, h.result.status, aforoRequirementLabel(h.result), aforoHeadroom(h.result).ratio, aforoHeadroom(h.result).collateral, h.result.breachLevel ?? null]),
      [undefined, 'money', 'money', 'dec2', 'dec2', undefined, undefined, 'dec2', 'money'], undefined, { ratio: [[3, 2, 1]] });
    s.chart(t, { title: 'Aforo vs. requerido', kind: 'line', series: [{ col: 3, color: AXC.deep, labels: true, fmt: '0.00"x"' }, { col: 4, color: AXC.red }], yFmt: '0.00"x"' });
    sheets.push(s.done());
  }
  return sheets;
}
