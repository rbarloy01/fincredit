// Hojas de Excel del flujo de efectivo (construido y proyectado) con fórmulas vivas: los saldos del balance y los supuestos
// son las únicas cifras capturadas; cambios, subtotales (=SUM), cuadre contra el cambio real en efectivo y proyección son
// fórmulas. Cada bloque cierra con renglones de validación en verde/rojo. Mismo estilo que buildFriendlyStatementSheets.

import type { SheetDef } from './export';
import {
  CATEGORY_LABELS, NO_FLOW_TEXT, type CashFlowAccount, type CashFlowCategory, type CashFlowProjection, type HistoricalCashFlow,
} from './cashFlowBuilder';

type Row = SheetDef['rows'][number];
type Cell = Row[number];
type Kind = NonNullable<SheetDef['rowKinds']>[number];

const MONEY = '#,##0;[Red](#,##0);-';
const PCT = '0.00%';
const MULT = '0.00"x"';
const SIN_DATO = 'sin dato';

// Celda con formato; `result` es el valor que calculó FinMonitor (Excel recalcula al abrir; los visores sin motor lo muestran).
const f = (raw: string | number | null, fmt = MONEY, result?: number | string | null, note?: string): Cell =>
  ({ __fmtNum: true, raw, fmt, result: result ?? null, note }) as unknown as Cell;

function colName(n: number): string {
  let s = '';
  while (n > 0) { const m = (n - 1) % 26; s = String.fromCharCode(65 + m) + s; n = Math.floor((n - 1) / 26); }
  return s;
}

class SheetBuilder {
  rows: Row[] = [];
  kinds: Kind[] = [];
  cellStyles: NonNullable<SheetDef['cellStyles']> = [];
  conditionalFormats: NonNullable<SheetDef['conditionalFormats']> = [];
  push(row: Row, kind?: Kind): number { this.rows.push(row); this.kinds.push(kind); return this.rows.length; }
  get next() { return this.rows.length + 1; }
}

const OPERATING: CashFlowCategory[] = ['estimacion', 'depreciacion', 'cartera', 'capital_trabajo_activo', 'capital_trabajo_pasivo', 'sin_clasificar'];
const INVESTING: CashFlowCategory[] = ['activo_fijo', 'otros_activos'];

export function buildHistoricalCashFlowSheet(h: HistoricalCashFlow, clientName: string): SheetDef {
  const b = new SheetBuilder();
  const n = h.cuts.length;
  const col = (i: number) => colName(2 + i);           // columna del corte i
  const lastCol = col(n - 1);
  b.push([`FLUJO DE EFECTIVO CONSTRUIDO — ${clientName}`], 'title');
  const summaryRow = b.push([''], 'subheading');
  b.push([`Método indirecto desde el balance y el estado de resultados (${h.mode === 'jerarquia' ? 'cuentas por jerarquía role/parent' : 'modo resumido por indicadores'}). Pesos. Solo los saldos son cifras capturadas; todo lo demás son fórmulas.`], 'subheading');
  b.push([], 'blank');

  // ── 1. Saldos del balance por corte (insumo) ──
  b.push(['1. SALDOS DEL BALANCE (fuente) — renglón por cuenta'], 'subheading');
  b.push(['Cuenta', ...h.cuts.map(c => c.label), 'Clasificación'], 'headers');
  const balRow = new Map<string, number>();
  const ordered = [...h.accounts];
  ordered.forEach(a => {
    const r = b.push([`${a.residual ? '⚠ ' : ''}${a.name}`, ...a.balances.map(v => (v === null ? SIN_DATO : v)), `${a.section} · ${CATEGORY_LABELS[a.category]}`], 'data');
    balRow.set(a.key, r);
    a.balances.forEach((v, i) => { if (v === null) b.cellStyles.push({ row: r, col: 2 + i, fill: 'FFF4D6', font: '8A5A00' }); });
  });
  const sectionSum = (section: CashFlowAccount['section'], i: number) => {
    const refs = h.accounts.filter(a => a.section === section).map(a => `${col(i)}${balRow.get(a.key)}`);
    return refs.length ? `=SUM(${refs.join(',')})` : 0;
  };
  const sumOf = (section: CashFlowAccount['section'], i: number) => h.accounts.filter(a => a.section === section).reduce((s, a) => s + (a.balances[i] ?? 0), 0);
  const rA = b.push(['Activo (suma de cuentas)', ...h.cuts.map((_, i) => f(sectionSum('ACTIVO', i), MONEY, sumOf('ACTIVO', i)))], 'total');
  const rL = b.push(['Pasivo (suma de cuentas)', ...h.cuts.map((_, i) => f(sectionSum('PASIVO', i), MONEY, sumOf('PASIVO', i)))], 'total');
  const rE = b.push(['Capital contable (suma de cuentas)', ...h.cuts.map((_, i) => f(sectionSum('CAPITAL', i), MONEY, sumOf('CAPITAL', i)))], 'total');
  const rImb = b.push(['Validación: Activo − (Pasivo + Capital) = 0', ...h.cuts.map((_, i) => f(`=${col(i)}${rA}-${col(i)}${rL}-${col(i)}${rE}`, MONEY, sumOf('ACTIVO', i) - sumOf('PASIVO', i) - sumOf('CAPITAL', i)))], 'total');
  b.conditionalFormats.push({ ref: `B${rImb}:${lastCol}${rImb}`, tolerance: Math.max(5, ...h.periods.map(p => p.tolerance)) });
  const rNiYtd = b.push(['Utilidad neta acumulada del año (ER)', ...h.cuts.map(c => (c.netIncomeYtd === null ? SIN_DATO : c.netIncomeYtd)), 'Base del ER por corte'], 'data');
  b.push(['Base del estado de resultados', ...h.cuts.map(c => c.incomeBasis)], 'data');
  b.push([], 'blank');

  // ── 2. Flujo construido: cada periodo en la columna del corte en que termina ──
  b.push(['2. FLUJO DE EFECTIVO CONSTRUIDO — periodo entre el corte anterior y el de la columna (solo cortes secuenciales o del mismo mes de otro año)'], 'subheading');
  const flowStart = b.push(['Concepto', ...h.cuts.map((c, i) => (i === 0 ? `${c.label} (inicio)` : h.periods[i - 1].label))], 'headers');
  const availRow = b.push(['Flujo disponible', ...h.cuts.map((_, i) => (i === 0 ? null : h.periods[i - 1].available ? 'Sí' : NO_FLOW_TEXT))], 'data');
  h.periods.forEach((p, k) => { if (!p.available) b.cellStyles.push({ row: availRow, col: 3 + k, fill: 'FFF4D6', font: '8A5A00' }); });
  const flowCell = (a: CashFlowAccount, i: number): Cell => {
    if (i === 0) return null;
    const r = balRow.get(a.key)!;
    const prevV = a.balances[i - 1], curV = a.balances[i];
    const result = prevV === null || curV === null ? SIN_DATO : a.sign * (curV - prevV);
    return f(`=IFERROR(${a.sign === -1 ? '-' : ''}(${col(i)}${r}-${col(i - 1)}${r}),"${SIN_DATO}")`, MONEY, result);
  };
  const flowRows = (cats: CashFlowCategory[]) => {
    const first = b.next;
    cats.forEach(cat => h.accounts.filter(a => a.category === cat).forEach(a => {
      b.push([`   ${a.residual ? '⚠ ' : ''}${a.name}${cat === 'estimacion' || cat === 'depreciacion' ? ' (no es efectivo)' : ''}`, ...h.cuts.map((_, i) => flowCell(a, i))], 'data');
    }));
    return { first, last: b.next - 1 };
  };
  const niRow = b.push(['Utilidad neta del periodo', ...h.cuts.map((_, i) => {
    if (i === 0) return null;
    const p = h.periods[i - 1];
    if (p.netIncome === null) return SIN_DATO;
    const formula = p.netIncomeMode === 'resta_mismo_anio' ? `=${col(i)}${rNiYtd}-${col(i - 1)}${rNiYtd}` : `=${col(i)}${rNiYtd}`;
    return f(formula, MONEY, p.netIncome, p.netIncomeNote);
  })], 'data');
  h.periods.forEach((p, k) => { if (p.netIncome === null) b.cellStyles.push({ row: niRow, col: 3 + k, fill: 'FFF4D6', font: '8A5A00' }); });
  b.push(['Partidas que no son efectivo y cambios en capital de trabajo'], 'subheading');
  const op = flowRows(OPERATING);
  const opRow = b.push(['Flujo de operación', ...h.cuts.map((_, i) => (i === 0 ? null
    : f(`=IF(ISNUMBER(${col(i)}${niRow}),${col(i)}${niRow}${op.last >= op.first ? `+SUM(${col(i)}${op.first}:${col(i)}${op.last})` : ''},"${SIN_DATO}")`, MONEY, h.periods[i - 1].operating ?? SIN_DATO)))], 'total');
  b.push(['Actividades de inversión'], 'subheading');
  const inv = flowRows(INVESTING);
  const invRow = b.push(['Flujo de inversión', ...h.cuts.map((_, i) => (i === 0 ? null
    : f(inv.last >= inv.first ? `=SUM(${col(i)}${inv.first}:${col(i)}${inv.last})` : 0, MONEY, h.periods[i - 1].investing)))], 'total');
  b.push(['Actividades de financiamiento'], 'subheading');
  const capitalAsFinancing = h.periods.some(p => p.capitalAsFinancing);
  const fin = flowRows(capitalAsFinancing ? ['deuda', 'aportaciones'] : ['deuda']);
  const finRow = b.push(['Flujo de financiamiento', ...h.cuts.map((_, i) => (i === 0 ? null
    : f(fin.last >= fin.first ? `=SUM(${col(i)}${fin.first}:${col(i)}${fin.last})` : 0, MONEY, h.periods[i - 1].financing)))], 'total');
  const totalRow = b.push(['FLUJO NETO CONSTRUIDO', ...h.cuts.map((_, i) => (i === 0 ? null
    : f(`=IFERROR(${col(i)}${opRow}+${col(i)}${invRow}+${col(i)}${finRow},"${SIN_DATO}")`, MONEY, h.periods[i - 1].total ?? SIN_DATO)))], 'total');
  const cashAccounts = h.accounts.filter(a => a.category === 'efectivo');
  const cashRow = b.push([`Cambio real en efectivo (${cashAccounts.map(a => a.name).join(' + ') || 'sin cuenta de efectivo'})`, ...h.cuts.map((_, i) => (i === 0 ? null
    : cashAccounts.length ? f(`=IFERROR(${cashAccounts.map(a => `(${col(i)}${balRow.get(a.key)}-${col(i - 1)}${balRow.get(a.key)})`).join('+')},"${SIN_DATO}")`, MONEY, h.periods[i - 1].cashChange ?? SIN_DATO) : SIN_DATO))], 'total');
  const diffRow = b.push(['CUADRE: cambio real en efectivo − flujo construido = partidas no conciliadas (verde = cuadra)', ...h.cuts.map((_, i) => (i === 0 ? null
    : f(`=IFERROR(${col(i)}${cashRow}-${col(i)}${totalRow},"${SIN_DATO}")`, MONEY, h.periods[i - 1].unreconciled ?? SIN_DATO)))], 'total');
  const tol = Math.max(5, ...h.periods.map(p => p.tolerance));
  if (n > 1) b.conditionalFormats.push({ ref: `C${diffRow}:${lastCol}${diffRow}`, tolerance: tol });
  b.push([], 'blank');

  // ── 3. Partidas no conciliadas: de dónde sale la diferencia ──
  b.push(['3. PARTIDAS NO CONCILIADAS — explicación de la diferencia (vienen así de los estados; no se ajustan)'], 'subheading');
  b.push(['Concepto', ...h.cuts.map((c, i) => (i === 0 ? '' : h.periods[i - 1].label))], 'headers');
  const explainRows: number[] = [];
  if (!capitalAsFinancing) {
    const cap = flowRows(['aportaciones']);
    explainRows.push(b.push(['Movimientos de capital aportado sin soporte de efectivo', ...h.cuts.map((_, i) => (i === 0 ? null
      : f(cap.last >= cap.first ? `=SUM(${col(i)}${cap.first}:${col(i)}${cap.last})` : 0, MONEY, h.periods[i - 1].explained.capitalMoves)))], 'total'));
  }
  const resAccounts = h.accounts.filter(a => a.category === 'resultados');
  explainRows.push(b.push(['Resultados acumulados del balance − utilidad del periodo del ER', ...h.cuts.map((_, i) => {
    if (i === 0) return null;
    const p = h.periods[i - 1];
    const deltas = resAccounts.map(a => `(${col(i)}${balRow.get(a.key)}-${col(i - 1)}${balRow.get(a.key)})`);
    return f(`=IFERROR(${deltas.length ? deltas.join('+') : '0'}-${col(i)}${niRow},"${SIN_DATO}")`, MONEY, p.explained.resultsGap ?? SIN_DATO);
  })], 'data'));
  explainRows.push(b.push(['Cambio en el descuadre del balance (Activo − Pasivo − Capital)', ...h.cuts.map((_, i) => (i === 0 ? null
    : f(`=${col(i)}${rImb}-${col(i - 1)}${rImb}`, MONEY, h.periods[i - 1].explained.balanceGap)))], 'data'));
  const explRow = b.push(['Total explicado', ...h.cuts.map((_, i) => (i === 0 ? null
    : f(`=IFERROR(${explainRows.map(r => `${col(i)}${r}`).join('+')},"${SIN_DATO}")`, MONEY, (() => { const e = h.periods[i - 1].explained; return e.resultsGap === null || e.capitalMoves === null || e.balanceGap === null ? SIN_DATO : e.capitalMoves + e.resultsGap + e.balanceGap; })())))], 'total');
  const checkRow = b.push(['Validación: partidas no conciliadas − total explicado = 0 (lo que no es 0 son cuentas sin dato)', ...h.cuts.map((_, i) => (i === 0 ? null
    : f(`=IFERROR(${col(i)}${diffRow}-${col(i)}${explRow},"${SIN_DATO}")`, MONEY, h.periods[i - 1].explained.missingData ?? SIN_DATO)))], 'total');
  if (n > 1) b.conditionalFormats.push({ ref: `C${checkRow}:${lastCol}${checkRow}`, tolerance: tol });
  const fmRow = b.push(['Partidas no conciliadas calculadas por FinMonitor', ...h.cuts.map((_, i) => (i === 0 ? null : h.periods[i - 1].unreconciled ?? SIN_DATO))], 'data');
  const vsRow = b.push(['Validación: hoja − FinMonitor = 0', ...h.cuts.map((_, i) => (i === 0 ? null
    : f(`=IFERROR(${col(i)}${diffRow}-${col(i)}${fmRow},"${SIN_DATO}")`, MONEY, h.periods[i - 1].unreconciled === null ? SIN_DATO : 0)))], 'total');
  if (n > 1) b.conditionalFormats.push({ ref: `C${vsRow}:${lastCol}${vsRow}`, tolerance: 1 });

  // ── 4. Flujo reportado por el cliente (si existe) ──
  if (h.hasReportedCashFlow) {
    b.push([], 'blank');
    b.push(['4. FLUJO REPORTADO POR EL CLIENTE vs CONSTRUIDO (el reportado es acumulado del año)'], 'subheading');
    b.push(['Concepto', ...h.cuts.map((c, i) => (i === 0 ? '' : h.periods[i - 1].label))], 'headers');
    const lines: Array<{ label: string; key: 'operating' | 'investing' | 'financing' | 'net'; row: number }> = [
      { label: 'operación', key: 'operating', row: opRow }, { label: 'inversión', key: 'investing', row: invRow },
      { label: 'financiamiento', key: 'financing', row: finRow }, { label: 'neto', key: 'net', row: totalRow },
    ];
    lines.forEach(line => {
      const rr = b.push([`Flujo de ${line.label} reportado`, ...h.cuts.map((_, i) => { if (i === 0) return null; const v = h.periods[i - 1].reported?.[line.key]; return v === null || v === undefined ? SIN_DATO : v; })], 'data');
      b.push([`Construido − reportado (${line.label})`, ...h.cuts.map((_, i) => {
        if (i === 0) return null;
        const rep = h.periods[i - 1].reported;
        if (!rep || rep[line.key] === null) return SIN_DATO;
        if (!rep.comparable) return 'no comparable';
        return f(`=IFERROR(${col(i)}${line.row}-${col(i)}${rr},"${SIN_DATO}")`, MONEY);
      })], 'data');
    });
  }

  // Periodos entre cortes no secuenciales ni comparables: ninguna cifra ni fórmula, solo el texto.
  const flowEnd = b.rows.length;
  h.periods.forEach((p, k) => {
    if (p.available) return;
    for (let r = flowStart + 1; r < flowEnd; r++) {
      if (r === availRow || (b.kinds[r - 1] !== 'data' && b.kinds[r - 1] !== 'total')) continue;
      const row = b.rows[r - 1];
      if (row.length > 2 + k) row[2 + k] = 'Sin flujo disponible';
    }
  });

  // ── 5. Alertas y notas ──
  b.push([], 'blank');
  b.push(['ALERTAS — lo que no cuadra o se movió fuera del estado de resultados'], 'subheading');
  if (!h.alerts.length) b.push(['Sin alertas.'], 'data');
  h.alerts.forEach(a => b.push([`${a.periodLabel} · ${a.message}`], 'data'));
  b.push([], 'blank');
  b.push(['NOTAS'], 'subheading');
  h.notes.forEach(t => b.push([t], 'data'));

  const withFlow = h.periods.filter(p => p.available);
  const bad = withFlow.filter(p => !p.reconciled).length;
  const noFlow = h.periods.length - withFlow.length;
  const noFlowNote = noFlow ? ` ${noFlow} periodo(s) sin flujo disponible (cortes no secuenciales ni comparables).` : '';
  b.rows[summaryRow - 1] = [bad
    ? `⚠ ${bad} de ${withFlow.length} periodos con flujo tienen partidas no conciliadas (renglón CUADRE en rojo): se explican en el bloque 3.${noFlowNote}`
    : `✓ Los ${withFlow.length} periodos con flujo cuadran con el cambio real en efectivo.${noFlowNote}`];
  if (bad) b.cellStyles.push({ row: summaryRow, col: 1, fill: 'FFF4D6', font: '8A5A00' });
  return {
    name: 'Flujo construido', rows: b.rows, rowKinds: b.kinds, cellStyles: b.cellStyles, conditionalFormats: b.conditionalFormats,
    freezeRows: 6, colWidths: [64, ...h.cuts.map(() => 15), 40], wrapColumns: [1],
  };
}

// ── Proyectado ───────────────────────────────────────────────────────────────

export function buildProjectedCashFlowSheet(p: CashFlowProjection, clientName: string, sources: Array<{ key: string; label: string; basis: string; missing: boolean }> = []): SheetDef {
  const b = new SheetBuilder();
  const a = p.assumptions;
  const H = p.months.length;
  const basis = (key: string) => sources.find(s => s.key === key)?.basis ?? '';
  b.push([`FLUJO DE EFECTIVO PROYECTADO — ${clientName}`], 'title');
  b.push([`Mensual, ${H} meses desde ${p.start.asOf}. Los supuestos (columna B) son editables: toda la proyección son fórmulas que los usan.`], 'subheading');
  b.push([], 'blank');
  b.push(['SUPUESTOS'], 'subheading');
  b.push(['Supuesto', 'Valor', 'Origen del valor por defecto'], 'headers');
  const S: Record<string, number> = {};
  const assume = (key: string, label: string, value: number | null, fmt: string, why = basis(key)) => {
    S[key] = b.push([label, value === null ? SIN_DATO : f(value, fmt), why], 'data');
    if (value === null) b.cellStyles.push({ row: S[key], col: 2, fill: 'FFF4D6', font: '8A5A00' });
  };
  assume('cash', 'Efectivo inicial (efectivo + inversiones)', p.start.cash ?? 0, MONEY, p.start.cash === null ? 'Sin dato en el último corte: se usa 0' : `Balance ${p.start.asOf}`);
  assume('portfolio', 'Cartera inicial', p.start.portfolio ?? 0, MONEY, p.start.portfolio === null ? 'Sin dato en el último corte: se usa 0' : `Balance ${p.start.asOf}`);
  assume('debt', 'Deuda inicial', p.start.debt ?? 0, MONEY, p.start.debt === null ? 'Sin dato en el último corte: se usa 0' : `Balance ${p.start.asOf}`);
  assume('portfolioGrowthAnnual', 'Crecimiento anual de cartera', a.portfolioGrowthAnnual, PCT);
  assume('yieldAnnual', 'Yield de cartera (anual)', a.yieldAnnual, PCT);
  assume('fundingCostAnnual', 'Costo de fondeo (anual)', a.fundingCostAnnual, PCT);
  assume('opexMonthly', 'Gastos de operación por mes', a.opexMonthly, MONEY);
  assume('opexGrowthAnnual', 'Crecimiento anual de gastos', a.opexGrowthAnnual, PCT);
  assume('otherIncomeMonthly', 'Otros ingresos por mes (crecen con la cartera)', a.otherIncomeMonthly, MONEY);
  assume('creditLossAnnual', 'Pérdida crediticia anual (% cartera)', a.creditLossAnnual, PCT);
  assume('taxRate', 'Tasa efectiva de impuestos', a.taxRate, PCT);
  assume('collectionRateMonthly', 'Cobranza mensual de capital (% cartera)', a.collectionRateMonthly, PCT);
  assume('rolloverPct', 'Renovación de vencimientos de pasivos', a.rolloverPct, PCT);
  assume('minCash', 'Efectivo mínimo', a.minCash, MONEY);
  b.push([], 'blank');

  const c = (j: number) => colName(2 + j);   // columna del mes j (0-based)
  const $ = (key: string) => `$B$${S[key]}`;
  b.push(['PROYECCIÓN MENSUAL'], 'subheading');
  b.push(['Concepto', ...p.months.map(m => m.label)], 'headers');
  // Dos pasadas: primero se reserva el número de fila de cada renglón (hay fórmulas que apuntan a renglones de más abajo,
  // p. ej. el gasto por intereses usa la deuda inicial del mes) y después se escriben.
  type Line = { key: string; label: string; cell: (j: number) => Cell; kind?: Kind } | { sub: string };
  const m = p.months;
  const R: Record<string, number> = {};
  const r = (key: string, j: number) => `${c(j)}${R[key]}`;
  const layout: Line[] = [
    { sub: 'Resultado y flujo de operación' },
    { key: 'mes', label: 'Mes #', cell: j => j + 1 },
    { key: 'pIni', label: 'Cartera inicial', cell: j => f(j === 0 ? `=${$('portfolio')}` : `=${r('pFin', j - 1)}`, MONEY, m[j].openingPortfolio) },
    { key: 'pFin', label: 'Cartera final', cell: j => f(`=${r('pIni', j)}*(1+${$('portfolioGrowthAnnual')})^(1/12)`, MONEY, m[j].closingPortfolio) },
    { key: 'ii', label: 'Ingreso por intereses (+)', cell: j => f(`=(${r('pIni', j)}+${r('pFin', j)})/2*${$('yieldAnnual')}/12`, MONEY, m[j].interestIncome) },
    { key: 'oi', label: 'Otros ingresos (+)', cell: j => f(`=${$('otherIncomeMonthly')}*IF(${$('portfolio')}>0,${r('pIni', j)}/${$('portfolio')},1)`, MONEY, m[j].otherIncome) },
    { key: 'opex', label: 'Gastos de operación (−)', cell: j => f(`=-${$('opexMonthly')}*(1+${$('opexGrowthAnnual')})^((${r('mes', j)}-1)/12)`, MONEY, -m[j].opex) },
    { key: 'int', label: 'Gasto por intereses (−)', cell: j => f(`=-${r('dIni', j)}*${$('fundingCostAnnual')}/12`, MONEY, -m[j].interestExpense) },
    { key: 'tax', label: 'Impuestos (−)', cell: j => f(`=-MAX(0,${r('ii', j)}+${r('oi', j)}+${r('opex', j)}+${r('int', j)}+${r('loss', j)})*${$('taxRate')}`, MONEY, -m[j].taxes) },
    { key: 'op', label: 'Flujo de operación', cell: j => f(`=SUM(${r('ii', j)}:${r('tax', j)})`, MONEY, m[j].operatingCashFlow), kind: 'total' },
    { sub: 'Cartera' },
    { key: 'dP', label: 'Crecimiento neto de cartera (−)', cell: j => f(`=-(${r('pFin', j)}-${r('pIni', j)})`, MONEY, -(m[j].closingPortfolio - m[j].openingPortfolio)) },
    { key: 'loss', label: 'Reposición de castigos / pérdida crediticia (−)', cell: j => f(`=-${r('pIni', j)}*${$('creditLossAnnual')}/12`, MONEY, -m[j].creditLoss) },
    { key: 'pf', label: 'Flujo de cartera', cell: j => f(`=SUM(${r('dP', j)}:${r('loss', j)})`, MONEY, m[j].portfolioCashFlow), kind: 'total' },
    { sub: 'Fondeo' },
    { key: 'mat', label: `Vencimientos de pasivos (−)${a.maturities ? ' — calendario de pasivos institucionales' : ' — sin calendario: 0'}`, cell: j => f(`=-MIN(${r('dIni', j)},${a.maturities ? a.maturities[j] ?? 0 : 0})`, MONEY, -m[j].maturities) },
    { key: 'ren', label: 'Renovaciones (+)', cell: j => f(`=-${r('mat', j)}*${$('rolloverPct')}`, MONEY, m[j].renewals) },
    { key: 'pre', label: 'Flujo antes de fondeo nuevo', cell: j => f(`=${r('op', j)}+${r('pf', j)}+${r('mat', j)}+${r('ren', j)}`, MONEY, m[j].operatingCashFlow + m[j].portfolioCashFlow - m[j].maturities + m[j].renewals), kind: 'total' },
    { key: 'nf', label: 'Necesidad de fondeo nuevo (+)', cell: j => f(`=MAX(0,${$('minCash')}-(${r('cIni', j)}+${r('pre', j)}))`, MONEY, m[j].newFunding) },
    { key: 'net', label: 'FLUJO NETO DEL MES', cell: j => f(`=${r('pre', j)}+${r('nf', j)}`, MONEY, m[j].netCashFlow), kind: 'total' },
    { sub: 'Saldos' },
    { key: 'cIni', label: 'Efectivo inicial', cell: j => f(j === 0 ? `=${$('cash')}` : `=${r('cFin', j - 1)}`, MONEY, m[j].openingCash) },
    { key: 'cFin', label: 'Efectivo final', cell: j => f(`=${r('cIni', j)}+${r('net', j)}`, MONEY, m[j].closingCash), kind: 'total' },
    { key: 'dIni', label: 'Deuda inicial', cell: j => f(j === 0 ? `=${$('debt')}` : `=${r('dFin', j - 1)}`, MONEY, j === 0 ? p.start.debt ?? 0 : m[j - 1].closingDebt) },
    { key: 'dFin', label: 'Deuda final', cell: j => f(`=${r('dIni', j)}+${r('mat', j)}+${r('ren', j)}+${r('nf', j)}`, MONEY, m[j].closingDebt) },
    { sub: 'Memo: cobranza, originación y cobertura' },
    { key: 'col', label: 'Cobranza de capital de cartera (memo)', cell: j => (a.collectionRateMonthly === null ? SIN_DATO : f(`=${r('pIni', j)}*${$('collectionRateMonthly')}`, MONEY, m[j].collections)) },
    { key: 'orig', label: 'Originación (memo) = cobranza + crecimiento + castigos', cell: j => (a.collectionRateMonthly === null ? SIN_DATO : f(`=${r('col', j)}-${r('pf', j)}`, MONEY, m[j].originations)) },
    { key: 'cfads', label: 'Flujo disponible para servicio de deuda', cell: j => f(`=${r('ii', j)}+${r('oi', j)}+${r('opex', j)}+${r('tax', j)}`, MONEY, m[j].cfads) },
    { key: 'ds', label: 'Servicio de deuda (intereses + vencimientos)', cell: j => f(`=-(${r('int', j)}+${r('mat', j)})`, MONEY, m[j].debtService) },
  ];
  layout.forEach((l, i) => { if ('key' in l) R[l.key] = b.next + i; });
  layout.forEach(l => {
    if ('sub' in l) b.push([l.sub], 'subheading');
    else b.push([l.label, ...m.map((_, j) => l.cell(j))], l.kind ?? 'data');
  });
  b.push([], 'blank');

  // ── Resumen y validaciones ──
  b.push(['RESUMEN'], 'subheading');
  b.push(['Indicador', ...p.years.map(y => y.label), 'Horizonte'], 'headers');
  const span = (key: string, from: number, to: number) => `${c(from)}${R[key]}:${c(to)}${R[key]}`;
  const yr = p.years.map((_, y) => ({ from: y * 12, to: Math.min(H, y * 12 + 12) - 1 }));
  const rCfads = b.push(['Flujo disponible para servicio de deuda', ...yr.map((s, y) => f(`=SUM(${span('cfads', s.from, s.to)})`, MONEY, p.years[y].cfads)), f(`=SUM(${span('cfads', 0, H - 1)})`, MONEY)], 'data');
  const rDs = b.push(['Servicio de deuda', ...yr.map((s, y) => f(`=SUM(${span('ds', s.from, s.to)})`, MONEY, p.years[y].debtService)), f(`=SUM(${span('ds', 0, H - 1)})`, MONEY)], 'data');
  b.push([`DSCR proyectado ${a.maturities ? '' : '(cobertura de intereses: sin calendario de pasivos)'}`, ...yr.map((_, y) => f(`=IFERROR(${colName(2 + y)}${rCfads}/${colName(2 + y)}${rDs},"${SIN_DATO}")`, MULT, p.years[y].dscr ?? SIN_DATO)), f(`=IFERROR(${colName(2 + yr.length)}${rCfads}/${colName(2 + yr.length)}${rDs},"${SIN_DATO}")`, MULT)], 'total');
  b.push(['Necesidad de fondeo nuevo', ...yr.map((s, y) => f(`=SUM(${span('nf', s.from, s.to)})`, MONEY, p.years[y].newFunding)), f(`=SUM(${span('nf', 0, H - 1)})`, MONEY, p.fundingNeed)], 'total');
  b.push(['Efectivo final', ...yr.map((s, y) => f(`=${c(s.to)}${R.cFin}`, MONEY, p.years[y].closingCash)), f(`=${c(H - 1)}${R.cFin}`, MONEY, p.endingCash)], 'total');
  b.push(['Efectivo final sin fondeo nuevo (negativo = faltante)', ...yr.map(() => null), f(`=${c(H - 1)}${R.cFin}-SUM(${span('nf', 0, H - 1)})`, MONEY, p.endingCashWithoutFunding)], 'data');
  b.push([], 'blank');
  b.push(['VALIDACIONES (verde = 0)'], 'subheading');
  const v1 = b.push(['Efectivo final − (efectivo inicial + Σ flujo neto)', f(`=${c(H - 1)}${R.cFin}-(${$('cash')}+SUM(${span('net', 0, H - 1)}))`, MONEY, 0)], 'total');
  const v2 = b.push(['Deuda final − (deuda inicial + Σ vencimientos + Σ renovaciones + Σ fondeo nuevo)', f(`=${c(H - 1)}${R.dFin}-(${$('debt')}+SUM(${span('mat', 0, H - 1)})+SUM(${span('ren', 0, H - 1)})+SUM(${span('nf', 0, H - 1)}))`, MONEY, 0)], 'total');
  const fm = b.push(['Efectivo final calculado por FinMonitor (con los supuestos por defecto)', p.endingCash], 'data');
  const v3 = b.push(['Efectivo final de la hoja − FinMonitor (≠ 0 solo si se editaron supuestos)', f(`=${c(H - 1)}${R.cFin}-B${fm}`, MONEY, 0)], 'total');
  [v1, v2, v3].forEach(row => b.conditionalFormats.push({ ref: `B${row}`, tolerance: 1 }));
  b.push([], 'blank');
  b.push(['NOTAS'], 'subheading');
  p.notes.forEach(t => b.push([t], 'data'));
  return {
    name: 'Flujo proyectado', rows: b.rows, rowKinds: b.kinds, cellStyles: b.cellStyles, conditionalFormats: b.conditionalFormats,
    freezeRows: 0, colWidths: [52, 16, ...p.months.slice(1).map(() => 14), 14],
  };
}

export function buildCashFlowSheets(h: HistoricalCashFlow, p: CashFlowProjection | null, clientName: string, sources: Parameters<typeof buildProjectedCashFlowSheet>[2] = []): SheetDef[] {
  return [buildHistoricalCashFlowSheet(h, clientName), ...(p ? [buildProjectedCashFlowSheet(p, clientName, sources)] : [])];
}
