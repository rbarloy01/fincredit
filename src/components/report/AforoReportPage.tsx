import React, { useEffect, useMemo, useState } from 'react';
import { ComposedChart, Bar, Line, XAxis, YAxis, CartesianGrid, Cell, LabelList } from 'recharts';
import type { Client, Covenant_DB } from '../../db/index';
import { aforoHeadroom, aforoRequirementLabel, aforoRowTape, defaultAforoTerms, loadAforo, parseRequiredRatio, type AforoCut, type AforoResult, type AforoStore } from '../../lib/aforo';
import { computeAforoForPeriod } from '../../lib/aforoPeriodRules';
import { withLiveDebt } from '../../lib/aforoDebt';
import type { FacilityDisposition } from '../../lib/facilityLife';
import { db } from '../../db/index';
import { aforoCovenantForFacility } from '../../lib/aforoFacilities';
import { aforoObservedRatio, hasEvaluatedAforo } from '../../lib/aforoMonitoring';
import { monthLabel } from '../../lib/aforoTimeline';
import { pledgedPortfolioProfile } from '../../lib/aforoProfile';

// Página «Aforo» del reporte de monitoreo: indicadores del último corte, evolución mensual contra el límite exigido,
// detalle por corte, criterios de elegibilidad y perfil corto de la cartera en garantía. Usa los cortes guardados en
// la pestaña Aforo (con su cartera); sin cortes, solo los valores registrados en el historial. Nunca inventa cifras.

interface Props {
  client: Client;
  covenants: Covenant_DB[];
  transactionId: string;
  facilityName: string;
  monitoringPeriod: string;              // YYYY-MM: último mes del reporte
  history: Client['aforoHistory'];       // historial ya acotado a la facility
  includeDetails: boolean;
  mode: 'interno' | 'externo' | string;
  onReady?: (ready: boolean) => void;
}

const BLUE = '#0018E6', INK = '#0f172a', MUTED = '#64748b', GRID = '#e2e8f0', OK = '#0f9f6e', BAD = '#e11d48', NODATA = '#cbd5e1';
const money = (v: number | null | undefined) => (v === null || v === undefined ? '—' : v.toLocaleString('es-MX', { style: 'currency', currency: 'MXN', maximumFractionDigits: 0 }));
const compact = (v: number) => (Math.abs(v) >= 1e6 ? `$${(v / 1e6).toFixed(2)} M` : money(v));
const xS = (v: number | null | undefined) => (v === null || v === undefined ? 'N/D' : `${v.toFixed(2)}x`);
const pct = (v: number) => `${(v * 100).toFixed(2)}%`;
const statusText = (r: AforoResult) => r.status === 'cumple' ? 'Cumple' : r.status === 'incumple' ? `Incumple${r.breachLevel ? ` · nivel ${r.breachLevel}` : ''}` : r.status === 'pausado' ? 'Sin monitoreo' : r.status === 'no_aplica' ? 'No aplica' : 'Sin dato';
const statusColor = (s: string) => (s === 'cumple' ? OK : s === 'incumple' ? BAD : MUTED);

const th: React.CSSProperties = { backgroundColor: BLUE, color: '#fff', padding: '7px 8px', fontSize: 8.5, fontWeight: 900, textTransform: 'uppercase', letterSpacing: '0.03em', textAlign: 'right', whiteSpace: 'nowrap' };
const td: React.CSSProperties = { padding: '7px 8px', fontSize: 9.5, borderBottom: `1px solid ${GRID}`, textAlign: 'right', whiteSpace: 'nowrap', fontVariantNumeric: 'tabular-nums' };
const kicker: React.CSSProperties = { fontSize: 8, fontWeight: 900, color: '#94a3b8', letterSpacing: '0.12em', textTransform: 'uppercase', marginBottom: 4 };
const title: React.CSSProperties = { fontSize: 12, fontWeight: 900, color: '#0070c9', letterSpacing: '0.06em', textTransform: 'uppercase', marginBottom: 10 };

function Tile({ label, value, note, tone }: { label: string; value: string; note?: string; tone?: string }) {
  return <div style={{ flex: 1, minWidth: 0, border: `1px solid ${GRID}`, borderRadius: 10, padding: '10px 12px', background: '#fff' }}>
    <div style={{ fontSize: 7.5, fontWeight: 900, color: MUTED, letterSpacing: '0.1em', textTransform: 'uppercase' }}>{label}</div>
    <div style={{ fontSize: 18, fontWeight: 900, color: tone || INK, marginTop: 3, fontVariantNumeric: 'tabular-nums' }}>{value}</div>
    {note && <div style={{ fontSize: 8.5, color: MUTED, marginTop: 2 }}>{note}</div>}
  </div>;
}

export default function AforoReportPage({ client, covenants, transactionId, facilityName, monitoringPeriod, history, includeDetails, mode, onReady }: Props) {
  const [store, setStore] = useState<AforoStore | null>(null);
  // La deuda de cada corte se toma de las disposiciones y pagos vigentes (aforoDebt D4), igual que en la pestaña Aforo.
  const [dispositions, setDispositions] = useState<FacilityDisposition[] | null>(null);
  useEffect(() => {
    let active = true;
    if (!transactionId) return;
    void db.getClientSetting<Record<string, FacilityDisposition[]>>(client.id, `finmonitor_transaction_dispositions_${client.id}`, {})
      .then(map => { if (active) setDispositions(map?.[transactionId] || []); }).catch(() => { if (active) setDispositions([]); });
    return () => { active = false; };
  }, [client.id, transactionId]);
  useEffect(() => {
    let active = true;
    onReady?.(false);
    loadAforo(client.id).then(s => { if (active) setStore(s); }).catch(() => { if (active) setStore({ terms: {}, cuts: [] }); }).finally(() => { if (active) onReady?.(true); });
    return () => { active = false; };
  }, [client.id]); // eslint-disable-line react-hooks/exhaustive-deps

  const covenant = aforoCovenantForFacility(covenants, client.id, transactionId);
  const evaluated = useMemo(() => {
    if (!store || !transactionId) return [] as Array<{ cut: AforoCut; result: AforoResult }>;
    const terms = { ...defaultAforoTerms(), ...store.terms[transactionId], requiredOperator: covenant?.operator || 'gte', requiredRatio: covenant?.operator === 'none' ? null : parseRequiredRatio(covenant?.threshold || '') };
    const book = store.books?.[transactionId];
    return store.cuts
      .filter(c => c.transactionId === transactionId && c.cutoff.slice(0, 7) <= monitoringPeriod && c.tapeSnapshot)
      .sort((a, b) => a.cutoff.localeCompare(b.cutoff))
      .slice(-12)
      .map(saved => { const cut = withLiveDebt(saved, dispositions); return { cut, result: computeAforoForPeriod(cut.pledged && book ? { ...cut, pledged: book } : cut, terms, [], covenant, cut.covenantGate) }; });
  }, [store, transactionId, covenant, monitoringPeriod, dispositions]);

  const last = evaluated.at(-1);
  const fallback = useMemo(() => history.filter(h => hasEvaluatedAforo(h) && h.month.slice(0, 7) <= monitoringPeriod).sort((a, b) => a.month.localeCompare(b.month)).slice(-12), [history, monitoringPeriod]);
  const chartData = evaluated.length
    ? evaluated.map(({ cut, result }) => ({ name: monthLabel(cut.cutoff.slice(0, 7)), aforo: result.ratio, exigido: result.required, status: result.status }))
    : fallback.map(h => ({ name: monthLabel(h.month.slice(0, 7)), aforo: aforoObservedRatio(h), exigido: null as number | null, status: h.status === 'good' ? 'cumple' : h.status === 'bad' ? 'incumple' : 'sin_dato' }));
  const yMax = Math.max(1.6, ...chartData.flatMap(d => [d.aforo ?? 0, d.exigido ?? 0])) * 1.15;

  if (!store) return <p style={{ fontSize: 10, color: MUTED }}>Cargando aforo…</p>;
  if (!chartData.length) return <p style={{ fontSize: 10, lineHeight: 1.5, margin: '12px 0 18px' }}>Sin aforos evaluados para {facilityName || 'la facility'} hasta {monthLabel(monitoringPeriod)}.</p>;

  const r = last?.result;
  const head = r ? aforoHeadroom(r) : null;
  const profile = r ? pledgedPortfolioProfile(r.rows.flatMap(row => { const t = aforoRowTape(row); return t && row.status !== 'no_aparece' ? [{ row: t, collateral: row.collateral }] : []; }), last!.cut.cutoff) : null;
  const checks = r?.eligibilityChecks || [];

  return <div>
    {r && last && <>
      <div style={kicker}>Último corte · {monthLabel(last.cut.cutoff.slice(0, 7))} · {facilityName}</div>
      <div style={{ display: 'flex', gap: 8, marginBottom: 14 }}>
        <Tile label="Aforo" value={xS(r.ratio)} note={`Exigido ${aforoRequirementLabel(r)}${r.tier?.strict != null ? ` (nivel ${r.tier.applied})` : ''}`} tone={statusColor(r.status)} />
        <Tile label="Holgura" value={head?.ratio == null ? 'N/D' : `${head.ratio >= 0 ? '+' : ''}${head.ratio.toFixed(2)}x`} note={head?.collateral == null ? undefined : `${head.collateral >= 0 ? '+' : ''}${compact(head.collateral)} de colateral`} tone={statusColor(r.status)} />
        <Tile label="Colateral elegible" value={compact(r.totals.eligible)} note={`${r.rows.filter(x => x.status === 'elegible').length} créditos prendados`} />
        <Tile label="Deuda" value={compact(last.cut.debtBalance)} note={last.cut.debtSource === 'disposiciones' ? 'Disposiciones − pagos de capital' : 'Capturada'} />
      </div>
    </>}

    <div style={title}>Evolución mensual · aforo vs. exigido</div>
    <ComposedChart width={700} height={210} data={chartData} margin={{ top: 18, right: 12, left: 0, bottom: 0 }} barCategoryGap="28%">
      <CartesianGrid vertical={false} stroke={GRID} />
      <XAxis dataKey="name" tick={{ fontSize: 9, fill: '#334155' }} tickLine={false} axisLine={{ stroke: GRID }} />
      <YAxis domain={[0, Number(yMax.toFixed(2))]} tickFormatter={(v: number) => `${v.toFixed(2)}x`} tick={{ fontSize: 8.5, fill: '#94a3b8' }} tickLine={false} axisLine={false} width={44} />
      <Bar dataKey="aforo" radius={[4, 4, 0, 0]} isAnimationActive={false}>
        {chartData.map((d, i) => <Cell key={i} fill={d.aforo == null ? NODATA : d.status === 'incumple' ? BAD : d.status === 'cumple' ? OK : '#64748b'} />)}
        <LabelList dataKey="aforo" position="top" formatter={(v: number) => (v == null ? '' : `${v.toFixed(2)}x`)} style={{ fontSize: 9, fontWeight: 800, fill: INK }} />
      </Bar>
      {chartData.some(d => d.exigido != null) && <Line type="stepAfter" dataKey="exigido" stroke="#0f172a" strokeWidth={2} strokeDasharray="5 4" dot={false} isAnimationActive={false} />}
    </ComposedChart>
    <div style={{ display: 'flex', gap: 14, fontSize: 8.5, color: MUTED, margin: '4px 0 14px 44px' }}>
      <span><span style={{ display: 'inline-block', width: 9, height: 9, background: OK, borderRadius: 2, marginRight: 4 }} />Cumple</span>
      <span><span style={{ display: 'inline-block', width: 9, height: 9, background: BAD, borderRadius: 2, marginRight: 4 }} />Incumple</span>
      {chartData.some(d => d.exigido != null) && <span><span style={{ display: 'inline-block', width: 14, borderTop: '2px dashed #0f172a', marginRight: 4, verticalAlign: 'middle' }} />Aforo exigido en el corte</span>}
    </div>

    {evaluated.length > 0 && <table style={{ width: '100%', borderCollapse: 'collapse', marginBottom: 14 }}>
      <thead><tr>
        <th style={{ ...th, textAlign: 'left' }}>Corte</th><th style={th}>Créditos</th><th style={th}>Colateral elegible</th><th style={th}>Deuda</th>
        <th style={th}>Aforo</th><th style={th}>Exigido</th><th style={th}>Holgura</th><th style={{ ...th, textAlign: 'center' }}>Estatus</th>
      </tr></thead>
      <tbody>{[...evaluated].reverse().map(({ cut, result }) => {
        const h = aforoHeadroom(result);
        return <tr key={cut.id}>
          <td style={{ ...td, textAlign: 'left', fontWeight: 800 }}>{monthLabel(cut.cutoff.slice(0, 7))}</td>
          <td style={td}>{result.rows.filter(x => x.status === 'elegible').length}</td>
          <td style={td}>{money(result.totals.eligible)}</td>
          <td style={td}>{money(cut.debtBalance)}</td>
          <td style={{ ...td, fontWeight: 900 }}>{xS(result.ratio)}</td>
          <td style={td}>{aforoRequirementLabel(result)}</td>
          <td style={{ ...td, color: statusColor(result.status) }}>{h.ratio == null ? 'N/D' : `${h.ratio >= 0 ? '+' : ''}${h.ratio.toFixed(2)}x`}</td>
          <td style={{ ...td, textAlign: 'center' }}><span style={{ display: 'inline-block', minWidth: 64, padding: '3px 8px', borderRadius: 6, fontSize: 8.5, fontWeight: 900, color: statusColor(result.status), background: result.status === 'cumple' ? '#ecfdf5' : result.status === 'incumple' ? '#fff1f2' : '#f1f5f9' }}>{statusText(result)}</span></td>
        </tr>;
      })}</tbody>
    </table>}

    {r && (checks.length > 0 || profile) && <div style={{ display: 'flex', gap: 12, alignItems: 'flex-start' }}>
      {checks.length > 0 && <div style={{ flex: 1.2, minWidth: 0 }}>
        <div style={title}>Criterios de elegibilidad · {monthLabel(last!.cut.cutoff.slice(0, 7))}</div>
        <table style={{ width: '100%', borderCollapse: 'collapse' }}><tbody>{checks.map(c => <tr key={c.id}>
          <td style={{ ...td, textAlign: 'left', whiteSpace: 'normal' }}><b>{c.label}</b><div style={{ fontSize: 8.5, color: MUTED }}>Límite {c.limit}{mode === 'interno' ? ` · ${c.observed}` : ''}</div></td>
          <td style={{ ...td, width: 70, textAlign: 'center' }}><span style={{ fontSize: 8.5, fontWeight: 900, color: c.unknown ? MUTED : c.ok ? OK : BAD }}>{c.unknown ? 'Sin dato' : c.ok ? 'Cumple' : 'No cumple'}</span></td>
        </tr>)}</tbody></table>
      </div>}
      {profile && profile.loans > 0 && <div style={{ flex: 1, minWidth: 0 }}>
        <div style={title}>Cartera en garantía</div>
        <table style={{ width: '100%', borderCollapse: 'collapse' }}><tbody>
          <tr><td style={{ ...td, textAlign: 'left' }}>Al corriente</td><td style={td}>{pct(profile.buckets[0]?.pct ?? 0)}</td></tr>
          <tr><td style={{ ...td, textAlign: 'left' }}>Tasa ponderada</td><td style={td}>{profile.rate.weighted == null ? 'Sin dato' : pct(profile.rate.weighted)}</td></tr>
          <tr><td style={{ ...td, textAlign: 'left' }}>Plazo remanente ponderado</td><td style={td}>{profile.term.weightedRemainingMonths == null ? 'Sin dato' : `${profile.term.weightedRemainingMonths.toFixed(2)} meses`}</td></tr>
          {profile.byState.slice(0, 3).map(s => <tr key={s.name}><td style={{ ...td, textAlign: 'left' }}>{s.name}</td><td style={td}>{pct(s.pct)}</td></tr>)}
        </tbody></table>
      </div>}
    </div>}

    {includeDetails && r && <p style={{ fontSize: 8.5, color: MUTED, marginTop: 12 }}>Aforo = colateral elegible ÷ deuda de la facility. El colateral es la cartera prendada a cada fecha (contrato de prenda y ampliaciones), cruzada contra el loan tape del corte; la deuda sale de las disposiciones menos los pagos de capital.</p>}
  </div>;
}
