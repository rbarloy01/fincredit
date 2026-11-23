import React, { useMemo } from 'react';
import { ResponsiveContainer, BarChart, Bar, XAxis, YAxis, CartesianGrid, Tooltip, Cell, LabelList } from 'recharts';
import type { StandardLoan } from '../../lib/loanTapeAnalytics';
import { aforoRowTape, type AforoResult } from '../../lib/aforo';
import { pledgedPortfolioProfile, priorDefaultLabel, type ProfileSlice } from '../../lib/aforoProfile';
import { pledgeStart, type PledgeEntry } from '../../lib/aforoPledgeBook';

interface Props { result: AforoResult; cutoff: string; historyRows: StandardLoan[]; book?: PledgeEntry[] }

const money = (v: number) => v.toLocaleString('es-MX', { style: 'currency', currency: 'MXN', maximumFractionDigits: 0 });
const compact = (v: number) => (Math.abs(v) >= 1e6 ? `$${(v / 1e6).toFixed(2)} M` : Math.abs(v) >= 1e3 ? `$${(v / 1e3).toFixed(2)} k` : `$${v.toFixed(2)}`);
const pct = (v: number | null) => (v === null ? 'Sin dato' : `${(v * 100).toFixed(2)}%`);
const mo = (v: number | null) => (v === null ? 'Sin dato' : `${v.toFixed(2)} meses`);
const card = 'bg-white border border-slate-200 rounded-2xl p-4';
const title = 'text-xs font-black text-slate-700 uppercase tracking-widest';
const th = 'px-3 py-1.5 font-bold whitespace-nowrap';
const td = 'px-3 py-1.5 whitespace-nowrap tabular-nums';
const INK = '#475569', GRID = '#e2e8f0', MAIN = '#4f46e5', NODATA = '#cbd5e1';
// Atraso: una sola tonalidad de claro (al corriente) a oscuro (más días).
const DPD_RAMP = ['#c7d2fe', '#a5b4fc', '#818cf8', '#6366f1', '#4338ca', '#312e81'];

const SliceTooltip = ({ active, payload }: any) => {
  if (!active || !payload?.length) return null;
  const d: ProfileSlice = payload[0].payload;
  return <div className="rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs shadow-sm">
    <p className="font-bold text-slate-800">{d.label}</p>
    <p className="tabular-nums text-slate-600">{money(d.collateral)} · {pct(d.pct)}</p>
    <p className="tabular-nums text-slate-500">{d.count} crédito{d.count === 1 ? '' : 's'}</p>
  </div>;
};

// Barras verticales (categorías ordenadas: atraso, vencimiento, tasa).
function ColumnChart({ data, colors, height = 210 }: { data: ProfileSlice[]; colors?: (d: ProfileSlice, i: number) => string; height?: number }) {
  return <ResponsiveContainer width="100%" height={height}>
    <BarChart data={data} margin={{ top: 18, right: 8, left: 0, bottom: 0 }} barCategoryGap="18%">
      <CartesianGrid vertical={false} stroke={GRID} />
      <XAxis dataKey="label" tick={{ fontSize: 10, fill: INK }} tickLine={false} axisLine={{ stroke: GRID }} interval={0} />
      <YAxis tickFormatter={compact} tick={{ fontSize: 10, fill: INK }} tickLine={false} axisLine={false} width={64} />
      <Tooltip content={<SliceTooltip />} cursor={{ fill: '#f1f5f9' }} />
      <Bar dataKey="collateral" radius={[4, 4, 0, 0]} isAnimationActive={false}>
        {data.map((d, i) => <Cell key={d.label} fill={d.label === 'Sin dato' ? NODATA : colors ? colors(d, i) : MAIN} />)}
        <LabelList dataKey="pct" position="top" formatter={(v: number) => (v >= 0.005 ? `${(v * 100).toFixed(2)}%` : '')} style={{ fontSize: 10, fill: INK }} />
      </Bar>
    </BarChart>
  </ResponsiveContainer>;
}

// Barras horizontales (rankings: estados, clientes, actas).
function RankChart({ data, labelWidth = 150 }: { data: ProfileSlice[]; labelWidth?: number }) {
  const height = Math.max(120, data.length * 30 + 20);
  return <ResponsiveContainer width="100%" height={height}>
    <BarChart data={data} layout="vertical" margin={{ top: 0, right: 56, left: 0, bottom: 0 }} barCategoryGap="22%">
      <CartesianGrid horizontal={false} stroke={GRID} />
      <XAxis type="number" tickFormatter={compact} tick={{ fontSize: 10, fill: INK }} tickLine={false} axisLine={false} />
      <YAxis type="category" dataKey="label" width={labelWidth} tick={{ fontSize: 10, fill: INK }} tickLine={false} axisLine={false}
        tickFormatter={(v: string) => { const max = Math.floor(labelWidth / 5.6); return v.length > max ? `${v.slice(0, max - 1)}…` : v; }} />
      <Tooltip content={<SliceTooltip />} cursor={{ fill: '#f1f5f9' }} />
      <Bar dataKey="collateral" radius={[0, 4, 4, 0]} isAnimationActive={false}>
        {data.map(d => <Cell key={d.label} fill={d.label === 'Sin dato' ? NODATA : MAIN} />)}
        <LabelList dataKey="pct" position="right" formatter={(v: number) => `${(v * 100).toFixed(2)}%`} style={{ fontSize: 10, fill: INK }} />
      </Bar>
    </BarChart>
  </ResponsiveContainer>;
}

function AforoPledgedProfile({ result, cutoff, historyRows, book = [] }: Props) {
  const p = useMemo(() => {
    const trancheOf = new Map(book.map(e => [String(e.loanId ?? ''), `${pledgeStart(e)} · ${e.tranche || 'Prenda'}`]));
    const loans = result.rows.flatMap(row => {
      const tape = aforoRowTape(row);
      return tape && row.status !== 'no_aparece' ? [{ row: tape, collateral: row.collateral, tranche: trancheOf.get(String(tape.loan_id ?? '')) }] : [];
    });
    return pledgedPortfolioProfile(loans, cutoff, historyRows);
  }, [result, cutoff, historyRows, book]);
  if (!p.loans) return null;
  const prior = [...p.prior.loans, ...p.prior.clients];
  const buckets: ProfileSlice[] = p.buckets.map(b => ({ label: b.label === '0 días (al corriente)' ? 'Al corriente' : b.label, collateral: b.collateral, count: b.count, pct: b.pct }));
  const states: ProfileSlice[] = p.byState.map(s => ({ label: s.name, collateral: s.collateral, count: s.count, pct: s.pct }));
  const current = p.buckets[0]?.pct ?? 0;

  return <div className="space-y-3">
    <p className={title}>Perfil de la cartera en garantía · {p.loans} créditos · {money(p.collateral)}</p>
    <div className="grid grid-cols-2 lg:grid-cols-5 gap-3">
      {[
        { k: 'Al corriente', v: pct(current), d: `${p.buckets[0]?.count ?? 0} créditos con 0 días de atraso` },
        { k: 'Tasa ponderada', v: pct(p.rate.weighted), d: `Promedio simple ${pct(p.rate.simple)}` },
        { k: 'Plazo promedio', v: mo(p.term.avgMonths), d: 'Plazo original, promedio simple' },
        { k: 'Plazo ponderado', v: mo(p.term.weightedMonths), d: `Remanente ponderado ${mo(p.term.weightedRemainingMonths)}` },
        { k: 'Mora previa', v: `${p.prior.loans.length} · ${p.prior.clients.length}`, d: 'créditos · clientes con más de 30 días antes' },
      ].map(t => <div key={t.k} className="border border-slate-200 rounded-xl p-3 bg-white">
        <p className="text-[10px] font-black uppercase tracking-wider text-slate-500">{t.k}</p>
        <p className="text-lg font-black text-slate-900 mt-0.5 tabular-nums">{t.v}</p>
        <p className="text-[11px] font-semibold text-slate-400 mt-0.5">{t.d}</p>
      </div>)}
    </div>

    <div className="grid grid-cols-1 xl:grid-cols-2 gap-3">
      <div className={card}>
        <p className={title}>Buckets de atraso</p>
        <p className="mb-2 text-[11px] text-slate-500">Colateral por días de atraso al {cutoff}; más oscuro = más atraso.</p>
        <ColumnChart data={buckets} colors={(_, i) => DPD_RAMP[Math.min(i, DPD_RAMP.length - 1)]} />
      </div>
      <div className={card}>
        <p className={title}>Ubicación por estado</p>
        <p className="mb-2 text-[11px] text-slate-500">Colateral por estado del acreditado{p.stateCoverage < 1 ? ` · ${pct(1 - p.stateCoverage)} sin estado en el tape` : ''}.</p>
        <RankChart data={states} labelWidth={130} />
      </div>
      <div className={card}>
        <p className={title}>Vencimientos</p>
        <p className="mb-2 text-[11px] text-slate-500">Colateral por año de vencimiento del crédito.</p>
        <ColumnChart data={p.maturities} />
      </div>
      <div className={card}>
        <p className={title}>Distribución de tasa</p>
        <p className="mb-2 text-[11px] text-slate-500">Colateral por rango de tasa anual del crédito.</p>
        <ColumnChart data={p.rateBands.filter(b => b.count > 0)} />
      </div>
      <div className={card}>
        <p className={title}>Concentración · 10 clientes principales</p>
        <p className="mb-2 text-[11px] text-slate-500">{pct(p.topClients.reduce((s, c) => s + c.pct, 0))} del colateral en los 10 clientes con más saldo prendado.</p>
        <RankChart data={p.topClients} labelWidth={170} />
      </div>
      {p.tranches.length > 0 && <div className={card}>
        <p className={title}>Colateral por acta de prenda</p>
        <p className="mb-2 text-[11px] text-slate-500">Saldo prendado al {cutoff} de los créditos de cada contrato o ampliación.</p>
        <RankChart data={p.tranches.map(t => ({ ...t, label: t.label.split(' · ').slice(1).join(' · ') || t.label }))} labelWidth={190} />
      </div>}
    </div>

    <div className={card}>
      <p className={`${title} mb-2`}>Antecedentes de mora (&gt; 30 días en tapes anteriores)</p>
      {!p.prior.cutsChecked.length ? <p className="text-xs text-slate-500">Sin dato: no hay loan tapes anteriores a {cutoff}.</p>
        : !prior.length ? <p className="text-xs text-emerald-700 font-semibold">Ningún crédito prendado ni sus clientes tuvieron más de 30 días de atraso en {p.prior.cutsChecked.length} cortes anteriores.</p>
        : <div className="max-h-64 overflow-auto"><table className="w-full text-xs">
          <thead className="sticky top-0 bg-white text-slate-500"><tr><th className={`${th} text-left`}>Crédito prendado</th><th className={`${th} text-left`}>Cliente</th><th className={`${th} text-left`}>Antecedente</th><th className={`${th} text-left`}>Peor atraso</th><th className={`${th} text-left`}>Corte</th></tr></thead>
          <tbody>{prior.map((x, i) => <tr key={i} className="border-t border-slate-100">
            <td className={`${td} font-mono font-bold`}>{x.loanId}</td>
            <td className="px-3 py-1.5 max-w-[260px] truncate" title={x.client}>{x.client}</td>
            <td className={td}>{x.scope === 'cliente' ? `Otro crédito del cliente${x.otherLoanId ? ` (${x.otherLoanId})` : ''}` : 'El mismo crédito'}</td>
            <td className={`${td} font-semibold ${x.maxDpd > 90 ? 'text-rose-700' : 'text-amber-700'}`}>{priorDefaultLabel(x.maxDpd)}</td>
            <td className={td}>{x.cutoff}</td>
          </tr>)}</tbody>
        </table><p className="mt-2 text-[11px] text-slate-500">{p.prior.cutsChecked.length} cortes revisados ({p.prior.cutsChecked[0]} a {p.prior.cutsChecked.at(-1)}).</p></div>}
    </div>
  </div>;
}

export default React.memo(AforoPledgedProfile);
