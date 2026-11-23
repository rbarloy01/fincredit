import React, { useMemo, useState } from 'react';
import { AlertTriangle, CheckCircle2, ChevronDown, ChevronRight, Download, RotateCcw } from 'lucide-react';
import type { FinancialStatement_DB, InstitutionalLiability_DB, LoanTape_DB } from '../../db/index';
import {
  CATEGORY_LABELS, buildHistoricalCashFlow, defaultAssumptions, projectCashFlow, tapeCollections,
  NO_FLOW_TEXT, type CashFlowCategory, type CashFlowPeriod, type ProjectionAssumptions,
} from '../../lib/cashFlowBuilder';
import { buildCashFlowSheets } from '../../lib/cashFlowExport';
import { buildCockpitData } from '../../lib/loanTapeCockpit';
import { analyzePortfolio } from '../../lib/loanTapeReport';
import { loadExportModule } from '../../lib/exportLoader';
import { reserveDownloadTarget } from '../../lib/browserDownload';

interface Props {
  clientName: string;
  statements: FinancialStatement_DB[];
  loanTapes: LoanTape_DB[];
  liabilities: InstitutionalLiability_DB[];
}

const SIN_DATO = 'sin dato';
const money = (v: number | null | undefined) => {
  if (v === null || v === undefined || !Number.isFinite(v)) return SIN_DATO;
  const abs = Math.abs(v);
  const s = abs >= 1e6 ? `$${(abs / 1e6).toLocaleString('es-MX', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} M`
    : abs >= 1e3 ? `$${(abs / 1e3).toLocaleString('es-MX', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} k`
      : `$${abs.toLocaleString('es-MX', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
  return v < 0 ? `(${s})` : s;
};
const pct = (v: number | null | undefined) => (v === null || v === undefined || !Number.isFinite(v) ? SIN_DATO : `${(v * 100).toFixed(2)}%`);
const mult = (v: number | null | undefined) => (v === null || v === undefined || !Number.isFinite(v) ? SIN_DATO : `${v.toFixed(2)}x`);

const OPERATING: CashFlowCategory[] = ['estimacion', 'depreciacion', 'cartera', 'capital_trabajo_activo', 'capital_trabajo_pasivo', 'sin_clasificar'];
const INVESTING: CashFlowCategory[] = ['activo_fijo', 'otros_activos'];

type PctKey = 'portfolioGrowthAnnual' | 'yieldAnnual' | 'fundingCostAnnual' | 'opexGrowthAnnual' | 'creditLossAnnual' | 'taxRate' | 'collectionRateMonthly' | 'rolloverPct';
type MoneyKey = 'opexMonthly' | 'otherIncomeMonthly' | 'minCash';
const EDITABLE: Array<{ key: PctKey | MoneyKey; label: string; kind: 'pct' | 'money' }> = [
  { key: 'portfolioGrowthAnnual', label: 'Crecimiento anual de cartera', kind: 'pct' },
  { key: 'yieldAnnual', label: 'Yield de cartera (anual)', kind: 'pct' },
  { key: 'fundingCostAnnual', label: 'Costo de fondeo (anual)', kind: 'pct' },
  { key: 'opexMonthly', label: 'Gastos de operación por mes', kind: 'money' },
  { key: 'opexGrowthAnnual', label: 'Crecimiento anual de gastos', kind: 'pct' },
  { key: 'otherIncomeMonthly', label: 'Otros ingresos por mes', kind: 'money' },
  { key: 'creditLossAnnual', label: 'Pérdida crediticia anual', kind: 'pct' },
  { key: 'taxRate', label: 'Tasa efectiva de impuestos', kind: 'pct' },
  { key: 'collectionRateMonthly', label: 'Cobranza mensual de capital', kind: 'pct' },
  { key: 'rolloverPct', label: 'Renovación de vencimientos', kind: 'pct' },
  { key: 'minCash', label: 'Efectivo mínimo', kind: 'money' },
];

const CashFlowPanel: React.FC<Props> = ({ clientName, statements, loanTapes, liabilities }) => {
  const [capitalAsFinancing, setCapitalAsFinancing] = useState(false);
  const [expanded, setExpanded] = useState<Record<string, boolean>>({});
  const [horizon, setHorizon] = useState(24);
  const [overrides, setOverrides] = useState<Partial<ProjectionAssumptions>>({});
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const [exporting, setExporting] = useState(false);

  const history = useMemo(() => buildHistoricalCashFlow(statements, { capitalAsFinancing }), [statements, capitalAsFinancing]);

  // Cobranza esperada del último corte del loan tape (apoyo para cobranza/originación brutas).
  const tape = useMemo(() => {
    const tapes = loanTapes.filter(t => Array.isArray(t.extractedData?._standardized));
    if (!tapes.length) return null;
    try {
      const data = buildCockpitData(tapes);
      const last = data.periods[data.periods.length - 1];
      const portfolio = last ? analyzePortfolio(data, last) : null;
      if (!portfolio) return null;
      const asOf = new Date(`${String(last).slice(0, 10)}T00:00:00`);
      return tapeCollections(portfolio.rows, Number.isFinite(asOf.getTime()) ? asOf : new Date(), 24);
    } catch {
      return null;
    }
  }, [loanTapes]);

  const defaults = useMemo(() => defaultAssumptions({ statements, liabilities, tape }, horizon), [statements, liabilities, tape, horizon]);
  const assumptions = useMemo<ProjectionAssumptions>(() => ({ ...defaults.assumptions, ...overrides, horizonMonths: horizon }), [defaults, overrides, horizon]);
  const projection = useMemo(() => (statements.length ? projectCashFlow(defaults.start, assumptions) : null), [defaults, assumptions, statements.length]);

  if (statements.length < 2) {
    return (
      <div className="bg-white border border-slate-200 rounded-2xl p-6 text-sm text-slate-500">
        Se necesitan al menos dos cortes de estados financieros para construir el flujo de efectivo.
      </div>
    );
  }

  const periods = history.periods;
  const flowsOf = (cat: CashFlowCategory, p: CashFlowPeriod) => {
    const vals = history.accounts.filter(a => a.category === cat).map(a => p.flows[a.key]);
    return vals.length ? vals.reduce<number>((s, v) => s + (v ?? 0), 0) : null;
  };
  const presentCats = (cats: CashFlowCategory[]) => cats.filter(c => history.accounts.some(a => a.category === c));
  const withFlow = periods.filter(p => p.available);
  const reconciledCount = withFlow.filter(p => p.reconciled).length;
  const noFlowCount = periods.length - withFlow.length;

  const exportExcel = async () => {
    setExporting(true);
    const target = reserveDownloadTarget();
    try {
      const mod = await loadExportModule();
      await mod.exportToExcel(buildCashFlowSheets(history, projection, clientName, defaults.sources), `Flujo de efectivo_${clientName}`, target);
    } catch (e: any) {
      alert(`Error al exportar: ${e?.message || e}`);
    } finally {
      setExporting(false);
    }
  };

  const setAssumption = (key: PctKey | MoneyKey, kind: 'pct' | 'money', text: string) => {
    setDrafts(d => ({ ...d, [key]: text }));
    const n = Number(text.replace(/[,$%\s]/g, ''));
    if (text.trim() === '' || !Number.isFinite(n)) return;
    setOverrides(o => ({ ...o, [key]: kind === 'pct' ? n / 100 : n }));
  };
  const shownValue = (key: PctKey | MoneyKey, kind: 'pct' | 'money') => {
    if (drafts[key] !== undefined) return drafts[key];
    const v = assumptions[key] as number | null;
    if (v === null) return '';
    return kind === 'pct' ? (v * 100).toFixed(2) : v.toFixed(2);
  };

  const cell = (v: number | null | undefined, bold = false, tone?: 'ok' | 'bad', available = true) => (!available
    ? <td className="px-2 py-1.5 text-right whitespace-nowrap text-[11px] text-slate-400 italic">Sin flujo disponible</td>
    : <td className={`px-2 py-1.5 text-right whitespace-nowrap tabular-nums ${bold ? 'font-black' : ''} ${tone === 'ok' ? 'text-emerald-700 bg-emerald-50' : tone === 'bad' ? 'text-rose-700 bg-rose-50' : v === null || v === undefined ? 'text-amber-600' : v < 0 ? 'text-rose-600' : 'text-slate-700'}`}>
      {money(v)}
    </td>);
  const groupRows = (cats: CashFlowCategory[]) => presentCats(cats).map(cat => (
    <React.Fragment key={cat}>
      <tr className="border-b border-slate-100 hover:bg-slate-50 cursor-pointer" onClick={() => setExpanded(e => ({ ...e, [cat]: !e[cat] }))}>
        <td className="px-3 py-1.5 sticky left-0 bg-white text-slate-700 font-semibold whitespace-nowrap">
          {expanded[cat] ? <ChevronDown className="inline w-3.5 h-3.5 mr-1" /> : <ChevronRight className="inline w-3.5 h-3.5 mr-1" />}
          {CATEGORY_LABELS[cat]}
        </td>
        {periods.map(p => <React.Fragment key={p.label}>{cell(flowsOf(cat, p), false, undefined, p.available)}</React.Fragment>)}
      </tr>
      {expanded[cat] && history.accounts.filter(a => a.category === cat).map(a => (
        <tr key={a.key} className="border-b border-slate-50 text-slate-500">
          <td className="pl-9 pr-3 py-1 sticky left-0 bg-white whitespace-nowrap">{a.residual ? '⚠ ' : ''}{a.name}</td>
          {periods.map(p => <React.Fragment key={p.label}>{cell(p.flows[a.key], false, undefined, p.available)}</React.Fragment>)}
        </tr>
      ))}
    </React.Fragment>
  ));
  const totalRow = (label: string, values: Array<number | null>, tones?: Array<'ok' | 'bad' | undefined>, availability?: boolean[]) => (
    <tr className="border-y border-slate-200 bg-slate-50">
      <td className="px-3 py-1.5 sticky left-0 bg-slate-50 font-black text-slate-800 whitespace-nowrap">{label}</td>
      {values.map((v, i) => <React.Fragment key={i}>{cell(v, true, tones?.[i], availability?.[i] ?? true)}</React.Fragment>)}
    </tr>
  );
  const sectionRow = (label: string) => (
    <tr><td colSpan={periods.length + 1} className="px-3 pt-3 pb-1 text-[10px] font-black uppercase tracking-wider text-indigo-600 sticky left-0 bg-white">{label}</td></tr>
  );

  const quarters = projection ? Array.from({ length: Math.ceil(projection.months.length / 3) }, (_, q) => projection.months.slice(q * 3, q * 3 + 3)) : [];
  const qSum = (pick: (m: NonNullable<typeof projection>['months'][number]) => number) => quarters.map(q => q.reduce((s, m) => s + pick(m), 0));

  return (
    <div className="space-y-5">
      <div className="flex items-start justify-between flex-wrap gap-3">
        <div>
          <h2 className="text-lg font-black text-slate-900">Flujo de efectivo</h2>
          <p className="text-xs text-slate-500 max-w-3xl">
            Construido por método indirecto desde el balance y el estado de resultados ({history.mode === 'jerarquia' ? 'cuentas clasificadas por la jerarquía del balance' : 'modo resumido por indicadores: el balance no trae jerarquía'}),
            cuadrado contra el cambio real en efectivo, y proyectado a {horizon} meses con supuestos editables.
          </p>
        </div>
        <button onClick={exportExcel} disabled={exporting} className="flex items-center gap-2 px-3 py-2 rounded-lg bg-indigo-600 text-white text-xs font-bold hover:bg-indigo-700 disabled:opacity-50">
          <Download className="w-4 h-4" /> {exporting ? 'Exportando…' : 'Excel con fórmulas'}
        </button>
      </div>

      {/* ── Histórico ── */}
      <div className="bg-white border border-slate-200 rounded-2xl p-5 space-y-3">
        <div className="flex items-center justify-between flex-wrap gap-2">
          <p className="text-xs font-black text-slate-700 uppercase tracking-widest">Flujo construido desde los estados financieros</p>
          <div className="flex items-center gap-4 flex-wrap">
            <span className={`text-[11px] font-bold ${reconciledCount === withFlow.length ? 'text-emerald-700' : 'text-amber-700'}`}>
              {reconciledCount === withFlow.length ? <CheckCircle2 className="inline w-3.5 h-3.5 mr-1" /> : <AlertTriangle className="inline w-3.5 h-3.5 mr-1" />}
              {reconciledCount} de {withFlow.length} periodos con flujo cuadran con el cambio en efectivo
              {noFlowCount > 0 && <span className="text-slate-500 font-semibold"> · {noFlowCount} sin flujo disponible (cortes no secuenciales ni comparables)</span>}
            </span>
            <label className="text-[11px] font-semibold text-slate-600 flex items-center gap-1.5 cursor-pointer">
              <input type="checkbox" checked={capitalAsFinancing} onChange={e => setCapitalAsFinancing(e.target.checked)} />
              Contar movimientos de capital aportado como financiamiento (confirmados)
            </label>
          </div>
        </div>
        <div className="overflow-x-auto border border-slate-100 rounded-xl">
          <table className="text-xs min-w-full">
            <thead>
              <tr className="bg-slate-800 text-white">
                <th className="px-3 py-2 text-left sticky left-0 bg-slate-800 min-w-[260px]">Concepto</th>
                {periods.map(p => <th key={p.label} className="px-2 py-2 text-right whitespace-nowrap">{p.label}</th>)}
              </tr>
            </thead>
            <tbody>
              {noFlowCount > 0 && (
                <tr className="border-b border-slate-100">
                  <td className="px-3 py-1.5 sticky left-0 bg-white text-slate-700 font-semibold">Flujo disponible</td>
                  {periods.map(p => (
                    <td key={p.label} title={p.available ? undefined : p.netIncomeNote} className={`px-2 py-1.5 text-right text-[11px] ${p.available ? 'text-emerald-700 font-bold' : 'text-amber-700 bg-amber-50 font-bold'}`}>
                      {p.available ? 'Sí' : NO_FLOW_TEXT}
                    </td>
                  ))}
                </tr>
              )}
              {sectionRow('Operación')}
              <tr className="border-b border-slate-100">
                <td className="px-3 py-1.5 sticky left-0 bg-white text-slate-700 font-semibold">Utilidad neta del periodo</td>
                {periods.map(p => (p.available
                  ? <td key={p.label} title={p.netIncomeNote} className={`px-2 py-1.5 text-right whitespace-nowrap tabular-nums ${p.netIncome === null ? 'text-amber-600' : p.netIncome < 0 ? 'text-rose-600' : 'text-slate-700'}`}>{money(p.netIncome)}</td>
                  : <React.Fragment key={p.label}>{cell(null, false, undefined, false)}</React.Fragment>))}
              </tr>
              {groupRows(OPERATING)}
              {totalRow('Flujo de operación', periods.map(p => p.operating), undefined, periods.map(p => p.available))}
              {sectionRow('Inversión')}
              {groupRows(INVESTING)}
              {totalRow('Flujo de inversión', periods.map(p => p.investing), undefined, periods.map(p => p.available))}
              {sectionRow('Financiamiento')}
              {groupRows(capitalAsFinancing ? ['deuda', 'aportaciones'] : ['deuda'])}
              {totalRow('Flujo de financiamiento', periods.map(p => p.financing), undefined, periods.map(p => p.available))}
              {totalRow('Flujo neto construido', periods.map(p => p.total), undefined, periods.map(p => p.available))}
              {totalRow('Cambio real en efectivo', periods.map(p => p.cashChange), undefined, periods.map(p => p.available))}
              {totalRow('Partidas no conciliadas', periods.map(p => p.unreconciled), periods.map(p => (p.unreconciled === null ? undefined : p.reconciled ? 'ok' : 'bad')), periods.map(p => p.available))}
              {sectionRow('Explicación de las partidas no conciliadas (vienen así de los estados)')}
              {!capitalAsFinancing && groupRows(['aportaciones'])}
              <tr className="border-b border-slate-100">
                <td className="px-3 py-1.5 sticky left-0 bg-white text-slate-600">Resultados acumulados del balance − utilidad del ER</td>
                {periods.map(p => <React.Fragment key={p.label}>{cell(p.explained.resultsGap, false, undefined, p.available)}</React.Fragment>)}
              </tr>
              <tr className="border-b border-slate-100">
                <td className="px-3 py-1.5 sticky left-0 bg-white text-slate-600">Cambio en el descuadre del balance</td>
                {periods.map(p => <React.Fragment key={p.label}>{cell(p.explained.balanceGap, false, undefined, p.available)}</React.Fragment>)}
              </tr>
              <tr className="border-b border-slate-100">
                <td className="px-3 py-1.5 sticky left-0 bg-white text-slate-600">Cuentas sin dato</td>
                {periods.map(p => <React.Fragment key={p.label}>{cell(p.explained.missingData, false, undefined, p.available)}</React.Fragment>)}
              </tr>
              {history.hasReportedCashFlow && (
                <>
                  {sectionRow('Flujo reportado por el cliente (acumulado del año)')}
                  {(['operating', 'investing', 'financing', 'net'] as const).map(k => (
                    <tr key={k} className="border-b border-slate-100">
                      <td className="px-3 py-1.5 sticky left-0 bg-white text-slate-600">{{ operating: 'Operación reportada', investing: 'Inversión reportada', financing: 'Financiamiento reportado', net: 'Flujo neto reportado' }[k]}</td>
                      {periods.map(p => (
                        <td key={p.label} title={p.reported?.note} className={`px-2 py-1.5 text-right whitespace-nowrap tabular-nums ${p.reported?.comparable ? 'text-slate-700' : 'text-slate-400 italic'}`}>
                          {p.reported ? money(p.reported[k]) : '—'}
                        </td>
                      ))}
                    </tr>
                  ))}
                </>
              )}
            </tbody>
          </table>
        </div>
        <p className="text-[11px] text-slate-400">Clic en un grupo para ver sus cuentas. {history.notes.join(' ')}</p>
      </div>

      {history.alerts.length > 0 && (
        <div className="bg-amber-50 border border-amber-200 rounded-2xl p-5">
          <p className="text-xs font-black text-amber-800 uppercase tracking-widest mb-2">Alertas — lo que no cuadra o se movió fuera del estado de resultados</p>
          <ul className="space-y-1.5">
            {history.alerts.map((a, i) => (
              <li key={i} className="text-[13px] text-amber-900 leading-snug flex gap-2">
                <span className="font-black whitespace-nowrap">{a.periodLabel}</span><span>{a.message}</span>
              </li>
            ))}
          </ul>
        </div>
      )}

      {/* ── Proyectado ── */}
      {projection && (
        <div className="bg-white border border-slate-200 rounded-2xl p-5 space-y-4">
          <div className="flex items-center justify-between flex-wrap gap-2">
            <p className="text-xs font-black text-slate-700 uppercase tracking-widest">Flujo proyectado desde {defaults.start.asOf}</p>
            <div className="flex items-center gap-2">
              {[12, 24].map(h => (
                <button key={h} onClick={() => setHorizon(h)} className={`px-3 py-1 rounded-lg text-xs font-bold ${horizon === h ? 'bg-indigo-600 text-white' : 'bg-slate-100 text-slate-600'}`}>{h} meses</button>
              ))}
              <button onClick={() => { setOverrides({}); setDrafts({}); }} className="flex items-center gap-1 px-3 py-1 rounded-lg text-xs font-bold bg-slate-100 text-slate-600 hover:bg-slate-200">
                <RotateCcw className="w-3.5 h-3.5" /> Supuestos por defecto
              </button>
            </div>
          </div>

          <div className="grid grid-cols-2 md:grid-cols-3 xl:grid-cols-6 gap-3">
            {[
              { k: 'Efectivo final proyectado', v: money(projection.endingCash), d: `Inicial ${money(defaults.start.cash)}` },
              { k: 'Necesidad de fondeo', v: money(projection.fundingNeed), d: projection.peakFundingMonth ? `Mayor faltante en ${projection.peakFundingMonth}` : 'Sin déficit en el horizonte', bad: projection.fundingNeed > 0 },
              { k: 'Efectivo sin fondeo nuevo', v: money(projection.endingCashWithoutFunding), d: 'Negativo = faltante acumulado', bad: projection.endingCashWithoutFunding < 0 },
              ...projection.years.map(y => ({ k: `DSCR ${y.label.toLowerCase()}`, v: mult(y.dscr), d: assumptions.maturities ? 'Flujo disponible / (intereses + amortizaciones)' : 'Cobertura de intereses (sin calendario de pasivos)', bad: y.dscr !== null && y.dscr < 1.2 })),
            ].map(t => (
              <div key={t.k} className={`border rounded-xl p-3 ${t.bad ? 'bg-rose-50 border-rose-200' : 'bg-slate-50 border-slate-200'}`}>
                <p className="text-[10px] font-black uppercase tracking-wider text-slate-500">{t.k}</p>
                <p className={`text-lg font-black mt-0.5 ${t.bad ? 'text-rose-700' : 'text-slate-900'}`}>{t.v}</p>
                <p className="text-[11px] font-bold text-slate-400 mt-0.5">{t.d}</p>
              </div>
            ))}
          </div>

          <div className="grid grid-cols-1 lg:grid-cols-2 gap-x-6 gap-y-2">
            {EDITABLE.map(e => {
              const src = defaults.sources.find(s => s.key === e.key);
              const value = assumptions[e.key] as number | null;
              const edited = overrides[e.key] !== undefined;
              return (
                <div key={e.key} className="flex items-start gap-3 py-1.5 border-b border-slate-100">
                  <div className="flex-1 min-w-0">
                    <p className="text-xs font-bold text-slate-700">{e.label} {src?.missing && !edited && <span className="ml-1 text-[10px] font-black text-amber-600 uppercase">sin dato</span>}{edited && <span className="ml-1 text-[10px] font-black text-indigo-600 uppercase">editado</span>}</p>
                    <p className="text-[11px] text-slate-400 leading-snug">{src?.basis}</p>
                  </div>
                  <div className="flex items-center gap-1">
                    {e.kind === 'money' && <span className="text-xs text-slate-400">$</span>}
                    <input
                      className="w-32 text-right text-xs border border-slate-200 rounded-md px-2 py-1 tabular-nums"
                      value={shownValue(e.key, e.kind)}
                      placeholder={value === null ? SIN_DATO : ''}
                      onChange={ev => setAssumption(e.key, e.kind, ev.target.value)}
                      onBlur={() => setDrafts(d => { const { [e.key]: _, ...rest } = d; return rest; })}
                    />
                    {e.kind === 'pct' && <span className="text-xs text-slate-400">%</span>}
                  </div>
                </div>
              );
            })}
            <div className="flex items-start gap-3 py-1.5 border-b border-slate-100">
              <div className="flex-1">
                <p className="text-xs font-bold text-slate-700">Vencimientos de pasivos {!assumptions.maturities && <span className="ml-1 text-[10px] font-black text-amber-600 uppercase">sin dato</span>}</p>
                <p className="text-[11px] text-slate-400 leading-snug">{defaults.sources.find(s => s.key === 'maturities')?.basis}</p>
              </div>
              <span className="text-xs font-bold text-slate-600 tabular-nums">{assumptions.maturities ? money(assumptions.maturities.reduce((s, v) => s + v, 0)) : '—'}</span>
            </div>
          </div>

          <div className="overflow-x-auto border border-slate-100 rounded-xl">
            <table className="text-xs min-w-full">
              <thead>
                <tr className="bg-slate-800 text-white">
                  <th className="px-3 py-2 text-left sticky left-0 bg-slate-800 min-w-[240px]">Trimestre</th>
                  {quarters.map((q, i) => <th key={i} className="px-2 py-2 text-right whitespace-nowrap">{q[0].label}{q.length > 1 ? ` – ${q[q.length - 1].label}` : ''}</th>)}
                </tr>
              </thead>
              <tbody>
                {([
                  ['Ingreso por intereses', qSum(m => m.interestIncome)],
                  ['Otros ingresos', qSum(m => m.otherIncome)],
                  ['Gastos de operación', qSum(m => -m.opex)],
                  ['Gasto por intereses', qSum(m => -m.interestExpense)],
                  ['Impuestos', qSum(m => -m.taxes)],
                  ['Flujo de operación', qSum(m => m.operatingCashFlow), true],
                  ['Crecimiento de cartera + castigos', qSum(m => m.portfolioCashFlow)],
                  ...(assumptions.collectionRateMonthly !== null ? [['Cobranza de capital (memo)', qSum(m => m.collections ?? 0)], ['Originación (memo)', qSum(m => m.originations ?? 0)]] : []),
                  ['Vencimientos de pasivos', qSum(m => -m.maturities)],
                  ['Renovaciones', qSum(m => m.renewals)],
                  ['Necesidad de fondeo nuevo', qSum(m => m.newFunding), true],
                  ['Flujo neto', qSum(m => m.netCashFlow), true],
                ] as Array<[string, number[], boolean?]>).map(([label, vals, bold]) => (
                  <tr key={label} className={`border-b border-slate-100 ${bold ? 'bg-slate-50' : ''}`}>
                    <td className={`px-3 py-1.5 sticky left-0 whitespace-nowrap ${bold ? 'bg-slate-50 font-black text-slate-800' : 'bg-white text-slate-600'}`}>{label}</td>
                    {vals.map((v, i) => <React.Fragment key={i}>{cell(v, !!bold)}</React.Fragment>)}
                  </tr>
                ))}
                {totalRow('Efectivo final', quarters.map(q => q[q.length - 1].closingCash))}
                {totalRow('Deuda final', quarters.map(q => q[q.length - 1].closingDebt))}
                {totalRow('Cartera final', quarters.map(q => q[q.length - 1].closingPortfolio))}
              </tbody>
            </table>
          </div>
          <p className="text-[11px] text-slate-400">{projection.notes.join(' ')} {tape ? `Loan tape: cartera vigente ${money(tape.performing)} de ${money(tape.balance)}.` : ''}</p>
        </div>
      )}
    </div>
  );
};

export default CashFlowPanel;
