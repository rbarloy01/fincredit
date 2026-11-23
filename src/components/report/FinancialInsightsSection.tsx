// Estados Financieros del reporte: en vez de curvas sueltas, lo que cambió y si es bueno o malo.
// Todo sale de los estados cargados (getMetric / standardRatios); si un dato falta se muestra «Sin dato».
import React, { useMemo } from 'react';
import type { FinancialStatement_DB } from '../../db';
import { getMetric, incomeSpan, standardRatios } from '../../lib/financialMetrics';

type Unit = 'pct' | 'x' | 'money';
interface Point { period: string; value: number | null }
interface Row {
  key: string; label: string; unit: Unit; higherIsBetter: boolean; formula: string;
  points: Point[]; last: number | null; prev: number | null; yearAgo: number | null;
  deltaPrev: number | null; deltaYear: number | null; score: number; trend: 'mejora' | 'deterioro' | 'estable' | 'sin_dato'; note?: string;
}

// Indicadores donde más es peor (el resto: más es mejor).
const LOWER_IS_BETTER = new Set(['ifnb_operating_efficiency', 'debt_ebitda', 'leverage', 'debt_equity', 'past_due_portfolio', 'past_due_30_portfolio', 'net_past_due_portfolio', 'funding_cost', 'past_due_to_equity']);
const MULTIPLE_KEYS = new Set(['debt_ebitda', 'dscr', 'current_ratio', 'debt_equity', 'immediate_liquidity', 'debt_coverage_productive_assets']);

const MONTHS = ['ENE', 'FEB', 'MAR', 'ABR', 'MAY', 'JUN', 'JUL', 'AGO', 'SEP', 'OCT', 'NOV', 'DIC'];
const periodLabel = (p: string) => /^\d{4}-\d{2}/.test(p) ? `${MONTHS[Number(p.slice(5, 7)) - 1]} ${p.slice(2, 4)}` : p;
const fmt2 = (n: number) => n.toLocaleString('es-MX', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const money = (n: number | null) => {
  if (n === null || !Number.isFinite(n)) return 'Sin dato';
  const a = Math.abs(n), sign = n < 0 ? '−' : '';
  return a >= 1e6 ? `${sign}$${fmt2(a / 1e6)}M` : a >= 1e3 ? `${sign}$${fmt2(a / 1e3)}K` : `${sign}$${fmt2(a)}`;
};
const value = (n: number | null, unit: Unit) => n === null || !Number.isFinite(n) ? 'Sin dato' : unit === 'pct' ? `${fmt2(n * 100)}%` : unit === 'x' ? `${fmt2(n)}x` : money(n);
const delta = (d: number | null, unit: Unit) => {
  if (d === null || !Number.isFinite(d)) return '—';
  const tiny = unit === 'pct' ? Math.abs(d * 100) < 0.005 : unit === 'x' ? Math.abs(d) < 0.005 : Math.abs(d * 100) < 0.005;
  const sign = tiny ? '' : d > 0 ? '+' : d < 0 ? '−' : '';
  const a = Math.abs(d);
  return unit === 'pct' ? `${sign}${fmt2(a * 100)} pp` : unit === 'x' ? `${sign}${fmt2(a)}x` : `${sign}${fmt2(a * 100)}%`;
};
// Cambio comparable: pp para %, absoluto para x, relativo para montos.
const change = (now: number | null, before: number | null, unit: Unit) => {
  if (now === null || before === null || !Number.isFinite(now) || !Number.isFinite(before)) return null;
  if (unit === 'money') return before === 0 ? null : (now - before) / Math.abs(before);
  return now - before;
};
// Qué tan «grande» es un movimiento: 1 = relevante (5 pp, 20% de un múltiplo o de un monto).
const magnitude = (d: number | null, base: number | null, unit: Unit) => {
  if (d === null) return 0;
  if (unit === 'pct') return Math.abs(d) / 0.05;
  if (unit === 'x') return Math.abs(d) / Math.max(Math.abs(base ?? 0) * 0.2, 0.1);
  return Math.abs(d) / 0.2;
};

const TREND_STYLE = {
  mejora: { label: '▲ Mejora', color: '#15803d', bg: '#dcfce7' },
  deterioro: { label: '▼ Deterioro', color: '#b91c1c', bg: '#fee2e2' },
  estable: { label: '● Estable', color: '#475569', bg: '#f1f5f9' },
  sin_dato: { label: 'Sin comparativo', color: '#94a3b8', bg: '#f8fafc' },
} as const;

// ── Gráficas ────────────────────────────────────────────────────────────────
const BALANCE_COLORS = { productivos: '#0018e6', noProductivos: '#cbd5e1', deuda: '#7c3aed', pasivosGenerales: '#c4b5fd', capital: '#16a34a' };
const BALANCE_LABELS: Record<keyof typeof BALANCE_COLORS, string> = { productivos: 'Activos productivos', noProductivos: 'Activos no productivos', deuda: 'Deuda con costo', pasivosGenerales: 'Pasivos generales', capital: 'Capital' };

// Dos barras por corte: el activo (productivo vs. no productivo) y cómo se fondea (deuda con costo, pasivos generales, capital).
function BalanceStructureChart({ cuts }: { cuts: FinancialStatement_DB[] }) {
  const data = cuts.map(s => {
    const assets = getMetric(s, 'totalAssets'), liabilities = getMetric(s, 'totalLiabilities'), equity = getMetric(s, 'equity');
    // Activo productivo: el de la app si cabe en el balance; si no (incluye cartera fuera de balance), cartera + inversiones.
    const reported = getMetric(s, 'productiveAssets');
    const loans = getMetric(s, 'loanPortfolio'), net = getMetric(s, 'netPortfolio');
    const investments = getMetric(s, 'availableInvestments');
    // Si «inversiones» es el mismo renglón que la cartera (mapeo duplicado), no se suma dos veces.
    const plusInvestments = (portfolio: number | null) => portfolio === null ? null
      : portfolio + (investments !== null && Math.abs(investments - portfolio) > 1 && Math.abs(investments - (net ?? NaN)) > 1 ? Math.max(0, investments) : 0);
    // Primera medida que cabe en el activo del balance (la cartera del loan tape puede incluir cartera administrada fuera de balance).
    const candidates = [reported, plusInvestments(loans), plusInvestments(net), loans, net];
    const productive = assets === null ? null : candidates.find(v => v !== null && v >= 0 && v <= assets * 1.001) ?? null;
    const deuda = Math.max(0, getMetric(s, 'totalDebt') ?? 0);
    return {
      period: s.periodDate.slice(0, 7), assets, liabilities, equity,
      left: assets === null || productive === null ? null : [{ k: 'productivos', v: Math.min(Math.max(0, productive), assets) }, { k: 'noProductivos', v: Math.max(0, assets - Math.max(0, productive)) }],
      right: liabilities === null || equity === null ? null : [{ k: 'deuda', v: Math.min(deuda, liabilities) }, { k: 'pasivosGenerales', v: Math.max(0, liabilities - deuda) }, { k: 'capital', v: Math.max(0, equity) }],
    };
  });
  const max = Math.max(1, ...data.flatMap(d => [d.assets ?? 0, (d.liabilities ?? 0) + Math.max(0, d.equity ?? 0)]));
  const W = 700, H = 250, top = 20, bottom = 46, left = 8, groupW = (W - left * 2) / Math.max(1, data.length), barW = Math.min(48, groupW / 3);
  const y = (v: number) => (v / max) * (H - top - bottom);
  const stack = (parts: { k: string; v: number }[] | null, x: number) => {
    if (!parts) return <text x={x + barW / 2} y={H - bottom - 4} textAnchor="middle" fontSize={8} fill="#94a3b8">Sin dato</text>;
    const total = parts.reduce((sum, part) => sum + part.v, 0) || 1;
    let acc = 0;
    return parts.map(part => {
      const h = y(part.v); const yy = H - bottom - acc - h; acc += h;
      if (h <= 0.5) return null;
      const dark = part.k === 'productivos' || part.k === 'deuda' || part.k === 'capital';
      return (
        <g key={part.k}>
          <rect x={x} y={yy} width={barW} height={h} fill={(BALANCE_COLORS as Record<string, string>)[part.k]} />
          {h >= 14 && <text x={x + barW / 2} y={yy + h / 2 + 3} textAnchor="middle" fontSize={8} fontWeight={700} fill={dark ? '#ffffff' : '#334155'}>{fmt2(part.v / total * 100)}%</text>}
        </g>
      );
    });
  };
  return (
    <section data-report-figure style={{ border: '1px solid #e2e8f0', borderRadius: 10, padding: '12px 14px', margin: '0 0 14px', background: '#fff' }}>
      <h4 style={{ fontSize: 12, fontWeight: 800, margin: '0 0 2px', color: '#0f172a' }}>Estructura del balance por corte</h4>
      <p style={{ fontSize: 9, color: '#64748b', margin: '0 0 6px' }}>Por corte: <b>Activo</b> (productivo vs. no productivo) y <b>Fondeo</b> (deuda con costo, pasivos generales y capital). Porcentajes sobre cada barra.</p>
      <svg viewBox={`0 0 ${W} ${H}`} style={{ width: '100%', height: H, display: 'block' }}>
        <line x1={left} x2={W - left} y1={H - bottom} y2={H - bottom} stroke="#cbd5e1" />
        {data.map((d, i) => {
          const gx = left + i * groupW + (groupW - barW * 2 - 6) / 2;
          return (
            <g key={d.period}>
              {stack(d.left, gx)}
              {stack(d.right, gx + barW + 6)}
              <text x={gx + barW + 3} y={H - bottom - y(Math.max(d.assets ?? 0, (d.liabilities ?? 0) + Math.max(0, d.equity ?? 0))) - 5} textAnchor="middle" fontSize={8.5} fontWeight={700} fill="#0f172a">{d.assets === null ? '' : money(d.assets)}</text>
              <text x={gx + barW / 2} y={H - bottom + 11} textAnchor="middle" fontSize={7.5} fill="#64748b">Activo</text>
              <text x={gx + barW + 6 + barW / 2} y={H - bottom + 11} textAnchor="middle" fontSize={7.5} fill="#64748b">Fondeo</text>
              <text x={gx + barW + 3} y={H - bottom + 26} textAnchor="middle" fontSize={9.5} fontWeight={700} fill="#334155">{periodLabel(d.period)}</text>
            </g>
          );
        })}
      </svg>
      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 14, fontSize: 9, color: '#334155', marginTop: 4 }}>
        {(Object.keys(BALANCE_COLORS) as (keyof typeof BALANCE_COLORS)[]).map(k => <span key={k}><span style={{ display: 'inline-block', width: 9, height: 9, background: BALANCE_COLORS[k], marginRight: 4, verticalAlign: 'middle' }} />{BALANCE_LABELS[k]}</span>)}
      </div>
    </section>
  );
}

function IndicatorChart({ row }: { key?: string; row: Row }) {
  const W = 330, H = 118, left = 40, right = 10, top = 10, bottom = 20;
  const pts = row.points;
  const vals = pts.map(p => p.value).filter((v): v is number => v !== null && Number.isFinite(v));
  const color = row.trend === 'mejora' ? '#16a34a' : row.trend === 'deterioro' ? '#dc2626' : '#0018e6';
  const t = TREND_STYLE[row.trend];
  const min = vals.length ? Math.min(...vals) : 0, maxV = vals.length ? Math.max(...vals) : 1, span = maxV - min || Math.abs(maxV) || 1;
  const lo = min - span * 0.12, hi = maxV + span * 0.12;
  const x = (i: number) => left + i * (W - left - right) / Math.max(1, pts.length - 1);
  const y = (v: number) => top + (hi - v) / (hi - lo) * (H - top - bottom);
  let d = '', open = false;
  pts.forEach((p, i) => { if (p.value === null || !Number.isFinite(p.value)) { open = false; return; } d += `${open ? 'L' : 'M'}${x(i).toFixed(1)},${y(p.value).toFixed(1)} `; open = true; });
  const area = vals.length > 1 ? `${d} L${x(pts.length - 1)},${H - bottom} L${x(pts.findIndex(p => p.value !== null))},${H - bottom} Z` : '';
  return (
    <div data-report-figure style={{ border: '1px solid #e2e8f0', borderRadius: 8, padding: '8px 10px', background: '#fff' }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'baseline', gap: 6 }}>
        <span style={{ fontSize: 10, fontWeight: 800, color: '#0f172a' }}>{row.label}</span>
        <span style={{ fontSize: 8, fontWeight: 900, color: t.color, background: t.bg, borderRadius: 4, padding: '1px 5px', whiteSpace: 'nowrap' }}>{t.label}</span>
      </div>
      <div style={{ display: 'flex', alignItems: 'baseline', gap: 8, margin: '2px 0 0' }}>
        <span style={{ fontSize: row.note ? 13 : 16, fontWeight: 900, color: row.note ? '#b91c1c' : color }}>{row.note || value(row.last, row.unit)}</span>
        <span style={{ fontSize: 8.5, color: '#64748b' }}>{row.deltaYear !== null ? `${delta(row.deltaYear, row.unit)} vs 12 m` : row.deltaPrev !== null ? `${delta(row.deltaPrev, row.unit)} vs anterior` : ''}</span>
      </div>
      {vals.length < 2 ? <p style={{ fontSize: 9, color: '#94a3b8', margin: '8px 0' }}>{row.note ? 'Sin lectura con EBITDA negativo.' : 'Sin cortes suficientes para tendencia.'}</p> : (
        <svg viewBox={`0 0 ${W} ${H}`} style={{ width: '100%', height: H, display: 'block' }}>
          {[lo + (hi - lo) * 0.15, (lo + hi) / 2, hi - (hi - lo) * 0.15].map((v, i) => (
            <g key={i}>
              <line x1={left} x2={W - right} y1={y(v)} y2={y(v)} stroke="#eef2f7" />
              <text x={left - 4} y={y(v) + 3} textAnchor="end" fontSize={8} fill="#94a3b8">{value(v, row.unit)}</text>
            </g>
          ))}
          {row.unit !== 'x' && lo < 0 && hi > 0 && <line x1={left} x2={W - right} y1={y(0)} y2={y(0)} stroke="#94a3b8" strokeDasharray="3 3" />}
          <path d={area} fill={color} opacity={0.08} />
          <path d={d} fill="none" stroke={color} strokeWidth={2.2} strokeLinejoin="round" strokeLinecap="round" />
          {pts.map((p, i) => p.value === null || !Number.isFinite(p.value) ? null : <circle key={i} cx={x(i)} cy={y(p.value)} r={i === pts.length - 1 ? 3.6 : 2} fill={color} />)}
          <text x={x(0)} y={H - 5} textAnchor="start" fontSize={8.5} fill="#64748b">{periodLabel(pts[0].period)}</text>
          <text x={x(pts.length - 1)} y={H - 5} textAnchor="end" fontSize={8.5} fill="#64748b">{periodLabel(pts[pts.length - 1].period)}</text>
        </svg>
      )}
    </div>
  );
}

// Ventas totales del estado de resultados: el renglón «Total ingresos» si existe; si no, la suma de los renglones de
// ingreso positivos (intereses, comisiones cobradas, otros ingresos), sin totales, márgenes ni resultados.
// La métrica «revenue» de la app suele tomar solo intereses y deja fuera comisiones u otros ingresos.
const norm = (t: string) => t.toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/\s+/g, ' ').trim();
export function totalSales(s: FinancialStatement_DB): number | null {
  const lines = (s.rawLineItems || []).filter(l => l.statementType === 'estado_resultados' && Number.isFinite(l.value));
  const total = lines.find(l => /^(total (de )?(ingresos|ventas)|(ingresos|ventas) totales)\b/.test(norm(l.name)));
  if (total && total.value > 0) return total.value;
  const income = lines.filter(l => l.value > 0 && /(ingreso|cobrad|ventas?\b|rentas?\b)/.test(norm(l.name)) && !/(total|resultado|margen|utilidad|egreso|perdida|neto|bruta)/.test(norm(l.name)) && l.role !== 'total' && l.role !== 'subtotal');
  if (income.length) return income.reduce((sum, l) => sum + l.value, 0);
  return getMetric(s, 'revenue');
}

const INCOME_COLORS = { ventas: '#0018e6', financiero: '#7c3aed', operacion: '#f59e0b', otros: '#cbd5e1', utilidad: '#16a34a' };
const INCOME_LABELS: Record<keyof typeof INCOME_COLORS, string> = { ventas: 'Ventas totales', financiero: 'Gasto financiero', operacion: 'Gastos de operación', otros: 'Estimaciones, impuestos y otros', utilidad: 'Utilidad neta' };

// Estado de resultados por corte, como % de las ventas: a la izquierda las ventas (100%), a la derecha en qué se van
// y lo que queda de utilidad. Si hay pérdida, la barra de gastos rebasa a la de ventas.
function IncomeStructureChart({ cuts }: { cuts: FinancialStatement_DB[] }) {
  const data = cuts.map(s => {
    const revenue = totalSales(s);
    const fin = Math.max(0, getMetric(s, 'interestExpense') ?? 0);
    const opex = Math.max(0, getMetric(s, 'adminSellingOperatingExpenses') ?? 0);
    const net = getMetric(s, 'netIncome');
    if (revenue === null || revenue <= 0 || net === null) return { period: s.periodDate.slice(0, 7), revenue, net, parts: null as null | { k: keyof typeof INCOME_COLORS; v: number }[] };
    const others = Math.max(0, revenue - fin - opex - net);
    const parts: { k: keyof typeof INCOME_COLORS; v: number }[] = [
      { k: 'financiero', v: fin / revenue }, { k: 'operacion', v: opex / revenue }, { k: 'otros', v: others / revenue },
      ...(net > 0 ? [{ k: 'utilidad' as const, v: net / revenue }] : []),
    ];
    return { period: s.periodDate.slice(0, 7), revenue, net, parts };
  });
  const maxShare = Math.max(1, ...data.map(d => d.parts ? d.parts.reduce((sum, p) => sum + p.v, 0) : 1));
  const W = 700, H = 250, top = 22, bottom = 46, left = 8, groupW = (W - left * 2) / Math.max(1, data.length), barW = Math.min(48, groupW / 3);
  const y = (share: number) => (share / maxShare) * (H - top - bottom);
  const base = H - bottom;
  return (
    <section data-report-figure style={{ border: '1px solid #e2e8f0', borderRadius: 10, padding: '12px 14px', margin: '0 0 14px', background: '#fff' }}>
      <h4 style={{ fontSize: 12, fontWeight: 800, margin: '0 0 2px', color: '#0f172a' }}>Estado de resultados por corte</h4>
      <p style={{ fontSize: 9, color: '#64748b', margin: '0 0 6px' }}>Por corte: <b>Ventas totales</b> (100%) y <b>a dónde se van</b>, como % de las ventas acumuladas del ejercicio. Si la barra derecha rebasa a las ventas, hubo pérdida.</p>
      <svg viewBox={`0 0 ${W} ${H}`} style={{ width: '100%', height: H, display: 'block' }}>
        <line x1={left} x2={W - left} y1={base} y2={base} stroke="#cbd5e1" />
        {maxShare > 1 && <line x1={left} x2={W - left} y1={base - y(1)} y2={base - y(1)} stroke="#94a3b8" strokeDasharray="3 3" />}
        {data.map((d, i) => {
          const gx = left + i * groupW + (groupW - barW * 2 - 6) / 2;
          const rx = gx + barW + 6;
          let acc = 0;
          const total = d.parts ? d.parts.reduce((sum, p) => sum + p.v, 0) : 0;
          return (
            <g key={d.period}>
              {d.parts ? <>
                <rect x={gx} y={base - y(1)} width={barW} height={y(1)} fill={INCOME_COLORS.ventas} />
                <text x={gx + barW / 2} y={base - y(1) / 2 + 3} textAnchor="middle" fontSize={8} fontWeight={700} fill="#ffffff">{money(d.revenue)}</text>
                {d.parts.map(part => {
                  const h = y(part.v); const yy = base - acc - h; acc += h;
                  if (h <= 0.5) return null;
                  const dark = part.k !== 'otros' && part.k !== 'operacion';
                  return (
                    <g key={part.k}>
                      <rect x={rx} y={yy} width={barW} height={h} fill={INCOME_COLORS[part.k]} />
                      {h >= 13 && <text x={rx + barW / 2} y={yy + h / 2 + 3} textAnchor="middle" fontSize={8} fontWeight={700} fill={dark ? '#ffffff' : '#334155'}>{fmt2(part.v * 100)}%</text>}
                    </g>
                  );
                })}
                <text x={gx + barW + 3} y={base - y(Math.max(1, total)) - 6} textAnchor="middle" fontSize={8.5} fontWeight={700} fill={d.net !== null && d.net < 0 ? '#b91c1c' : '#0f172a'}>
                  {d.net !== null && d.net < 0 ? `Pérdida ${money(d.net)}` : `Utilidad ${money(d.net)}`}
                </text>
              </> : <text x={gx + barW + 3} y={base - 6} textAnchor="middle" fontSize={8} fill="#94a3b8">Sin dato</text>}
              <text x={gx + barW / 2} y={base + 11} textAnchor="middle" fontSize={7.5} fill="#64748b">Ventas</text>
              <text x={rx + barW / 2} y={base + 11} textAnchor="middle" fontSize={7.5} fill="#64748b">Destino</text>

              <text x={gx + barW + 3} y={base + 26} textAnchor="middle" fontSize={9.5} fontWeight={700} fill="#334155">{periodLabel(d.period)}</text>
            </g>
          );
        })}
      </svg>
      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 14, fontSize: 9, color: '#334155', marginTop: 4 }}>
        {(Object.keys(INCOME_COLORS) as (keyof typeof INCOME_COLORS)[]).map(k => <span key={k}><span style={{ display: 'inline-block', width: 9, height: 9, background: INCOME_COLORS[k], marginRight: 4, verticalAlign: 'middle' }} />{INCOME_LABELS[k]}</span>)}
      </div>
    </section>
  );
}

// Indicadores que siempre se muestran (tabla y gráficas), en este orden.
const FOCUS_KEYS: { key: string; label?: string }[] = [
  { key: 'leverage' }, { key: 'capitalization', label: 'Capitalización (ICAP)' }, { key: 'ifnb_net_margin' },
  { key: 'revenue_annual', label: 'Ventas totales (anualizadas)' }, { key: 'debt_ebitda' }, { key: 'dscr' },
];

export type FinancialView = 'ambos' | 'graficas' | 'analisis';

export default function FinancialInsightsSection({ statements, view = 'ambos' }: { statements: FinancialStatement_DB[]; view?: FinancialView }) {
  const sorted = useMemo(() => [...statements].sort((a, b) => a.periodDate.localeCompare(b.periodDate)), [statements]);
  const recent = sorted.slice(-13);
  const latest = sorted.at(-1);

  const rows = useMemo<Row[]>(() => {
    if (!latest) return [];
    // Ventas anualizadas: los ingresos del corte son acumulados del ejercicio (mismo criterio que ROA/ROE).
    const annualRevenue = (s: FinancialStatement_DB) => { const r = totalSales(s); return r === null ? null : r * 12 / incomeSpan(s, sorted).months; };
    const byStatement = recent.map(s => ({ period: s.periodDate.slice(0, 7), ratios: new Map(standardRatios(s, sorted).map(r => [r.key, r])), revenue: annualRevenue(s) }));
    const latestRatios = new Map(standardRatios(latest, sorted).map(r => [r.key, r]));
    const lastPeriod = latest.periodDate.slice(0, 7);
    const yearAgoPeriod = `${Number(lastPeriod.slice(0, 4)) - 1}${lastPeriod.slice(4)}`;
    return FOCUS_KEYS.map(({ key, label }) => {
      const isRevenue = key === 'revenue_annual';
      const ratio = latestRatios.get(key);
      const unit: Unit = isRevenue ? 'money' : MULTIPLE_KEYS.has(key) ? 'x' : 'pct';
      // Deuda/EBITDA con EBITDA negativo no tiene lectura: esos cortes quedan fuera de la gráfica.
      const usable = (v: number | null) => key === 'debt_ebitda' && v !== null && v < 0 ? null : v;
      const points = byStatement.map(s => ({ period: s.period, value: usable(isRevenue ? s.revenue : s.ratios.get(key)?.value ?? null) }));
      const last = isRevenue ? annualRevenue(latest) : ratio?.value ?? null;
      const prev = points.length > 1 ? points[points.length - 2].value : null;
      const yearAgo = points.find(p => p.period === yearAgoPeriod)?.value ?? null;
      const deltaPrev = change(last, prev, unit);
      const deltaYear = change(last, yearAgo, unit);
      const higherIsBetter = !LOWER_IS_BETTER.has(key);
      // Deuda/EBITDA con EBITDA negativo no se puede leer como «más alto = peor»: sin comparativo.
      const meaningless = key === 'debt_ebitda' && [last, prev, yearAgo].some(v => v !== null && v < 0);
      const score = meaningless ? 0 : Math.max(magnitude(deltaPrev, prev, unit), magnitude(deltaYear, yearAgo, unit));
      const main = meaningless ? null : deltaYear ?? deltaPrev;
      const trend: Row['trend'] = main === null ? 'sin_dato' : score < 0.4 ? 'estable' : (main > 0) === higherIsBetter ? 'mejora' : 'deterioro';
      const note = key === 'debt_ebitda' && last !== null && last < 0 ? 'EBITDA negativo' : undefined;
      return { note, key, label: label || ratio?.label || key, unit, higherIsBetter, formula: ratio?.formula || 'Ventas totales acumuladas × 12 / meses del ejercicio', points, last, prev, yearAgo, deltaPrev, deltaYear, score, trend };
    });
  }, [latest, recent, sorted]);

  if (!latest) return <p style={{ fontSize: 11, color: '#64748b' }}>Sin estados financieros cargados.</p>;

  const lastPeriod = latest.periodDate.slice(0, 7);
  const prevStatement = sorted.at(-2);
  const yearAgo = sorted.find(s => s.periodDate.slice(0, 7) === `${Number(lastPeriod.slice(0, 4)) - 1}${lastPeriod.slice(4)}`);


  const th: React.CSSProperties = { background: '#0018e6', color: '#fff', padding: '7px 6px', fontSize: 8.5, fontWeight: 800, textTransform: 'uppercase', letterSpacing: '0.03em', textAlign: 'center' };
  const td: React.CSSProperties = { padding: '6px 6px', fontSize: 9, borderBottom: '1px solid #e2e8f0', textAlign: 'center', verticalAlign: 'middle' };

  return (
    <>
      <p style={{ fontSize: 10, color: '#64748b', margin: '0 0 12px' }}>
        Último corte: <b style={{ color: '#0f172a' }}>{periodLabel(lastPeriod)}</b>
        {prevStatement ? ` · comparado con ${periodLabel(prevStatement.periodDate.slice(0, 7))}` : ''}
        {yearAgo ? ` y con ${periodLabel(yearAgo.periodDate.slice(0, 7))} (12 meses)` : ' · sin corte de hace 12 meses'}.
        Flujos (ROA, ROE, Deuda/EBITDA, costo y rendimiento) anualizados.
      </p>


      {view !== 'analisis' && (
        <>
          <BalanceStructureChart cuts={sorted.slice(-6)} />
          {rows.length > 0 && (
            <>
              <h4 style={{ fontSize: 12, fontWeight: 800, margin: '4px 0 6px', color: '#0f172a' }}>Indicadores en el tiempo</h4>
              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10, margin: '0 0 16px' }}>
                {rows.map(r => <IndicatorChart key={r.key} row={r} />)}
              </div>
            </>
          )}
        </>
      )}


      {view !== 'graficas' && (
        <>
      <h4 style={{ fontSize: 12, fontWeight: 800, margin: '0 0 6px', color: '#0f172a' }}>Indicadores clave</h4>
      <table style={{ width: '100%', borderCollapse: 'collapse', tableLayout: 'fixed', margin: '0 0 18px' }}>
        <thead>
          <tr>
            <th style={{ ...th, textAlign: 'left', width: '27%' }}>Indicador</th>
            <th style={th}>{periodLabel(lastPeriod)}</th>
            <th style={th}>vs {prevStatement ? periodLabel(prevStatement.periodDate.slice(0, 7)) : 'anterior'}</th>
            <th style={th}>vs 12 meses</th>
            <th style={{ ...th, width: 84 }}>Señal</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((r, i) => {
            const t = TREND_STYLE[r.trend];
            const tone = (d: number | null) => d === null || magnitude(d, null, r.unit) < 0.4 ? '#475569' : (d > 0) === r.higherIsBetter ? '#15803d' : '#b91c1c';
            return (
              <tr key={r.key} style={{ background: i % 2 ? '#f8fafc' : '#ffffff' }}>
                <td style={{ ...td, textAlign: 'left' }}>
                  <div style={{ fontWeight: 800, color: '#0f172a' }}>{r.label}</div>
                  <div style={{ fontSize: 7, color: '#94a3b8' }}>{r.higherIsBetter ? 'Más alto es mejor' : 'Más bajo es mejor'}</div>
                </td>
                <td style={{ ...td, fontWeight: 900, color: r.note ? '#b91c1c' : '#0f172a' }}>{r.note || value(r.last, r.unit)}</td>
                <td style={{ ...td, fontWeight: 700, color: tone(r.deltaPrev) }}>{delta(r.deltaPrev, r.unit)}</td>
                <td style={{ ...td, fontWeight: 700, color: tone(r.deltaYear) }}>{delta(r.deltaYear, r.unit)}</td>
                <td style={td}><span style={{ fontSize: 8, fontWeight: 900, color: t.color, background: t.bg, borderRadius: 4, padding: '2px 5px', whiteSpace: 'nowrap', display: 'inline-block' }}>{t.label}</span></td>
              </tr>
            );
          })}
        </tbody>
      </table>

        </>
      )}

      <IncomeStructureChart cuts={sorted.slice(-6)} />
    </>
  );
}
