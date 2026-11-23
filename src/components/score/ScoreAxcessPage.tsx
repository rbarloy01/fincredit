import React, { useEffect, useMemo, useState } from 'react';
import { ResponsiveContainer, LineChart, Line, XAxis, YAxis, CartesianGrid, Tooltip, Legend, ReferenceLine } from 'recharts';
import { Gauge, Search, ShieldAlert, TrendingUp, TrendingDown, Minus, Save, X, Pencil } from 'lucide-react';
import { db, type Client, type Covenant_DB, type FinancialStatement_DB, type InstitutionalLiability_DB } from '../../db/index';
import type { Session } from '../../services/auth';
import { loadTapePortfolio } from '../../lib/tapePortfolio';
import type { TapePortfolio } from '../../lib/tapePortfolioCache';
import { loadLiabilityHistory, type LiabilitySnapshot } from '../../lib/liabilityHistory';
import { transactionDispositionsKey } from '../../lib/crmTransactionLinks';
import { effectivePaymentHistory } from '../../lib/capitalPayments';
import type { FacilityDisposition } from '../../lib/facilityLife';
import {
  RUBROS, SCORE_INDICATORS, SCORE_VETOS, SCORE_MANUAL_KEY, STAGE_LABELS, emptyManualStore, formatIndicator, scoreDrivers, scoreLifeline,
  type CutScore, type ScoreManualStore, type Rubro,
} from '../../lib/scoreAxcess';

const RUBRO_COLORS: Record<Rubro, string> = { Financiero: '#4f46e5', Regulatorio: '#0891b2', Mgmt: '#059669', Transaccional: '#d97706' };
const MES = ['ene', 'feb', 'mar', 'abr', 'may', 'jun', 'jul', 'ago', 'sep', 'oct', 'nov', 'dic'];
const short = (d: string) => `${MES[Number(d.slice(5, 7)) - 1]}-${d.slice(2, 4)}`;
const fold = (v: string) => v.toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '');
const s2 = (v: number | null | undefined) => (v === null || v === undefined ? 'NR' : v.toFixed(2));
const scoreTone = (v: number | null) => (v === null ? 'text-slate-400' : v >= 7 ? 'text-emerald-700' : v >= 5 ? 'text-amber-700' : 'text-rose-700');
const scoreFill = (v: number | null) => (v === null ? 'bg-slate-100 text-slate-500' : v >= 7 ? 'bg-emerald-50 text-emerald-700' : v >= 5 ? 'bg-amber-50 text-amber-700' : 'bg-rose-50 text-rose-700');

interface Loaded {
  statements: FinancialStatement_DB[]; covenants: Covenant_DB[]; liabilities: InstitutionalLiability_DB[];
  tape: TapePortfolio; snapshots: LiabilitySnapshot[]; firstDisposition: string | null; manual: ScoreManualStore; dispositions: Record<string, FacilityDisposition[]>;
}

export default function ScoreAxcessPage({ session }: { session?: Session }) {
  const [clients, setClients] = useState<Client[]>([]);
  const [clientId, setClientId] = useState('');
  const [query, setQuery] = useState('');
  const [open, setOpen] = useState(false);
  const [data, setData] = useState<Loaded | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [selectedCut, setSelectedCut] = useState<string>('');
  const [editing, setEditing] = useState<{ kind: 'value' | 'veto' | 'adjust'; id: string } | null>(null);
  const [draft, setDraft] = useState<{ month: string; value: string; note: string; status: 'pasa' | 'no_pasa'; notches: string }>({ month: '', value: '', note: '', status: 'pasa', notches: '0' });
  const [msg, setMsg] = useState('');

  useEffect(() => {
    db.getClients().then(list => {
      setClients(list);
      const active = list.filter(c => (c as any).status !== 'dormant' && (c as any).status !== 'cerrado');
      if (!clientId && (active[0] || list[0])) setClientId((active[0] || list[0]).id);
    }).catch(e => setError(e?.message || String(e)));
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  const client = clients.find(c => c.id === clientId) || null;
  useEffect(() => {
    if (!clientId) return;
    let alive = true;
    setLoading(true); setError(''); setData(null); setSelectedCut('');
    Promise.all([
      db.getStatements(clientId), db.getCovenants(clientId), db.getInstitutionalLiabilities(clientId).catch(() => []),
      loadTapePortfolio(clientId).catch(() => ({} as TapePortfolio)), loadLiabilityHistory(clientId).catch(() => ({ snapshots: [] })),
      db.getClientSetting<Record<string, FacilityDisposition[]>>(clientId, transactionDispositionsKey(clientId), {}).catch(() => ({})),
      db.getTransactions(clientId).catch(() => []),
      db.getClientSetting<ScoreManualStore>(clientId, SCORE_MANUAL_KEY, emptyManualStore()).catch(() => emptyManualStore()),
    ]).then(([statements, covenants, liabilities, tape, history, dispositions, transactions, manual]) => {
      if (!alive) return;
      const dates = [...(Object.values(dispositions || {}).flat() as Array<{ date?: string } | null>).map(d => d?.date || ''), ...transactions.map(t => t.signedAt || t.date || '')].filter(d => /^\d{4}-\d{2}-\d{2}/.test(d)).sort();
      setData({ statements, covenants, liabilities, tape, snapshots: history.snapshots, firstDisposition: dates[0] || null, manual: { ...emptyManualStore(), ...manual }, dispositions: dispositions || {} });
    }).catch(e => alive && setError(e?.message || String(e))).finally(() => alive && setLoading(false));
    return () => { alive = false; };
  }, [clientId]);

  const life = useMemo<CutScore[]>(() => (data ? scoreLifeline({
    statements: data.statements, tapePortfolio: data.tape, covenants: data.covenants, paymentHistory: effectivePaymentHistory(client?.paymentHistory || [], data.dispositions),
    firstDisposition: data.firstDisposition, liabilitySnapshots: data.snapshots, currentLiabilities: data.liabilities, manual: data.manual,
  }) : []), [data, client]);
  const latestRated = [...life].reverse().find(c => c.total !== null) || life.at(-1) || null;
  const cut = life.find(c => c.cutoff === selectedCut) || latestRated;
  const cutIdx = cut ? life.indexOf(cut) : -1;
  const prevRated = cutIdx > 0 ? [...life.slice(0, cutIdx)].reverse().find(c => c.total !== null) || null : null;

  const matches = useMemo(() => {
    const q = fold(query.trim());
    return clients.filter(c => !q || fold(c.name || '').includes(q)).sort((a, b) => (a.name || '').localeCompare(b.name || '')).slice(0, 12);
  }, [clients, query]);
  const pick = (id: string) => { setClientId(id); setQuery(''); setOpen(false); };

  const chartData = life.map(c => ({ corte: short(c.cutoff), cutoff: c.cutoff, Total: c.total, ...Object.fromEntries(c.rubros.map(r => [r.rubro, r.score])) }));

  const save = async (next: ScoreManualStore, note: string) => {
    if (!clientId || !data) return;
    await db.setClientSetting(clientId, SCORE_MANUAL_KEY, next);
    setData({ ...data, manual: next });
    setEditing(null); setMsg(note);
  };
  const stamp = () => ({ by: session?.userName || session?.userEmail || '', at: new Date().toISOString() });
  const startEdit = (kind: 'value' | 'veto' | 'adjust', id: string) => {
    setEditing({ kind, id }); setMsg('');
    setDraft({ month: (cut?.month || new Date().toISOString().slice(0, 7)), value: '', note: '', status: 'pasa', notches: '0' });
  };
  const commit = async () => {
    if (!data || !editing) return;
    if (!/^\d{4}-\d{2}$/.test(draft.month)) { setMsg('Indica el mes de vigencia (AAAA-MM).'); return; }
    const m = { ...data.manual, values: { ...data.manual.values }, vetos: { ...data.manual.vetos }, adjustments: [...data.manual.adjustments] };
    if (editing.kind === 'value') {
      const def = SCORE_INDICATORS.find(d => d.id === editing.id)!;
      const raw = draft.value.trim().replace(/[,%\s]/g, '');
      let value: number | null = raw === '' ? null : Number(raw);
      if (value !== null && !Number.isFinite(value)) { setMsg('Valor inválido.'); return; }
      if (value !== null && def.fmt === 'pct' && Math.abs(value) > 1.5) value = value / 100;   // "12" → 12%
      m.values[editing.id] = [...(m.values[editing.id] || []).filter(e => e.month !== draft.month), { month: draft.month, value, note: draft.note.trim() || undefined, ...stamp() }];
      await save(m, `✓ ${def.name}: ${value === null ? 'NR' : formatIndicator(def.fmt, value)} vigente desde ${draft.month}.`);
    } else if (editing.kind === 'veto') {
      m.vetos[editing.id] = [...(m.vetos[editing.id] || []).filter(e => e.month !== draft.month), { month: draft.month, status: draft.status, note: draft.note.trim() || undefined, ...stamp() }];
      await save(m, '✓ Veto actualizado.');
    } else {
      const n = Math.max(-2, Math.min(2, Math.round(Number(draft.notches) || 0)));
      if (!draft.note.trim()) { setMsg('El ajuste del comité requiere justificación.'); return; }
      m.adjustments.push({ month: draft.month, concept: 'Ajuste del comité', notches: n, justification: draft.note.trim(), ...stamp() });
      await save(m, `✓ Ajuste de ${n > 0 ? '+' : ''}${n} notch(es) desde ${draft.month}.`);
    }
  };

  const persp = cut?.perspective;
  const PerspIcon = persp === 'Positiva' ? TrendingUp : persp === 'Negativa' || persp === 'Observación negativa' ? TrendingDown : Minus;
  const input = 'h-9 w-full rounded-lg border border-slate-200 px-2 text-sm';

  return (
    <div className="mx-auto max-w-7xl px-4 py-8">
      <div className="mb-6 flex flex-wrap items-end justify-between gap-4">
        <div>
          <div className="mb-1 flex items-center gap-2 text-indigo-600"><Gauge className="h-5 w-5" /><span className="text-xs font-black uppercase tracking-widest">Score Axcess</span></div>
          <h1 className="text-3xl font-black tracking-tight text-slate-900">Score y línea de vida</h1>
          <p className="mt-1 max-w-2xl text-sm font-semibold text-slate-500">Metodología C&R: 4 rubros (1–10), pesos por etapa, calificación AAA(ax)–C(ax). Un corte por mes con estado financiero o loan tape; lo que falta es NR, nunca se inventa.</p>
        </div>
        <div className="relative w-full max-w-sm">
          <span className="mb-1 block text-[10px] font-black uppercase tracking-widest text-slate-400">Cliente</span>
          <div className="relative">
            <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
            <input
              value={open ? query : client?.name || ''}
              onFocus={() => { setOpen(true); setQuery(''); }}
              onBlur={() => window.setTimeout(() => setOpen(false), 150)}
              onChange={e => { setQuery(e.target.value); setOpen(true); }}
              onKeyDown={e => { if (e.key === 'Enter' && matches[0]) { e.preventDefault(); pick(matches[0].id); (e.target as HTMLInputElement).blur(); } }}
              placeholder="Buscar cliente..."
              className="h-11 w-full rounded-xl border border-slate-200 bg-white pl-9 pr-3 text-sm font-bold text-slate-700 outline-none focus:ring-2 focus:ring-indigo-300"
            />
          </div>
          {open && (
            <ul className="absolute z-20 mt-1 max-h-72 w-full overflow-auto rounded-xl border border-slate-200 bg-white py-1 shadow-lg">
              {matches.length ? matches.map(c => (
                <li key={c.id}><button type="button" onMouseDown={e => { e.preventDefault(); pick(c.id); }} className={`block w-full px-3 py-2 text-left text-sm font-semibold hover:bg-indigo-50 ${c.id === clientId ? 'text-indigo-700' : 'text-slate-700'}`}>{c.name}</button></li>
              )) : <li className="px-3 py-2 text-sm text-slate-400">Sin coincidencias</li>}
            </ul>
          )}
        </div>
      </div>

      {error && <p className="mb-4 rounded-xl bg-rose-50 px-4 py-3 text-sm font-semibold text-rose-700">{error}</p>}
      {loading && <p className="py-16 text-center text-sm text-slate-400">Calculando score…</p>}
      {!loading && data && !life.length && <p className="rounded-2xl border border-slate-200 bg-slate-50 py-16 text-center text-sm font-semibold text-slate-500">Este cliente no tiene estados financieros ni loan tapes: no hay cortes que calificar.</p>}

      {!loading && cut && (
        <>
          <div className="mb-6 grid gap-4 lg:grid-cols-[320px_1fr]">
            <div className="rounded-2xl border border-slate-200 bg-white p-5">
              <p className="text-[10px] font-black uppercase tracking-widest text-slate-400">Calificación al {cut.cutoff}</p>
              <p className={`mt-1 text-5xl font-black ${cut.vetoed ? 'text-rose-700' : scoreTone(cut.total)}`}>{cut.rating ? `${cut.rating}(ax)` : 'NR'}</p>
              <p className="mt-1 text-sm font-bold text-slate-600">Score {s2(cut.total)} / 10{cut.notches ? ` · ajuste ${cut.notches > 0 ? '+' : ''}${cut.notches} notch` : ''}</p>
              <p className="mt-2 flex items-center gap-1 text-sm font-bold text-slate-700"><PerspIcon className="h-4 w-4" />Perspectiva {persp}</p>
              <p className="mt-1 text-xs font-semibold text-slate-500">Etapa {cut.stage}: {STAGE_LABELS[cut.stage]}</p>
              <p className="mt-1 text-xs font-semibold text-slate-500">Peso con dato: {(cut.coverage * 100).toFixed(2)}% · fuentes: {[cut.sources.statement && 'EEFF', cut.sources.tape && 'loan tape'].filter(Boolean).join(' + ') || '—'}</p>
              {cut.preliminary && <p className="mt-3 rounded-lg bg-amber-50 px-3 py-2 text-xs font-bold text-amber-800">Preliminar: menos de la mitad del peso tiene dato. Captura Regulatorio, Mgmt y aforo para una calificación completa.</p>}
              {cut.vetoed && <p className="mt-3 rounded-lg bg-rose-50 px-3 py-2 text-xs font-bold text-rose-800">Vetada: {cut.vetos.filter(v => v.status === 'no_pasa').map(v => v.name).join(', ')}.</p>}
            </div>
            <div className="grid grid-cols-2 gap-3 xl:grid-cols-4">
              {cut.rubros.map(r => (
                <div key={r.rubro} className="rounded-2xl border border-slate-200 bg-white p-4">
                  <p className="text-[10px] font-black uppercase tracking-widest" style={{ color: RUBRO_COLORS[r.rubro] }}>{r.rubro}</p>
                  <p className={`mt-1 text-3xl font-black ${scoreTone(r.score)}`}>{s2(r.score)}</p>
                  <p className="text-[11px] font-semibold text-slate-500">Peso etapa {(r.stageWeight * 100).toFixed(2)}% → efectivo {(r.effectiveStageWeight * 100).toFixed(2)}%</p>
                  <div className="mt-2 h-1.5 rounded-full bg-slate-100"><div className="h-1.5 rounded-full bg-slate-400" style={{ width: `${(1 - r.nrWeight) * 100}%` }} /></div>
                  <p className="mt-1 text-[11px] font-semibold text-slate-400">{((1 - r.nrWeight) * 100).toFixed(2)}% del rubro con dato{r.nrWeight > 0.4 ? ' · NR (>40% sin dato)' : ''}</p>
                </div>
              ))}
            </div>
          </div>

          <div className="mb-6 rounded-2xl border border-slate-200 bg-white p-5">
            <p className="mb-1 text-xs font-black uppercase tracking-widest text-slate-700">Línea de vida del score</p>
            <p className="mb-3 text-xs text-slate-500">Score total y por rubro en cada corte. Da clic en un punto para ver ese corte. Los huecos son cortes sin dato suficiente (NR).</p>
            <ResponsiveContainer width="100%" height={300}>
              <LineChart data={chartData} margin={{ top: 8, right: 16, left: 0, bottom: 4 }} onClick={(e: any) => { const p = e?.activePayload?.[0]?.payload; if (p?.cutoff) setSelectedCut(p.cutoff); }}>
                <CartesianGrid strokeDasharray="3 3" vertical={false} />
                <XAxis dataKey="corte" fontSize={11} interval="preserveStartEnd" minTickGap={14} />
                <YAxis domain={[1, 10]} ticks={[1, 3, 5, 7, 9, 10]} fontSize={10} width={32} />
                <Tooltip formatter={(v: any, n: string) => [v === null || v === undefined ? 'NR' : Number(v).toFixed(2), n]} />
                <Legend wrapperStyle={{ fontSize: 11 }} />
                <ReferenceLine y={7} stroke="#10b981" strokeDasharray="4 4" />
                <ReferenceLine y={5} stroke="#f59e0b" strokeDasharray="4 4" />
                {RUBROS.map(r => <Line key={r} type="monotone" dataKey={r} stroke={RUBRO_COLORS[r]} strokeWidth={1.5} dot={{ r: 2 }} connectNulls={false} />)}
                <Line type="monotone" dataKey="Total" stroke="#0f172a" strokeWidth={3} dot={{ r: 4, cursor: 'pointer' }} connectNulls={false} />
              </LineChart>
            </ResponsiveContainer>
          </div>

          <div className="mb-6 grid gap-4 xl:grid-cols-[1fr_380px]">
            <div className="rounded-2xl border border-slate-200 bg-white p-5">
              <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
                <p className="text-xs font-black uppercase tracking-widest text-slate-700">Indicadores al {cut.cutoff}</p>
                {msg && <p className={`text-xs font-bold ${msg.startsWith('✓') ? 'text-emerald-700' : 'text-rose-600'}`}>{msg}</p>}
              </div>
              <div className="overflow-x-auto">
                <table className="w-full text-sm">
                  <thead><tr className="border-b border-slate-100 text-left text-[10px] font-black uppercase tracking-widest text-slate-400">
                    <th className="py-2">Indicador</th><th className="text-right">Valor</th><th className="text-right">Score</th><th className="text-right">Peso efectivo</th><th>Origen</th><th />
                  </tr></thead>
                  <tbody>
                    {RUBROS.map(rubro => (
                      <React.Fragment key={rubro}>
                        <tr><td colSpan={6} className="pt-3 text-[11px] font-black uppercase tracking-widest" style={{ color: RUBRO_COLORS[rubro] }}>{rubro}</td></tr>
                        {cut.indicators.filter(i => i.def.rubro === rubro).map(i => (
                          <React.Fragment key={i.def.id}>
                            <tr className="border-b border-slate-50 align-top">
                              <td className="py-1.5 pr-2"><p className="font-semibold text-slate-800">{i.def.name}</p><p className="text-[11px] text-slate-400">{i.def.formula}{i.note ? ` · ${i.note}` : ''}</p></td>
                              <td className="whitespace-nowrap text-right font-mono">{formatIndicator(i.def.fmt, i.value)}</td>
                              <td className="text-right"><span className={`rounded-md px-1.5 py-0.5 text-xs font-black ${scoreFill(i.score)}`}>{i.score === null ? 'NR' : i.score.toFixed(1)}</span></td>
                              <td className="text-right text-xs text-slate-500">{i.effectiveWeight ? `${(i.effectiveWeight * 100).toFixed(2)}%` : '—'}</td>
                              <td className="text-xs font-semibold text-slate-500">{i.origin === 'auto' ? 'Automático' : i.origin === 'manual' ? 'Captura' : 'NR'}</td>
                              <td><button onClick={() => startEdit('value', i.def.id)} title="Capturar valor" className="text-slate-300 hover:text-indigo-600"><Pencil className="h-3.5 w-3.5" /></button></td>
                            </tr>
                            {editing?.kind === 'value' && editing.id === i.def.id && (
                              <tr><td colSpan={6} className="bg-indigo-50/50 px-2 py-2">
                                <div className="flex flex-wrap items-end gap-2">
                                  <label className="text-[10px] font-black uppercase text-slate-500">Valor ({i.def.fmt === 'pct' ? '%' : i.def.fmt === 'bin' ? '1 sí / 0 no' : i.def.fmt})<input className={input} value={draft.value} onChange={e => setDraft({ ...draft, value: e.target.value })} placeholder="vacío = NR" /></label>
                                  <label className="text-[10px] font-black uppercase text-slate-500">Vigente desde<input type="month" className={input} value={draft.month} onChange={e => setDraft({ ...draft, month: e.target.value })} /></label>
                                  <label className="min-w-[200px] flex-1 text-[10px] font-black uppercase text-slate-500">Fuente / nota<input className={input} value={draft.note} onChange={e => setDraft({ ...draft, note: e.target.value })} placeholder={i.def.source} /></label>
                                  <button onClick={commit} className="flex h-9 items-center gap-1 rounded-lg bg-slate-900 px-3 text-xs font-black text-white"><Save className="h-3.5 w-3.5" />Guardar</button>
                                  <button onClick={() => setEditing(null)} className="h-9 px-2 text-slate-400"><X className="h-4 w-4" /></button>
                                </div>
                                <p className="mt-1 text-[11px] text-slate-500">Anclas: 10 = {formatIndicator(i.def.fmt, i.def.a10)} · 1 = {formatIndicator(i.def.fmt, i.def.a1)}. La captura manda sobre el cálculo automático desde ese mes.</p>
                              </td></tr>
                            )}
                          </React.Fragment>
                        ))}
                      </React.Fragment>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>

            <div className="space-y-4">
              <div className="rounded-2xl border border-slate-200 bg-white p-5">
                <p className="mb-2 flex items-center gap-1.5 text-xs font-black uppercase tracking-widest text-slate-700"><ShieldAlert className="h-3.5 w-3.5 text-rose-600" />Vetos</p>
                <ul className="space-y-1.5">
                  {cut.vetos.map(v => (
                    <li key={v.id} className="text-sm">
                      <div className="flex items-center justify-between gap-2">
                        <span className="font-semibold text-slate-700">{v.name}</span>
                        <span className="flex items-center gap-1">
                          <span className={`rounded-md px-1.5 py-0.5 text-[11px] font-black ${v.status === 'pasa' ? 'bg-emerald-50 text-emerald-700' : v.status === 'no_pasa' ? 'bg-rose-50 text-rose-700' : 'bg-slate-100 text-slate-500'}`}>{v.status === 'pasa' ? 'Pasa' : v.status === 'no_pasa' ? 'No pasa' : 'Sin dato'}</span>
                          {v.origin === 'manual' && <button onClick={() => startEdit('veto', v.id)} className="text-slate-300 hover:text-indigo-600"><Pencil className="h-3.5 w-3.5" /></button>}
                        </span>
                      </div>
                      {v.note && <p className="text-[11px] text-slate-400">{v.note}</p>}
                      {editing?.kind === 'veto' && editing.id === v.id && (
                        <div className="mt-1 flex flex-wrap items-end gap-2 rounded-lg bg-indigo-50/50 p-2">
                          <select className={input} value={draft.status} onChange={e => setDraft({ ...draft, status: e.target.value as 'pasa' | 'no_pasa' })}><option value="pasa">Pasa</option><option value="no_pasa">No pasa</option></select>
                          <input type="month" className={input} value={draft.month} onChange={e => setDraft({ ...draft, month: e.target.value })} />
                          <input className={input} value={draft.note} onChange={e => setDraft({ ...draft, note: e.target.value })} placeholder="Resultado / fuente" />
                          <button onClick={commit} className="h-9 rounded-lg bg-slate-900 px-3 text-xs font-black text-white">Guardar</button>
                        </div>
                      )}
                    </li>
                  ))}
                </ul>
              </div>

              <div className="rounded-2xl border border-slate-200 bg-white p-5">
                <div className="mb-2 flex items-center justify-between">
                  <p className="text-xs font-black uppercase tracking-widest text-slate-700">Ajustes del comité (±2 notches)</p>
                  <button onClick={() => startEdit('adjust', 'new')} className="text-xs font-black text-indigo-600">Agregar</button>
                </div>
                {data!.manual.adjustments.length ? (
                  <ul className="space-y-1 text-xs text-slate-600">{data!.manual.adjustments.map((a, k) => <li key={k}><span className="font-black">{a.notches > 0 ? '+' : ''}{a.notches}</span> desde {a.month}: {a.justification}</li>)}</ul>
                ) : <p className="text-xs text-slate-400">Sin ajustes.</p>}
                {editing?.kind === 'adjust' && (
                  <div className="mt-2 flex flex-wrap items-end gap-2 rounded-lg bg-indigo-50/50 p-2">
                    <input type="number" min={-2} max={2} className={input} value={draft.notches} onChange={e => setDraft({ ...draft, notches: e.target.value })} />
                    <input type="month" className={input} value={draft.month} onChange={e => setDraft({ ...draft, month: e.target.value })} />
                    <input className={input} value={draft.note} onChange={e => setDraft({ ...draft, note: e.target.value })} placeholder="Justificación (obligatoria)" />
                    <button onClick={commit} className="h-9 rounded-lg bg-slate-900 px-3 text-xs font-black text-white">Guardar</button>
                  </div>
                )}
              </div>
            </div>
          </div>

          <div className="rounded-2xl border border-slate-200 bg-white p-5">
            <p className="mb-3 text-xs font-black uppercase tracking-widest text-slate-700">Cortes</p>
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead><tr className="border-b border-slate-100 text-left text-[10px] font-black uppercase tracking-widest text-slate-400">
                  <th className="py-2">Corte</th><th>Calificación</th><th className="text-right">Score</th>{RUBROS.map(r => <th key={r} className="text-right">{r}</th>)}<th>Perspectiva</th><th>Qué lo movió</th>
                </tr></thead>
                <tbody>
                  {[...life].reverse().map(c => {
                    const i = life.indexOf(c);
                    const prev = [...life.slice(0, i)].reverse().find(p => p.total !== null) || null;
                    const drivers = scoreDrivers(prev, c);
                    return (
                      <tr key={c.cutoff} onClick={() => setSelectedCut(c.cutoff)} className={`cursor-pointer border-b border-slate-50 hover:bg-slate-50 ${c.cutoff === cut.cutoff ? 'bg-indigo-50/60' : ''}`}>
                        <td className="py-1.5 font-semibold text-slate-700">{c.cutoff}<span className="ml-1 text-[10px] text-slate-400">{[c.sources.statement && 'EEFF', c.sources.tape && 'LT'].filter(Boolean).join('+')}</span></td>
                        <td className={`font-black ${c.vetoed ? 'text-rose-700' : scoreTone(c.total)}`}>{c.rating ? `${c.rating}(ax)` : 'NR'}{c.preliminary && c.rating ? <span className="ml-1 text-[10px] font-bold text-amber-600">prelim.</span> : null}</td>
                        <td className="text-right font-mono">{s2(c.total)}</td>
                        {c.rubros.map(r => <td key={r.rubro} className={`text-right font-mono ${scoreTone(r.score)}`}>{s2(r.score)}</td>)}
                        <td className="text-xs text-slate-600">{c.perspective}</td>
                        <td className="text-xs text-slate-500">{drivers.map(d => `${d.name} ${d.delta >= 0 ? '+' : ''}${d.delta.toFixed(2)}`).join(' · ') || (prev ? '—' : '')}</td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
            {prevRated && cut.total !== null && <p className="mt-2 text-xs text-slate-500">Contra el corte calificado anterior ({prevRated.cutoff}): {(cut.total - (prevRated.total as number) >= 0 ? '+' : '')}{(cut.total - (prevRated.total as number)).toFixed(2)} puntos.</p>}
          </div>
        </>
      )}
      <p className="mt-6 text-[11px] text-slate-400">Calificación interna; no es una calificación de agencia autorizada por la CNBV. Anclas, pesos y vetos: metodología Score Axcess aprobada por C&R (vetos: {SCORE_VETOS.length}).</p>
    </div>
  );
}
