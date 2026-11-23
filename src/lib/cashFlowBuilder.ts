// Flujo de efectivo construido desde los estados financieros (método indirecto) y flujo proyectado.
//
// Histórico — para cada par de cortes consecutivos:
//   utilidad neta del periodo (el ER viene ACUMULADO del año: mismo año → actual − previo; previo = cierre del año
//   anterior → acumulado completo; cualquier otro hueco → sin dato)
//   + partidas que no son efectivo (Δ estimación preventiva, Δ depreciación/amortización acumulada)
//   ± capital de trabajo (cartera, cuentas por cobrar, impuestos, cuentas por pagar…) = flujo de operación
//   inversión = Δ activo fijo bruto y otros activos; financiamiento = Δ deuda y Δ capital aportado.
//   Debe cuadrar con el cambio real en efectivo; lo que no cuadra se muestra como "partidas no conciliadas" y se explica
//   (resultados acumulados del balance que no corresponden a la utilidad del ER, descuadre del balance, cuentas sin dato).
//
// Clasificación: la jerarquía role/parent del balance (withHierarchySections → classifyAccount) dice la sección y el
// grupo de cada cuenta; getMetric identifica efectivo, cartera y estimación. Solo dentro de una sección ya identificada
// se usa el nombre para separar, p. ej., la depreciación acumulada del activo fijo. Sin jerarquía se usa un modo
// resumido con getMetric (nunca se adivina el balance completo por nombre).
//
// Proyectado — mensual a 12–24 meses con supuestos editables cuyos valores por defecto salen de la historia.

import type { FinancialStatement_DB, InstitutionalLiability_DB } from '../db/index';
import { classifyAccount, normalizeAccountName as nkey, withHierarchySections } from './accountClassification';
import { getMetric, incomeSpan } from './financialMetrics';
import { projectPrincipal } from './institutionalLiabilitiesAnalytics';
import { classifyDpd } from './portfolioRules';
import type { StandardLoan } from './loanTapeAnalytics';

// ── Tipos ────────────────────────────────────────────────────────────────────

export type CashFlowCategory =
  | 'efectivo' | 'cartera' | 'estimacion' | 'depreciacion' | 'capital_trabajo_activo' | 'capital_trabajo_pasivo' | 'sin_clasificar'
  | 'activo_fijo' | 'otros_activos' | 'deuda' | 'aportaciones' | 'resultados';
export type CashFlowActivity = 'efectivo' | 'operacion' | 'inversion' | 'financiamiento' | 'resultados';

export const CATEGORY_LABELS: Record<CashFlowCategory, string> = {
  efectivo: 'Efectivo y equivalentes',
  cartera: 'Cartera de crédito',
  estimacion: 'Estimación preventiva (no es efectivo)',
  depreciacion: 'Depreciación y amortización (no es efectivo)',
  capital_trabajo_activo: 'Capital de trabajo — activos',
  capital_trabajo_pasivo: 'Capital de trabajo — pasivos',
  sin_clasificar: 'Cuentas sin clasificar',
  activo_fijo: 'Activo fijo (bruto)',
  otros_activos: 'Otros activos',
  deuda: 'Deuda y acreedores con costo',
  aportaciones: 'Capital aportado',
  resultados: 'Resultados acumulados',
};

const ACTIVITY_OF: Record<CashFlowCategory, CashFlowActivity> = {
  efectivo: 'efectivo', cartera: 'operacion', estimacion: 'operacion', depreciacion: 'operacion',
  capital_trabajo_activo: 'operacion', capital_trabajo_pasivo: 'operacion', sin_clasificar: 'operacion',
  activo_fijo: 'inversion', otros_activos: 'inversion', deuda: 'financiamiento', aportaciones: 'financiamiento', resultados: 'resultados',
};

export const CATEGORY_ORDER: CashFlowCategory[] = [
  'estimacion', 'depreciacion', 'cartera', 'capital_trabajo_activo', 'capital_trabajo_pasivo', 'sin_clasificar',
  'activo_fijo', 'otros_activos', 'deuda', 'aportaciones', 'resultados', 'efectivo',
];

export interface CashFlowAccount {
  key: string;
  name: string;
  section: 'ACTIVO' | 'PASIVO' | 'CAPITAL' | 'OTRO';
  category: CashFlowCategory;
  activity: CashFlowActivity;
  /** flujo = sign × (saldo actual − saldo previo): activos −1, pasivos y capital +1 */
  sign: 1 | -1;
  /** saldo por corte; null = la cuenta no existe en ese corte y nada en el balance la cubre (sin dato) */
  balances: Array<number | null>;
  /** renglón sintético: diferencia entre un subtotal reportado y la suma de sus cuentas */
  residual?: boolean;
}

export type NetIncomeMode = 'resta_mismo_anio' | 'acumulado_completo' | 'mensual' | 'sin_dato';

export interface ReportedCashFlow {
  operating: number | null;
  investing: number | null;
  financing: number | null;
  net: number | null;
  /** el flujo reportado es acumulado del año: solo es comparable si el corte previo es el cierre del año anterior */
  comparable: boolean;
  note: string;
}

export interface CashFlowPeriod {
  fromIndex: number;
  toIndex: number;
  label: string;
  months: number;
  netIncome: number | null;
  netIncomeMode: NetIncomeMode;
  netIncomeNote: string;
  flows: Record<string, number | null>;
  operating: number | null;
  investing: number | null;
  financing: number | null;
  total: number | null;
  cashChange: number | null;
  unreconciled: number | null;
  /** Δ capital aportado: financiamiento solo si el analista lo confirma como efectivo; si no, partida no conciliada */
  capitalMoves: number | null;
  capitalAsFinancing: boolean;
  explained: { capitalMoves: number | null; resultsGap: number | null; balanceGap: number | null; missingData: number | null };
  tolerance: number;
  reconciled: boolean;
  /** false = cortes no secuenciales ni comparables: no se arma flujo (ni se prorratea) */
  available: boolean;
  reported: ReportedCashFlow | null;
}

export interface CashFlowAlert {
  periodLabel: string;
  kind: 'no_cuadra' | 'resultados' | 'capital' | 'reclasificacion' | 'utilidad' | 'balance' | 'datos';
  message: string;
  amount?: number | null;
}

export interface HistoricalCashFlow {
  mode: 'jerarquia' | 'resumido';
  cuts: Array<{ id: string; periodDate: string; label: string; netIncomeYtd: number | null; incomeBasis: string }>;
  accounts: CashFlowAccount[];
  periods: CashFlowPeriod[];
  alerts: CashFlowAlert[];
  hasReportedCashFlow: boolean;
  notes: string[];
}

// ── Utilidades ───────────────────────────────────────────────────────────────

const MONTHS_ES = ['ene', 'feb', 'mar', 'abr', 'may', 'jun', 'jul', 'ago', 'sep', 'oct', 'nov', 'dic'];

export const NO_FLOW_TEXT = 'Sin flujo disponible: cortes no secuenciales ni comparables';

// Regla del usuario (2026-10-26): solo se arma flujo entre cortes SECUENCIALES (meses adyacentes) o COMPARABLES (mismo mes
// de otro año). Entre cualquier otro par (sep → feb, dic-23 → nov-25) no hay flujo disponible.
export function isFlowComparable(fromDate: string, toDate: string): boolean {
  const gap = monthsBetween(fromDate, toDate);
  return gap === 1 || (gap > 0 && gap % 12 === 0);
}

export function cutLabel(periodDate: string): string {
  const y = periodDate.slice(2, 4);
  const m = Math.max(1, Math.min(12, parseInt(periodDate.slice(5, 7), 10) || 12));
  return `${MONTHS_ES[m - 1]}-${y}`;
}

function monthsBetween(a: string, b: string): number {
  const ya = parseInt(a.slice(0, 4), 10), ma = parseInt(a.slice(5, 7), 10);
  const yb = parseInt(b.slice(0, 4), 10), mb = parseInt(b.slice(5, 7), 10);
  return (yb - ya) * 12 + (mb - ma);
}

const sum = (values: Array<number | null | undefined>) => values.reduce<number>((a, v) => a + (typeof v === 'number' ? v : 0), 0);
const near = (a: number, b: number, tol = 1) => Math.abs(a - b) <= tol;

// Tolerancia de redondeo de la fuente: cifras en miles (múltiplos de 1,000) o cientos toleran más que cifras en pesos.
function roundingTolerance(values: number[]): number {
  const nz = values.filter(v => Math.abs(v) >= 1);
  if (nz.length < 5) return 5;
  const share = (m: number) => nz.filter(v => Math.abs(v) % m === 0).length / nz.length;
  return share(1000) >= 0.9 ? 3000 : share(100) >= 0.9 ? 500 : 5;
}

type Item = FinancialStatement_DB['rawLineItems'][number];
const balanceItems = (stmt: FinancialStatement_DB): Item[] =>
  withHierarchySections((Array.isArray(stmt.rawLineItems) ? stmt.rawLineItems : []) as Item[]).filter(i => i.statementType === 'balance_general' && typeof i.value === 'number');

function sectionOf(item: Item): CashFlowAccount['section'] {
  const s = classifyAccount(item.statementType || 'balance_general', item.name, item.sectionPath);
  return s === 'ACTIVO' || s === 'PASIVO' || s === 'CAPITAL' ? s : 'OTRO';
}

// ── Clasificación por jerarquía ──────────────────────────────────────────────

const FIXED_ASSET_RE = /inmueble|maquinaria|mobiliario|equipo|activofijo|propiedad|planta|edificio|terreno|vehiculo|transporte/;
const OTHER_ASSET_RE = /diferido|nocirculante|largoplazo|otrosactivo|intangible|garantia|cargosdiferidos|pagosanticipados/;
const DEPRECIATION_RE = /deprec|amortiz/;
// Fondeo con costo: mismas palabras que reconoce financialMetrics para deuda (préstamos, bancos, acreedores inversionistas…).
const FUNDING_RE = /prestamo|banc|fondeo|fondos|financiamiento|inversionista|certificado|bursatil|pagare|mutuo|deuda|obligacionessubordinadas|obligacionesemitidas|emision|pasivoconcosto|creditosrecibidos/;
const RESULTS_RE = /resultado|utilidad|perdida|remanente|reserva/;

interface CutTree {
  stmt: FinancialStatement_DB;
  items: Item[];
  byName: Map<string, Item>;
  kids: Map<string, Item[]>;
  /** cuentas hoja (o residuales) que suman el balance completo del corte, con su valor */
  counted: Map<string, { value: number; node: Item; residualOf?: Item }>;
  tolerance: number;
}

function buildCutTree(stmt: FinancialStatement_DB): CutTree {
  const items = balanceItems(stmt);
  const byName = new Map<string, Item>();
  items.forEach(i => { if (!byName.has(i.name)) byName.set(i.name, i); });
  const kids = new Map<string, Item[]>();
  items.forEach(i => {
    if (!i.parent || i.parent === i.name || !byName.has(i.parent)) return;
    if (!kids.has(i.parent)) kids.set(i.parent, []);
    kids.get(i.parent)!.push(i);
  });
  const tolerance = roundingTolerance(items.map(i => i.value));
  const counted: CutTree['counted'] = new Map();
  const seen = new Set<string>();
  const visit = (node: Item) => {
    if (seen.has(node.name)) return;
    seen.add(node.name);
    const children = kids.get(node.name) || [];
    if (!children.length) { counted.set(node.name, { value: node.value, node }); return; }
    children.forEach(visit);
    // Siempre se baja a las cuentas: si el subtotal reportado no es la suma de sus cuentas, la diferencia queda como
    // renglón propio (no se descarta ni se reparte).
    const residual = node.value - sum(children.map(c => c.value));
    if (Math.abs(residual) > tolerance) counted.set(`resto:${node.name}`, { value: residual, node, residualOf: node });
  };
  items.filter(i => !i.parent || !byName.has(i.parent) || i.parent === i.name).forEach(visit);
  return { stmt, items, byName, kids, counted, tolerance };
}

function ancestors(tree: CutTree, item: Item): Item[] {
  const out: Item[] = [];
  const seen = new Set<string>([item.name]);
  let cur = item.parent ? tree.byName.get(item.parent) : undefined;
  while (cur && !seen.has(cur.name)) { out.push(cur); seen.add(cur.name); cur = cur.parent ? tree.byName.get(cur.parent) : undefined; }
  return out;
}

// El renglón del balance que getMetric tomó para un concepto: mismo valor (±1) y nombre del concepto, dentro de ACTIVO.
function metricNode(tree: CutTree, key: string, nameRe: RegExp, absolute = false): Item | null {
  const v = getMetric(tree.stmt, key);
  if (v === null || v === 0) return null;
  const hits = tree.items.filter(i => sectionOf(i) === 'ACTIVO' && nameRe.test(nkey(i.name)) && (absolute ? near(Math.abs(i.value), Math.abs(v)) : near(i.value, v)));
  return hits[0] || null;
}

function underNode(tree: CutTree, item: Item, node: Item | null): boolean {
  if (!node) return false;
  return item.name === node.name || ancestors(tree, item).some(a => a.name === node.name);
}

function categorize(tree: CutTree, item: Item, anchors: { cash: Item[]; portfolio: Item | null; reserve: Item | null }): CashFlowCategory {
  const section = sectionOf(item);
  const n = nkey(item.name);
  const chain = ancestors(tree, item).map(a => nkey(a.name));
  if (section === 'ACTIVO') {
    if (anchors.cash.some(c => underNode(tree, item, c))) return 'efectivo';
    if (underNode(tree, item, anchors.reserve)) return 'estimacion';
    if (underNode(tree, item, anchors.portfolio)) return 'cartera';
    if (/estimacionpreventiva|estimacionparacuentasincobrables|reservapreventiva/.test(n) && item.value <= 0) return 'estimacion';
    if (DEPRECIATION_RE.test(n) && item.value <= 0) return 'depreciacion';
    if ([n, ...chain].some(x => FIXED_ASSET_RE.test(x))) return 'activo_fijo';
    if (chain.some(x => OTHER_ASSET_RE.test(x)) || OTHER_ASSET_RE.test(n)) return 'otros_activos';
    return 'capital_trabajo_activo';
  }
  if (section === 'PASIVO') {
    if (/interes/.test(n)) return 'capital_trabajo_pasivo';
    // El propio renglón o un grupo intermedio (no el "Total pasivo") dice que es fondeo: "Préstamos bancarios > Hexágono".
    if ([n, ...chain.filter(x => !/^total(de)?pasivo/.test(x))].some(x => FUNDING_RE.test(x))) return 'deuda';
    return 'capital_trabajo_pasivo';
  }
  if (section === 'CAPITAL') return RESULTS_RE.test(n) ? 'resultados' : 'aportaciones';
  return 'sin_clasificar';
}

function cutAnchors(tree: CutTree) {
  const cashRe = /efectivo|caja|banco|disponib|equivalente|inversion/;
  const cash = [metricNode(tree, 'cash', cashRe), metricNode(tree, 'availableInvestments', cashRe)].filter((x): x is Item => !!x);
  return {
    cash: cash.filter((c, i) => cash.findIndex(o => o.name === c.name) === i),
    portfolio: metricNode(tree, 'loanPortfolio', /cartera|credito|prestamo|arrendamiento|factoraje/),
    reserve: metricNode(tree, 'loanLossReserves', /estimacion|reserva/, true),
  };
}

// ── Utilidad neta del periodo ────────────────────────────────────────────────

function periodNetIncome(prev: FinancialStatement_DB, cur: FinancialStatement_DB, siblings: FinancialStatement_DB[]): { value: number | null; mode: NetIncomeMode; note: string } {
  const curNi = getMetric(cur, 'netIncome');
  const prevNi = getMetric(prev, 'netIncome');
  const span = incomeSpan(cur, siblings);
  const yC = cur.periodDate.slice(0, 4), yP = prev.periodDate.slice(0, 4);
  const mP = parseInt(prev.periodDate.slice(5, 7), 10);
  const gap = monthsBetween(prev.periodDate, cur.periodDate);
  if (curNi === null) return { value: null, mode: 'sin_dato', note: `Sin utilidad neta en el ER de ${cutLabel(cur.periodDate)}.` };
  if (span.months === 1 && /mensual/.test(span.basis)) {
    return gap === 1
      ? { value: curNi, mode: 'mensual', note: `ER mensual: utilidad del mes de ${cutLabel(cur.periodDate)}.` }
      : { value: null, mode: 'sin_dato', note: `ER mensual y ${gap} meses entre cortes: faltan los meses intermedios.` };
  }
  if (yC === yP) {
    if (prevNi === null) return { value: null, mode: 'sin_dato', note: `Sin utilidad neta en el ER de ${cutLabel(prev.periodDate)} para restar el acumulado.` };
    return { value: curNi - prevNi, mode: 'resta_mismo_anio', note: `Acumulado ${cutLabel(cur.periodDate)} − acumulado ${cutLabel(prev.periodDate)}.` };
  }
  if (parseInt(yP, 10) === parseInt(yC, 10) - 1 && mP === 12) {
    return { value: curNi, mode: 'acumulado_completo', note: `El previo es el cierre ${yP}: utilidad acumulada ene→${cutLabel(cur.periodDate)}.` };
  }
  return { value: null, mode: 'sin_dato', note: `Entre ${cutLabel(prev.periodDate)} y ${cutLabel(cur.periodDate)} falta el cierre del año: no se puede aislar la utilidad del periodo.` };
}

// ── Flujo reportado por el cliente ───────────────────────────────────────────

function reportedCashFlow(prev: FinancialStatement_DB, cur: FinancialStatement_DB): ReportedCashFlow | null {
  const items = (Array.isArray(cur.rawLineItems) ? cur.rawLineItems : []).filter(i => i.statementType === 'flujo_efectivo' && typeof i.value === 'number');
  if (!items.length) return null;
  const pick = (re: RegExp, exclude?: RegExp) => {
    const hits = items.filter(i => re.test(nkey(i.name)) && !(exclude && exclude.test(nkey(i.name))));
    const ranked = hits.sort((a, b) => Number(/flujoneto|total|neto/.test(nkey(b.name)) || b.role === 'total' || b.role === 'subtotal') - Number(/flujoneto|total|neto/.test(nkey(a.name)) || a.role === 'total' || a.role === 'subtotal'));
    return ranked[0]?.value ?? null;
  };
  const sameSpan = parseInt(prev.periodDate.slice(5, 7), 10) === 12 && parseInt(prev.periodDate.slice(0, 4), 10) === parseInt(cur.periodDate.slice(0, 4), 10) - 1;
  return {
    operating: pick(/actividadesdeoperacion|deoperacion/),
    investing: pick(/actividadesdeinversion|deinversion/),
    financing: pick(/actividadesdefinanciamiento|definanciamiento/),
    net: pick(/(incremento|disminucion|aumento|variacion|flujo)neto.*efectivo|(incremento|disminucion|aumento).*efectivo/, /inicio|final|principio/),
    comparable: sameSpan,
    note: sameSpan ? 'Comparable: el flujo reportado es acumulado del año y el corte previo es el cierre anterior.'
      : 'El flujo reportado es acumulado del año; el construido es solo del periodo entre cortes, no son comparables directamente.',
  };
}

// ── Histórico ────────────────────────────────────────────────────────────────

export interface HistoricalOptions {
  /** Los movimientos de capital aportado cuentan como financiamiento (efectivo). Por omisión NO: los saltos de capital de
   *  los estados (aportaciones que suben y bajan sin soporte) se exponen como partidas no conciliadas hasta que el
   *  analista confirme que entró o salió efectivo. */
  capitalAsFinancing?: boolean;
}

export function buildHistoricalCashFlow(statements: FinancialStatement_DB[], options: HistoricalOptions = {}): HistoricalCashFlow {
  const capitalAsFinancing = !!options.capitalAsFinancing;
  const sorted = [...statements].filter(s => s.periodDate).sort((a, b) => a.periodDate.localeCompare(b.periodDate))
    .filter((s, i, arr) => i === 0 || arr[i - 1].periodDate !== s.periodDate);
  const notes: string[] = [];
  const cuts = sorted.map(s => {
    const span = incomeSpan(s, sorted);
    return { id: s.id, periodDate: s.periodDate, label: cutLabel(s.periodDate), netIncomeYtd: getMetric(s, 'netIncome'), incomeBasis: span.basis };
  });
  const hierarchy = sorted.length > 0 && sorted.every(s => balanceItems(s).some(i => i.parent));
  const accounts = hierarchy ? hierarchyAccounts(sorted) : summaryAccounts(sorted, notes);
  notes.push(capitalAsFinancing
    ? 'Los movimientos de capital aportado se cuentan como financiamiento (confirmados por el analista).'
    : 'Los movimientos de capital aportado (capital social, aportaciones, prima) no se suponen efectivo: se muestran en partidas no conciliadas hasta que el analista los confirme como financiamiento.');
  if (!hierarchy && sorted.length) notes.push('Al menos un corte no trae la jerarquía (role/parent) del balance: se usa el modo resumido con los indicadores de financialMetrics (efectivo, cartera, estimación, deuda, pasivo y capital totales).');
  const cashAccounts = accounts.filter(a => a.category === 'efectivo');
  if (!cashAccounts.length) notes.push('No se identificó la cuenta de efectivo en el balance: el cambio real en efectivo queda sin dato.');
  else notes.push(`Efectivo y equivalentes = ${cashAccounts.map(a => a.name).join(' + ')}.`);
  const tolerances = sorted.map(s => roundingTolerance(balanceItems(s).map(i => i.value)));

  const alerts: CashFlowAlert[] = [];
  const periods: CashFlowPeriod[] = [];
  for (let t = 1; t < sorted.length; t++) {
    const prev = sorted[t - 1], cur = sorted[t];
    const label = `${cutLabel(prev.periodDate)} → ${cutLabel(cur.periodDate)}`;
    if (!isFlowComparable(prev.periodDate, cur.periodDate)) {
      const gap = monthsBetween(prev.periodDate, cur.periodDate);
      periods.push({
        fromIndex: t - 1, toIndex: t, label, months: gap,
        netIncome: null, netIncomeMode: 'sin_dato', netIncomeNote: `${NO_FLOW_TEXT} (${gap} meses entre cortes).`,
        flows: {}, operating: null, investing: null, financing: null, total: null, cashChange: null, unreconciled: null,
        capitalMoves: null, capitalAsFinancing,
        explained: { capitalMoves: null, resultsGap: null, balanceGap: null, missingData: null },
        tolerance: Math.max(tolerances[t - 1], tolerances[t]) * 2, reconciled: false, available: false, reported: null,
      });
      alerts.push({ periodLabel: label, kind: 'datos', message: `${NO_FLOW_TEXT}: ${gap} meses entre cortes; no se arma ni se prorratea el flujo.` });
      // Lo que se ve en los estados sí se expone aunque no haya flujo: saltos de capital aportado y reclasificaciones del ER.
      const moved = accounts.filter(a => a.category === 'aportaciones')
        .map(a => ({ a, d: a.balances[t] === null || a.balances[t - 1] === null ? null : (a.balances[t] as number) - (a.balances[t - 1] as number) }))
        .filter((x): x is { a: CashFlowAccount; d: number } => x.d !== null && Math.abs(x.d) > Math.max(tolerances[t] * 2, Math.abs(getMetric(cur, 'totalAssets') || 0) * 0.01, Math.abs(getMetric(cur, 'equity') || 0) * 0.05));
      if (moved.length) alerts.push({ periodLabel: label, kind: 'capital', amount: sum(moved.map(x => x.d)), message: `Movimiento de capital aportado entre cortes (${moved.map(x => `${x.a.name} ${fmtM(x.d)}`).join('; ')}); sin flujo disponible para este periodo: confirmar con el acta o el estado de cambios en el capital.` });
      if (prev.periodDate.slice(0, 4) === cur.periodDate.slice(0, 4)) erReclassAlerts(prev, cur, label, Math.max(tolerances[t - 1], tolerances[t]) * 2).forEach(x => alerts.push(x));
      continue;
    }
    const ni = periodNetIncome(prev, cur, sorted);
    const delta = (a: CashFlowAccount) => (a.balances[t] === null || a.balances[t - 1] === null ? null : (a.balances[t] as number) - (a.balances[t - 1] as number));
    const flows: Record<string, number | null> = {};
    accounts.forEach(a => { if (a.activity !== 'efectivo' && a.activity !== 'resultados') { const d = delta(a); flows[a.key] = d === null ? null : a.sign * d; } });
    const by = (act: CashFlowActivity) => sum(accounts.filter(a => a.activity === act).map(a => flows[a.key]));
    const operating = ni.value === null ? null : ni.value + by('operacion');
    const investing = by('inversion');
    const capitalMoves = sum(accounts.filter(a => a.category === 'aportaciones').map(a => flows[a.key]));
    const financing = by('financiamiento') - (capitalAsFinancing ? 0 : capitalMoves);
    const total = operating === null ? null : operating + investing + financing;
    const cashDeltas = cashAccounts.map(delta);
    const cashChange = cashAccounts.length && cashDeltas.every(d => d !== null) ? sum(cashDeltas) : null;
    const unreconciled = total === null || cashChange === null ? null : cashChange - total;
    const results = accounts.filter(a => a.activity === 'resultados').map(delta);
    const resultsGap = ni.value === null || results.some(d => d === null) ? null : sum(results) - ni.value;
    const bal = (i: number, section: CashFlowAccount['section']) => sum(accounts.filter(a => a.section === section).map(a => a.balances[i]));
    const imbalance = (i: number) => bal(i, 'ACTIVO') - bal(i, 'PASIVO') - bal(i, 'CAPITAL');
    const balanceGap = imbalance(t) - imbalance(t - 1);
    const capitalGap = capitalAsFinancing ? 0 : capitalMoves;
    const missingData = unreconciled === null || resultsGap === null ? null : unreconciled - capitalGap - resultsGap - balanceGap;
    const tolerance = Math.max(tolerances[t - 1], tolerances[t]) * 2;
    const reconciled = unreconciled !== null && Math.abs(unreconciled) <= tolerance;
    periods.push({
      fromIndex: t - 1, toIndex: t, label, months: monthsBetween(prev.periodDate, cur.periodDate),
      netIncome: ni.value, netIncomeMode: ni.mode, netIncomeNote: ni.note,
      flows, operating, investing, financing, total, cashChange, unreconciled,
      capitalMoves, capitalAsFinancing,
      explained: { capitalMoves: capitalGap, resultsGap, balanceGap, missingData }, tolerance, reconciled, available: true,
      reported: reportedCashFlow(prev, cur),
    });

    // ── Alertas: lo que no cuadra se expone, no se esconde ──
    if (ni.value === null) alerts.push({ periodLabel: label, kind: 'utilidad', message: ni.note });
    if (unreconciled !== null && !reconciled) {
      const parts: string[] = [];
      if (Math.abs(capitalGap) > tolerance) parts.push(`movimientos de capital aportado sin soporte de efectivo ${fmtM(capitalGap)}`);
      if (resultsGap !== null && Math.abs(resultsGap) > tolerance) parts.push(`resultados acumulados del balance vs utilidad del ER ${fmtM(resultsGap)}`);
      if (Math.abs(balanceGap) > tolerance) parts.push(`cambio en el descuadre del balance ${fmtM(balanceGap)}`);
      if (missingData !== null && Math.abs(missingData) > tolerance) parts.push(`cuentas sin dato ${fmtM(missingData)}`);
      alerts.push({ periodLabel: label, kind: 'no_cuadra', amount: unreconciled, message: `El flujo construido no cuadra con el cambio en efectivo: partidas no conciliadas ${fmtM(unreconciled)}${parts.length ? ` (${parts.join('; ')})` : ''}.` });
    }
    if (resultsGap !== null && Math.abs(resultsGap) > tolerance) {
      alerts.push({ periodLabel: label, kind: 'resultados', amount: resultsGap, message: `Los resultados acumulados del balance cambian ${fmtM(sum(results))} pero la utilidad del periodo en el ER es ${fmtM(ni.value)}: ${fmtM(resultsGap)} se movieron directo en el capital (ajuste, reclasificación o error de la fuente).` });
    }
    const contributed = accounts.filter(a => a.category === 'aportaciones');
    const contributedDelta = contributed.map(delta);
    const capDelta = sum(contributedDelta);
    const totalAssets = getMetric(cur, 'totalAssets');
    const equity = getMetric(cur, 'equity');
    const capThreshold = Math.max(tolerance, Math.abs(totalAssets || 0) * 0.01, Math.abs(equity || 0) * 0.05);
    if (Math.abs(capDelta) > capThreshold || contributedDelta.some(d => d !== null && Math.abs(d) > capThreshold)) {
      const moved = contributed.map((a, i) => ({ a, d: contributedDelta[i] })).filter(x => x.d !== null && Math.abs(x.d as number) > tolerance);
      alerts.push({ periodLabel: label, kind: 'capital', amount: capDelta, message: `Movimiento de capital aportado ${fmtM(capDelta)} (${moved.map(x => `${x.a.name} ${fmtM(x.d)}`).join('; ')}): ${capitalAsFinancing ? 'se registra como financiamiento por confirmación del analista' : 'va en partidas no conciliadas'}; confirmar con el acta o el estado de cambios en el capital si entró o salió efectivo.` });
    }
    if (ni.mode === 'resta_mismo_anio') erReclassAlerts(prev, cur, label, tolerance).forEach(a => alerts.push(a));
  }
  return { mode: hierarchy ? 'jerarquia' : 'resumido', cuts, accounts, periods, alerts, hasReportedCashFlow: periods.some(p => p.reported), notes };
}

function fmtM(v: number | null | undefined): string {
  if (v === null || v === undefined) return 'sin dato';
  return `${v < 0 ? '−' : ''}$${(Math.abs(v) / 1e6).toLocaleString('es-MX', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} M`;
}

// Un renglón de detalle del ER cuyo acumulado retrocede dentro del mismo año = reclasificación en la fuente.
function erReclassAlerts(prev: FinancialStatement_DB, cur: FinancialStatement_DB, label: string, tolerance: number): CashFlowAlert[] {
  const er = (s: FinancialStatement_DB) => (Array.isArray(s.rawLineItems) ? s.rawLineItems : []).filter(i => i.statementType === 'estado_resultados' && typeof i.value === 'number');
  const prevBy = new Map(er(prev).map(i => [i.name, i.value]));
  const moved = er(cur).filter(i => i.role !== 'total' && i.role !== 'subtotal').map(i => ({ name: i.name, cur: i.value, prev: prevBy.get(i.name) }))
    .filter((x): x is { name: string; cur: number; prev: number } => typeof x.prev === 'number')
    .filter(x => Math.abs(x.cur) < Math.abs(x.prev) - Math.max(tolerance, Math.abs(x.prev) * 0.05) && Math.sign(x.cur || x.prev) === Math.sign(x.prev));
  if (!moved.length) return [];
  return [{
    periodLabel: label, kind: 'reclasificacion',
    message: `Reclasificación en el ER acumulado: ${moved.map(x => `${x.name} baja de ${fmtM(x.prev)} a ${fmtM(x.cur)}`).join('; ')}. El acumulado de un renglón no debería retroceder dentro del año; la utilidad del periodo se toma del total y los supuestos proyectados heredan esta mezcla.`,
  }];
}

function hierarchyAccounts(sorted: FinancialStatement_DB[]): CashFlowAccount[] {
  const trees = sorted.map(buildCutTree);
  const rows = new Map<string, { name: string; section: CashFlowAccount['section']; category: CashFlowCategory; order: number; residual: boolean; values: Array<number | null> }>();
  // Recorre del corte más reciente al más viejo: la clasificación y el orden salen del último corte en que aparece la cuenta.
  trees.map((tree, i) => ({ tree, i })).reverse().forEach(({ tree, i }) => {
    const anchors = cutAnchors(tree);
    let order = 0;
    tree.counted.forEach((entry, key) => {
      order += 1;
      const node = entry.residualOf || entry.node;
      if (!rows.has(key)) {
        rows.set(key, {
          name: entry.residualOf ? `Diferencia no desglosada en ${entry.residualOf.name}` : entry.node.name,
          section: sectionOf(node), category: categorize(tree, node, anchors), order: (trees.length - 1 - i) * 1000 + order, residual: !!entry.residualOf,
          values: sorted.map(() => null),
        });
      }
      rows.get(key)!.values[i] = entry.value;
    });
  });
  // Una cuenta que no aparece en un corte vale 0 si alguno de sus grupos sí está en ese corte (el grupo cuadra sin ella);
  // si ni la cuenta ni ninguno de sus grupos existen, es "sin dato".
  rows.forEach((row, key) => {
    trees.forEach((tree, i) => {
      if (row.values[i] !== null) return;
      if (key.startsWith('resto:')) { if (tree.byName.has(key.slice(6))) row.values[i] = 0; return; }
      if (tree.byName.has(key)) { row.values[i] = 0; return; }   // existe pero se desglosa en otras cuentas
      const groups = new Set<string>();
      trees.forEach(t => { const it = t.byName.get(key); if (it) ancestors(t, it).forEach(a => groups.add(a.name)); });
      if ([...groups].some(g => tree.byName.has(g))) row.values[i] = 0;
    });
  });
  return [...rows.entries()]
    .filter(([, r]) => r.values.some(v => v !== 0))
    .sort((a, b) => CATEGORY_ORDER.indexOf(a[1].category) - CATEGORY_ORDER.indexOf(b[1].category) || a[1].order - b[1].order)
    .map(([key, r]) => ({
      key, name: r.name, section: r.section, category: r.category, activity: ACTIVITY_OF[r.category],
      sign: (r.section === 'ACTIVO' ? -1 : 1) as 1 | -1, balances: r.values, residual: r.residual || undefined,
    }));
}

// Modo resumido (sin jerarquía): solo indicadores de financialMetrics. El capital completo va a "resultados", así que todo
// lo que el capital se mueva aparte de la utilidad sale en partidas no conciliadas.
function summaryAccounts(sorted: FinancialStatement_DB[], notes: string[]): CashFlowAccount[] {
  const m = (key: string) => sorted.map(s => getMetric(s, key));
  const cash = m('cash'), inv = m('availableInvestments'), portfolio = m('loanPortfolio'), reserves = m('loanLossReserves');
  const assets = m('totalAssets'), debt = m('totalDebt'), liabilities = m('totalLiabilities'), equity = m('equity');
  const cashTotal = cash.map((c, i) => (c === null ? null : c + (inv[i] ?? 0)));
  const otherAssets = assets.map((a, i) => (a === null || cashTotal[i] === null ? null : a - (cashTotal[i] as number) - (portfolio[i] ?? 0) + (reserves[i] ?? 0)));
  const otherLiabilities = liabilities.map((l, i) => (l === null ? null : l - (debt[i] ?? 0)));
  notes.push('Modo resumido: "Otros activos" y "Otros pasivos" son residuales de los totales; el capital contable completo se compara contra la utilidad del ER.');
  const acc = (key: string, name: string, section: CashFlowAccount['section'], category: CashFlowCategory, balances: Array<number | null>): CashFlowAccount =>
    ({ key, name, section, category, activity: ACTIVITY_OF[category], sign: section === 'ACTIVO' ? -1 : 1, balances });
  return [
    acc('m:reserves', 'Estimación preventiva', 'ACTIVO', 'estimacion', reserves.map(v => (v === null ? null : -Math.abs(v)))),
    acc('m:portfolio', 'Cartera de crédito', 'ACTIVO', 'cartera', portfolio),
    acc('m:otherAssets', 'Otros activos (neto, sin desglose)', 'ACTIVO', 'capital_trabajo_activo', otherAssets),
    acc('m:otherLiabilities', 'Otros pasivos (sin desglose)', 'PASIVO', 'capital_trabajo_pasivo', otherLiabilities),
    acc('m:debt', 'Deuda con costo', 'PASIVO', 'deuda', debt.map((d, i) => (d === null && liabilities[i] !== null ? 0 : d))),
    acc('m:equity', 'Capital contable', 'CAPITAL', 'resultados', equity),
    acc('m:cash', 'Efectivo y equivalentes', 'ACTIVO', 'efectivo', cashTotal),
  ];
}

// ── Cobranza esperada del loan tape ──────────────────────────────────────────

export interface TapeCollections { balance: number; performing: number; principal: number[]; interest: number[]; monthlyPrincipalRate: number | null }

// Mismos supuestos que assetLiabilityAnalysis: cobra solo la cartera vigente (0-30 DPD), capital lineal hasta end_date,
// interés = saldo × tasa / 12. Índice 1 = primer mes después del corte.
export function tapeCollections(rows: StandardLoan[], asOf: Date, horizon = 24): TapeCollections | null {
  const bal = (r: StandardLoan) => Math.max(0, r.outstanding_balance ?? 0);
  const performing = rows.filter(r => classifyDpd(r.days_overdue) === 'vigente' && bal(r) > 0);
  const balance = rows.reduce((s, r) => s + bal(r), 0);
  if (!performing.length || balance <= 0) return null;
  const principal = Array(horizon + 1).fill(0), interest = Array(horizon + 1).fill(0);
  let scheduled = 0;
  performing.forEach(r => {
    const b = bal(r);
    const end = r.end_date ? new Date(r.end_date) : null;
    const remaining = end && Number.isFinite(end.getTime()) ? (end.getTime() - asOf.getTime()) / (86400000 * 30.44) : null;
    const n = remaining === null ? null : Math.max(1, Math.ceil(remaining));
    if (n !== null) scheduled += b;
    let open = b;
    for (let m = 1; m <= horizon && open > 0; m++) {
      interest[m] += open * (r.interest_rate ?? 0) / 12;
      if (n === null) continue;
      const p = m >= n ? open : b / n;
      principal[m] += p; open -= p;
    }
  });
  const first12 = principal.slice(1, 13).reduce((a, v) => a + v, 0);
  const performingBalance = performing.reduce((s, r) => s + bal(r), 0);
  return { balance, performing: performingBalance, principal, interest, monthlyPrincipalRate: scheduled > 0 ? first12 / 12 / scheduled : null };
}

// ── Proyectado ───────────────────────────────────────────────────────────────

export interface ProjectionAssumptions {
  horizonMonths: number;
  /** crecimiento anual de la cartera neta de cobranza */
  portfolioGrowthAnnual: number;
  /** ingreso por intereses anual / cartera promedio */
  yieldAnnual: number;
  /** gasto por intereses anual / deuda promedio */
  fundingCostAnnual: number;
  /** gastos de operación por mes al inicio */
  opexMonthly: number;
  /** crecimiento anual de los gastos de operación */
  opexGrowthAnnual: number;
  /** otros ingresos (comisiones, etc.) por mes al inicio; crecen con la cartera */
  otherIncomeMonthly: number;
  /** pérdida crediticia anual / cartera (castigos que se reponen con originación) */
  creditLossAnnual: number;
  /** tasa efectiva de impuestos sobre la utilidad antes de impuestos positiva */
  taxRate: number;
  /** cobranza mensual de capital / cartera (solo para mostrar cobranza y originación brutas) */
  collectionRateMonthly: number | null;
  /** % de los vencimientos de pasivos que se renuevan */
  rolloverPct: number;
  /** efectivo mínimo a mantener; abajo de eso se requiere fondeo nuevo */
  minCash: number;
  /** vencimientos de capital de pasivos por mes (índice 0 = mes 1); null = sin calendario */
  maturities: number[] | null;
}

export interface AssumptionSource { key: keyof ProjectionAssumptions; label: string; basis: string; missing: boolean }

export interface ProjectionStart { asOf: string; cash: number | null; portfolio: number | null; debt: number | null; equity: number | null }

export interface ProjectionMonth {
  month: number;
  label: string;
  openingPortfolio: number;
  closingPortfolio: number;
  interestIncome: number;
  otherIncome: number;
  opex: number;
  interestExpense: number;
  creditLoss: number;
  taxes: number;
  operatingCashFlow: number;
  portfolioCashFlow: number;
  collections: number | null;
  originations: number | null;
  maturities: number;
  renewals: number;
  newFunding: number;
  netCashFlow: number;
  openingCash: number;
  closingCash: number;
  closingDebt: number;
  cfads: number;
  debtService: number;
}

export interface ProjectionYear { label: string; cfads: number; debtService: number; dscr: number | null; dscrBasis: string; newFunding: number; closingCash: number }

export interface CashFlowProjection {
  start: ProjectionStart;
  assumptions: ProjectionAssumptions;
  months: ProjectionMonth[];
  years: ProjectionYear[];
  endingCash: number;
  /** efectivo final si no entra fondeo nuevo (negativo = faltante) */
  endingCashWithoutFunding: number;
  fundingNeed: number;
  peakFundingMonth: string | null;
  notes: string[];
}

export interface ProjectionInputs {
  statements: FinancialStatement_DB[];
  liabilities?: InstitutionalLiability_DB[];
  tape?: TapeCollections | null;
}

function lastAtLeastMonthsBefore(sorted: FinancialStatement_DB[], latest: FinancialStatement_DB, minMonths: number) {
  const older = sorted.filter(s => monthsBetween(s.periodDate, latest.periodDate) >= minMonths);
  return older.length ? older[older.length - 1] : null;
}

function priorYearEnd(sorted: FinancialStatement_DB[], latest: FinancialStatement_DB) {
  const y = parseInt(latest.periodDate.slice(0, 4), 10) - 1;
  return sorted.find(s => s.periodDate.startsWith(`${y}-12`)) || null;
}

export function defaultAssumptions(inputs: ProjectionInputs, horizonMonths = 24): { assumptions: ProjectionAssumptions; sources: AssumptionSource[]; start: ProjectionStart } {
  const sorted = [...inputs.statements].filter(s => s.periodDate).sort((a, b) => a.periodDate.localeCompare(b.periodDate));
  const latest = sorted[sorted.length - 1];
  const sources: AssumptionSource[] = [];
  const src = (key: keyof ProjectionAssumptions, label: string, basis: string, missing = false) => sources.push({ key, label, basis, missing });
  if (!latest) {
    const empty: ProjectionAssumptions = { horizonMonths, portfolioGrowthAnnual: 0, yieldAnnual: 0, fundingCostAnnual: 0, opexMonthly: 0, opexGrowthAnnual: 0, otherIncomeMonthly: 0, creditLossAnnual: 0, taxRate: 0, collectionRateMonthly: null, rolloverPct: 0, minCash: 0, maturities: null };
    return { assumptions: empty, sources, start: { asOf: '', cash: null, portfolio: null, debt: null, equity: null } };
  }
  const span = incomeSpan(latest, sorted);
  const annual = (v: number | null) => (v === null ? null : v * 12 / span.months);
  const yearEnd = priorYearEnd(sorted, latest);
  const pf = (s: FinancialStatement_DB | null) => (s ? getMetric(s, 'loanPortfolio') : null);
  const avg = (a: number | null, b: number | null) => (a === null ? b : b === null ? a : (a + b) / 2);
  const cashOf = (s: FinancialStatement_DB) => { const c = getMetric(s, 'cash'); return c === null ? null : c + (getMetric(s, 'availableInvestments') ?? 0); };
  const start: ProjectionStart = { asOf: latest.periodDate, cash: cashOf(latest), portfolio: pf(latest), debt: getMetric(latest, 'totalDebt'), equity: getMetric(latest, 'equity') };
  const spanNote = `${cutLabel(latest.periodDate)}, ER ${span.basis}, anualizado ×${(12 / span.months).toFixed(2)}`;

  // Crecimiento: CAGR de la cartera contra el corte de hace ~12 meses (mínimo 6).
  const base = lastAtLeastMonthsBefore(sorted, latest, 12) || lastAtLeastMonthsBefore(sorted, latest, 6);
  let growth: number | null = null;
  if (base && pf(base) && pf(latest) && (pf(base) as number) > 0) {
    const months = monthsBetween(base.periodDate, latest.periodDate);
    growth = Math.pow((pf(latest) as number) / (pf(base) as number), 12 / months) - 1;
    src('portfolioGrowthAnnual', 'Crecimiento anual de cartera', `CAGR de la cartera ${cutLabel(base.periodDate)} → ${cutLabel(latest.periodDate)} (${months} meses)`);
  } else src('portfolioGrowthAnnual', 'Crecimiento anual de cartera', 'Sin dato: no hay un corte con cartera de hace 6+ meses (se usa 0%)', true);

  const interestIncome = getMetric(latest, 'interestIncome') ?? getMetric(latest, 'coreBusinessIncome');
  const avgPortfolio = avg(pf(latest), pf(yearEnd));
  const yieldAnnual = interestIncome !== null && avgPortfolio ? (annual(interestIncome) as number) / avgPortfolio : null;
  src('yieldAnnual', 'Yield de cartera', yieldAnnual === null ? 'Sin dato: falta ingreso por intereses o cartera (se usa 0%)' : `Ingreso por intereses ${spanNote} / cartera promedio`, yieldAnnual === null);

  const interestExpense = getMetric(latest, 'interestExpense');
  const avgDebt = avg(getMetric(latest, 'totalDebt'), yearEnd ? getMetric(yearEnd, 'totalDebt') : null);
  const fundingCost = interestExpense !== null && avgDebt ? (annual(interestExpense) as number) / avgDebt : null;
  src('fundingCostAnnual', 'Costo de fondeo', fundingCost === null ? 'Sin dato: falta gasto por intereses o deuda (se usa 0%)' : `Gasto por intereses ${spanNote} / deuda promedio`, fundingCost === null);

  const opex = getMetric(latest, 'adminSellingOperatingExpenses');
  const opexMonthly = opex === null ? null : Math.abs(opex) / span.months;
  src('opexMonthly', 'Gastos de operación por mes', opexMonthly === null ? 'Sin dato (se usa 0)' : `Gastos de operación acumulados ${cutLabel(latest.periodDate)} / ${span.months} meses`, opexMonthly === null);
  let opexGrowth: number | null = null;
  const prevOpex = yearEnd ? getMetric(yearEnd, 'adminSellingOperatingExpenses') : null;
  if (opexMonthly !== null && prevOpex && yearEnd) {
    const prevSpan = incomeSpan(yearEnd, sorted);
    const prevMonthly = Math.abs(prevOpex) / prevSpan.months;
    if (prevMonthly > 0) opexGrowth = opexMonthly / prevMonthly - 1;
  }
  src('opexGrowthAnnual', 'Crecimiento anual de gastos', opexGrowth === null ? 'Sin dato: no hay cierre del año anterior (se usa 0%)' : `Gasto mensual ${cutLabel(latest.periodDate)} vs gasto mensual promedio ${yearEnd ? cutLabel(yearEnd.periodDate) : ''}`, opexGrowth === null);

  const revenue = getMetric(latest, 'revenue');
  const fees = getMetric(latest, 'feeIncome');
  const otherIncome = fees !== null ? Math.abs(fees) / span.months
    : revenue !== null && interestIncome !== null && revenue > interestIncome ? (revenue - interestIncome) / span.months : null;
  src('otherIncomeMonthly', 'Otros ingresos por mes', otherIncome === null ? 'Sin dato: no hay comisiones ni se separan ingresos totales e intereses (se usa 0)'
    : `${fees !== null ? 'Ingresos por comisiones' : '(Ingresos totales − intereses)'} ${cutLabel(latest.periodDate)} / ${span.months} meses`, otherIncome === null);

  // Pérdida crediticia: crecimiento anualizado de la estimación preventiva sobre la cartera promedio (proxy de castigos).
  let creditLoss: number | null = null;
  const reserveBase = base;
  const rNow = getMetric(latest, 'loanLossReserves'), rBase = reserveBase ? getMetric(reserveBase, 'loanLossReserves') : null;
  if (rNow !== null && rBase !== null && reserveBase && avgPortfolio) {
    const months = monthsBetween(reserveBase.periodDate, latest.periodDate);
    creditLoss = Math.max(0, (rNow - rBase) * 12 / months / avgPortfolio);
  }
  src('creditLossAnnual', 'Pérdida crediticia anual', creditLoss === null ? 'Sin dato: falta estimación preventiva en dos cortes (se usa 0%)' : `Aumento anualizado de la estimación preventiva ${reserveBase ? cutLabel(reserveBase.periodDate) : ''} → ${cutLabel(latest.periodDate)} / cartera promedio`, creditLoss === null);

  const pretax = preTaxIncome(latest);
  const ni = getMetric(latest, 'netIncome');
  const tax = pretax !== null && ni !== null && pretax > 0 ? Math.min(0.5, Math.max(0, (pretax - ni) / pretax)) : null;
  src('taxRate', 'Tasa efectiva de impuestos', tax === null ? 'Sin dato: no hay utilidad antes de impuestos positiva (se usa 0%)' : `(Utilidad antes de impuestos − utilidad neta) / utilidad antes de impuestos ${cutLabel(latest.periodDate)}`, tax === null);

  const collection = inputs.tape?.monthlyPrincipalRate ?? null;
  src('collectionRateMonthly', 'Cobranza mensual de capital', collection === null ? 'Sin dato: sin loan tape con fechas de vencimiento (cobranza y originación brutas no se muestran)' : 'Loan tape: capital programado de la cartera vigente, primeros 12 meses / saldo', collection === null);

  const asOf = new Date(`${latest.periodDate}T00:00:00`);
  let maturities: number[] | null = null;
  const liabs = (inputs.liabilities || []).filter(l => (l.currentBalance ?? 0) > 0);
  if (liabs.length) {
    maturities = Array(horizonMonths).fill(0);
    let unscheduled = 0;
    liabs.forEach(l => {
      const p = projectPrincipal(l, asOf, horizonMonths + 1);
      if (!p) { unscheduled += l.currentBalance ?? 0; return; }
      p.forEach((v, i) => { const idx = Math.max(0, i - 1); if (idx < horizonMonths) (maturities as number[])[idx] += v; });
    });
    src('maturities', 'Vencimientos de pasivos', `Calendario de pasivos institucionales (${liabs.length} líneas)${unscheduled ? `; ${fmtM(unscheduled)} sin fecha de vencimiento no se calendariza` : ''}`);
  } else src('maturities', 'Vencimientos de pasivos', 'Sin dato: no hay pasivos institucionales cargados; la deuda se mantiene constante salvo fondeo nuevo', true);
  src('rolloverPct', 'Renovación de vencimientos', 'Supuesto conservador: los vencimientos no se renuevan (0%); el déficit sale como necesidad de fondeo');
  src('minCash', 'Efectivo mínimo', 'Supuesto: 0 (editable)');

  // Si el ER del último corte reclasificó renglones dentro del año, los supuestos de gasto heredan esa mezcla: se dice.
  const prevSameYear = [...sorted].reverse().find(s => s !== latest && s.periodDate.slice(0, 4) === latest.periodDate.slice(0, 4));
  if (prevSameYear && erReclassAlerts(prevSameYear, latest, '', 5).length) {
    sources.filter(s => ['opexMonthly', 'opexGrowthAnnual', 'fundingCostAnnual'].includes(s.key))
      .forEach(s => { s.basis += ` · ⚠ el ER de ${cutLabel(latest.periodDate)} reclasificó renglones contra ${cutLabel(prevSameYear.periodDate)}: revisar`; });
  }
  return {
    start,
    sources,
    assumptions: {
      horizonMonths,
      portfolioGrowthAnnual: growth ?? 0,
      yieldAnnual: yieldAnnual ?? 0,
      fundingCostAnnual: fundingCost ?? 0,
      opexMonthly: opexMonthly ?? 0,
      opexGrowthAnnual: opexGrowth ?? 0,
      otherIncomeMonthly: otherIncome ?? 0,
      creditLossAnnual: creditLoss ?? 0,
      taxRate: tax ?? 0,
      collectionRateMonthly: collection,
      rolloverPct: 0,
      minCash: 0,
      maturities,
    },
  };
}

function preTaxIncome(stmt: FinancialStatement_DB): number | null {
  const items = (Array.isArray(stmt.rawLineItems) ? stmt.rawLineItems : []).filter(i => i.statementType === 'estado_resultados' && typeof i.value === 'number');
  const hit = items.find(i => /antesde(impuestos|isr|lisr|impuesto)|antesdeimpuestos/.test(nkey(i.name)));
  return hit ? hit.value : null;
}

export function projectCashFlow(start: ProjectionStart, a: ProjectionAssumptions): CashFlowProjection {
  const notes: string[] = [];
  const H = Math.max(1, Math.min(60, Math.round(a.horizonMonths)));
  const P0 = start.portfolio ?? 0, D0 = start.debt ?? 0, C0 = start.cash ?? 0;
  if (start.portfolio === null) notes.push('Sin cartera en el último corte: la proyección parte de cartera 0.');
  if (start.debt === null) notes.push('Sin deuda identificada en el último corte: el costo de fondeo solo aplica al fondeo nuevo.');
  if (start.cash === null) notes.push('Sin efectivo en el último corte: la proyección parte de efectivo 0.');
  if (!a.maturities) notes.push('Sin calendario de pasivos: no hay amortizaciones programadas; el DSCR es cobertura de intereses.');
  const g = Math.pow(1 + a.portfolioGrowthAnnual, 1 / 12) - 1;
  const startDate = start.asOf ? new Date(`${start.asOf}T00:00:00`) : new Date();
  const months: ProjectionMonth[] = [];
  let P = P0, D = D0, C = C0;
  for (let m = 1; m <= H; m++) {
    const d = new Date(startDate.getFullYear(), startDate.getMonth() + m, 1);
    const closingPortfolio = P * (1 + g);
    const interestIncome = (P + closingPortfolio) / 2 * a.yieldAnnual / 12;
    const otherIncome = a.otherIncomeMonthly * (P0 > 0 ? P / P0 : 1);
    const opex = a.opexMonthly * Math.pow(1 + a.opexGrowthAnnual, (m - 1) / 12);
    const interestExpense = D * a.fundingCostAnnual / 12;
    const creditLoss = P * a.creditLossAnnual / 12;
    const pretax = interestIncome + otherIncome - opex - interestExpense - creditLoss;
    const taxes = Math.max(0, pretax) * a.taxRate;
    const operatingCashFlow = interestIncome + otherIncome - opex - interestExpense - taxes;
    const portfolioCashFlow = -(closingPortfolio - P + creditLoss);
    const collections = a.collectionRateMonthly === null ? null : P * a.collectionRateMonthly;
    const originations = collections === null ? null : collections - portfolioCashFlow;
    const maturities = Math.min(D, a.maturities ? a.maturities[m - 1] ?? 0 : 0);
    const renewals = maturities * a.rolloverPct;
    const beforeFunding = C + operatingCashFlow + portfolioCashFlow - maturities + renewals;
    const newFunding = Math.max(0, a.minCash - beforeFunding);
    const netCashFlow = operatingCashFlow + portfolioCashFlow - maturities + renewals + newFunding;
    const closingCash = C + netCashFlow;
    const closingDebt = D - maturities + renewals + newFunding;
    months.push({
      month: m, label: `${MONTHS_ES[d.getMonth()]}-${String(d.getFullYear()).slice(2)}`,
      openingPortfolio: P, closingPortfolio, interestIncome, otherIncome, opex, interestExpense, creditLoss, taxes,
      operatingCashFlow, portfolioCashFlow, collections, originations, maturities, renewals, newFunding, netCashFlow,
      openingCash: C, closingCash, closingDebt,
      cfads: interestIncome + otherIncome - opex - taxes, debtService: interestExpense + maturities,
    });
    P = closingPortfolio; D = closingDebt; C = closingCash;
  }
  const years: ProjectionYear[] = [];
  for (let y = 0; y * 12 < H; y++) {
    const slice = months.slice(y * 12, y * 12 + 12);
    const cfads = slice.reduce((s, r) => s + r.cfads, 0);
    const debtService = slice.reduce((s, r) => s + r.debtService, 0);
    years.push({
      label: `Meses ${y * 12 + 1}–${y * 12 + slice.length}`, cfads, debtService,
      dscr: debtService > 0 ? cfads / debtService : null,
      dscrBasis: a.maturities ? '(ingresos − gastos − impuestos) / (intereses + amortizaciones)' : '(ingresos − gastos − impuestos) / intereses (sin calendario de amortización)',
      newFunding: slice.reduce((s, r) => s + r.newFunding, 0), closingCash: slice[slice.length - 1].closingCash,
    });
  }
  const fundingNeed = months.reduce((s, r) => s + r.newFunding, 0);
  const peak = months.filter(r => r.newFunding > 0);
  notes.push('El fondeo nuevo (necesidad de fondeo) se asume al mismo costo de fondeo y sin amortización dentro del horizonte.');
  return {
    start, assumptions: a, months, years,
    endingCash: months[months.length - 1]?.closingCash ?? C0,
    endingCashWithoutFunding: (months[months.length - 1]?.closingCash ?? C0) - fundingNeed,
    fundingNeed,
    peakFundingMonth: peak.length ? peak.reduce((b, r) => (r.newFunding > b.newFunding ? r : b)).label : null,
    notes,
  };
}
