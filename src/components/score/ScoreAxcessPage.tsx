import React, { useEffect, useMemo, useState } from 'react';
import { ResponsiveContainer, LineChart, Line, XAxis, YAxis, CartesianGrid, Tooltip, ReferenceArea, ReferenceLine } from 'recharts';
import { Gauge, Search, ShieldAlert, TrendingUp, TrendingDown, Minus, Save, X, Pencil, ChevronDown, RotateCcw, FlaskConical } from 'lucide-react';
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
  simulateCut, upgradeFactors, indicatorScore, ratingFor,
  type CutScore, type ScoreManualStore, type Rubro, type ScoreIndicatorDef, type ScoreInputs,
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
  const [sim, setSim] = useState<Record<string, number>>({});           // valores simulados del corte elegido (no se guardan)
  const [openRubros, setOpenRubros] = useState<Record<string, boolean>>({ Financiero: true });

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

  const inputs = useMemo<ScoreInputs | null>(() => (data ? {
    statements: data.statements, tapePortfolio: data.tape, covenants: data.covenants, paymentHistory: effectivePaymentHistory(client?.paymentHistory || [], data.dispositions),
    firstDisposition: data.firstDisposition, liabilitySnapshots: data.snapshots, currentLiabilities: data.liabilities, manual: data.manual,
  } : null), [data, client]);
  const life = useMemo<CutScore[]>(() => (inputs ? scoreLifeline(inputs) : []), [inputs]);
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

  // Corte mostrado: el real o, si hay simulación, el recalculado con los valores hipotéticos (mismo cálculo).
  const simCount = Object.keys(sim).length;
  const shown = useMemo(() => (cut && inputs && simCount ? { ...simulateCut(cut.cutoff, inputs, sim), perspective: cut.perspective } as CutScore : cut), [cut, inputs, sim, simCount]);
  useEffect(() => { setSim({}); }, [selectedCut, clientId]);
  const backTotal = useMemo(() => {
    if (!cut) return null;
    const months = (a: string, b: string) => (Number(b.slice(0, 4)) - Number(a.slice(0, 4))) * 12 + Number(b.slice(5, 7)) - Number(a.slice(5, 7));
    return [...life.slice(0, cutIdx)].reverse().find(p => p.total !== null && months(p.cutoff, cut.cutoff) >= 5)?.total ?? null;
  }, [life, cut, cutIdx]);
  const persp: CutScore['perspective'] = !shown ? 'Sin historia' : shown.vetoed ? 'Observación negativa' : backTotal === null || shown.total === null ? 'Sin historia'
    : shown.total - backTotal >= 0.5 ? 'Positiva' : shown.total - backTotal <= -0.5 ? 'Negativa' : 'Estable';
  const PerspIcon = persp === 'Positiva' ? TrendingUp : persp === 'Negativa' || persp === 'Observación negativa' ? TrendingDown : Minus;
  const ups = shown ? upgradeFactors(shown) : [];
  const drivers = cut ? scoreDrivers(prevRated, cut) : [];
  const input = 'h-9 w-full rounded-lg border border-slate-200 px-2 text-sm';
  const chartPoints = life.map((c, i) => ({ corte: short(c.cutoff), cutoff: c.cutoff, Total: i === cutIdx && simCount ? shown?.total ?? null : c.total, Real: i === cutIdx && simCount ? c.total : null }));

  // Slider orientado al score: a la derecha siempre mejora (en "menos es mejor" la derecha es un valor más bajo).
  const domain = (d: ScoreIndicatorDef, v: number | null): [number, number] => {
    const lo = Math.min(d.a1, d.a10), hi = Math.max(d.a1, d.a10), pad = (hi - lo) * 0.4 || 1;
    let a = lo - pad, b = hi + pad;
    if (v !== null && Number.isFinite(v)) { a = Math.min(a, v); b = Math.max(b, v); }
    if (d.fmt === 'pct' && lo >= 0) a = Math.max(a, 0);
    return [a, b];
  };
  const lowerBetter = (d: ScoreIndicatorDef) => d.a10 < d.a1;
  const toPos = (d: ScoreIndicatorDef, v: number, a: number, b: number) => { const vv = Number.isFinite(v) ? Math.min(b, Math.max(a, v)) : (v > 0 ? b : a); const t = (vv - a) / (b - a); return Math.round((lowerBetter(d) ? 1 - t : t) * 1000); };
  const fromPos = (d: ScoreIndicatorDef, p: number, a: number, b: number) => { const t = p / 1000; return lowerBetter(d) ? b - t * (b - a) : a + t * (b - a); };
  const marker = (d: ScoreIndicatorDef, v: number | null) => { const sc = indicatorScore(d, v); return sc === null ? null : ((sc - 1) / 9) * 100; };

  return (
    <div className="mx-auto max-w-7xl px-4 py-8">
      <div className="mb-6 flex flex-wrap items-end justify-between gap-4">
        <div>
          <div className="mb-1 flex items-center gap-2 text-indigo-600"><Gauge className="h-5 w-5" /><span className="text-xs font-black uppercase tracking-widest">Score Axcess</span></div>
          <h1 className="text-3xl font-black tracking-tight text-slate-900">{client?.name || 'Score'}</h1>
          <p className="mt-1 max-w-2xl text-sm font-semibold text-slate-500">Mueve cualquier indicador para simular: la calificación, los rubros y la línea de vida se recalculan al instante. La simulación no se guarda; para registrar un dato usa el lápiz.</p>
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

      {!loading && cut && shown && (
        <>
          {/* Banda superior: instrumento de calificación + línea de vida */}
          <div className="mb-6 grid gap-4 lg:grid-cols-[320px_1fr]">
            <div className="flex flex-col gap-3 rounded-2xl border border-slate-200 bg-white p-5" aria-live="polite">
              <p className="text-[10px] font-black uppercase tracking-widest text-slate-400">Calificación al {cut.cutoff} · {[cut.sources.statement && 'EEFF', cut.sources.tape && 'loan tape'].filter(Boolean).join(' + ') || '—'}</p>
              <p className={`text-5xl font-black tracking-tight ${shown.vetoed ? 'text-rose-700' : scoreTone(shown.total)}`}>{shown.rating ? `${shown.rating}(ax)` : 'NR'}</p>
              <div className="flex flex-wrap items-center gap-2">
                <span className="font-mono text-sm font-bold text-slate-700">{shown.total === null ? 'Sin score: falta dato' : `Score ${shown.total.toFixed(2)} / 10`}</span>
                <span className={`inline-flex items-center gap-1 rounded-full px-2.5 py-0.5 text-xs font-bold ${persp === 'Positiva' ? 'bg-emerald-50 text-emerald-700' : persp === 'Negativa' || persp === 'Observación negativa' ? 'bg-rose-50 text-rose-700' : 'bg-indigo-50 text-indigo-700'}`}><PerspIcon className="h-3.5 w-3.5" />{persp}</span>
                {shown.preliminary && <span className="rounded-full bg-amber-50 px-2.5 py-0.5 text-xs font-bold text-amber-700">Preliminar</span>}
              </div>
              <div className="flex h-3.5 overflow-hidden rounded-full bg-slate-100" title="Cuánto aporta cada rubro al score">
                {shown.total !== null && shown.rubros.filter(r => r.score !== null).map(r => <span key={r.rubro} style={{ width: `${((r.score as number) * r.effectiveStageWeight) * 10}%`, background: RUBRO_COLORS[r.rubro] }} />)}
              </div>
              <div className="grid grid-cols-2 gap-x-3 gap-y-1 text-xs text-slate-500">
                {shown.rubros.map(r => <span key={r.rubro}><i className="mr-1.5 inline-block h-2 w-2 rounded-sm align-middle" style={{ background: RUBRO_COLORS[r.rubro] }} />{r.rubro} <b className="font-mono text-slate-800">{s2(r.score)}</b> × {(r.effectiveStageWeight * 100).toFixed(0)}%</span>)}
              </div>
              <p className="text-xs text-slate-500">{(shown.coverage * 100).toFixed(2)}% del peso total tiene dato · Etapa {shown.stage}: {STAGE_LABELS[shown.stage]}</p>
              {shown.preliminary && <p className="rounded-lg bg-amber-50 px-3 py-2 text-xs font-semibold text-amber-800">Captura Regulatorio, Mgmt y aforo para una calificación completa.</p>}
              {shown.vetoed && <p className="rounded-lg bg-rose-50 px-3 py-2 text-xs font-bold text-rose-800">Vetada: {shown.vetos.filter(v => v.status === 'no_pasa').map(v => v.name).join(', ')}.</p>}
              {simCount > 0 && (
                <div className="flex items-center justify-between gap-2 rounded-lg bg-amber-50 px-3 py-2 text-xs font-semibold text-amber-800">
                  <span className="flex items-center gap-1"><FlaskConical className="h-3.5 w-3.5" />Simulando {simCount}: real {cut.rating ? `${cut.rating}(ax)` : 'NR'} {s2(cut.total)} → {shown.rating ? `${shown.rating}(ax)` : 'NR'} {s2(shown.total)}</span>
                  <button onClick={() => setSim({})} className="flex items-center gap-1 rounded-md border border-amber-200 bg-white px-2 py-1 font-bold text-amber-800 hover:border-amber-400"><RotateCcw className="h-3 w-3" />Volver a lo real</button>
                </div>
              )}
            </div>

            <div className="rounded-2xl border border-slate-200 bg-white p-5">
              <div className="mb-2 flex flex-wrap items-baseline justify-between gap-2">
                <p className="text-sm font-black text-slate-800">Línea de vida del score</p>
                <span className="text-[11px] font-semibold text-slate-400">Bandas: AA o mejor ≥ 8 · A ≥ 6 · BBB ≥ 4.5 · BB o menos · clic en un punto para verlo</span>
              </div>
              <ResponsiveContainer width="100%" height={250}>
                <LineChart data={chartPoints} margin={{ top: 8, right: 16, left: 0, bottom: 4 }} onClick={(e: any) => { const p = e?.activePayload?.[0]?.payload; if (p?.cutoff) setSelectedCut(p.cutoff); }}>
                  <ReferenceArea y1={8} y2={10} ifOverflow="hidden" {...({ fill: "#10b981", fillOpacity: 0.08, stroke: "none" } as any)} />
                  <ReferenceArea y1={6} y2={8} ifOverflow="hidden" {...({ fill: "#6366f1", fillOpacity: 0.06, stroke: "none" } as any)} />
                  <ReferenceArea y1={4.5} y2={6} ifOverflow="hidden" {...({ fill: "#f59e0b", fillOpacity: 0.08, stroke: "none" } as any)} />
                  <ReferenceArea y1={1} y2={4.5} ifOverflow="hidden" {...({ fill: "#ef4444", fillOpacity: 0.06, stroke: "none" } as any)} />
                  <CartesianGrid strokeDasharray="3 3" vertical={false} />
                  <XAxis dataKey="corte" fontSize={11} interval="preserveStartEnd" minTickGap={14} />
                  <YAxis domain={[1, 10]} ticks={[1, 3, 4.5, 6, 8, 10]} fontSize={10} width={34} />
                  <Tooltip formatter={(v: any, n: string) => [v === null || v === undefined ? 'NR' : `${Number(v).toFixed(2)} · ${ratingFor(Number(v))}(ax)`, n === 'Real' ? 'Real (antes de simular)' : 'Score']} />
                  {cut && <ReferenceLine x={short(cut.cutoff)} stroke="#6366f1" strokeDasharray="4 4" />}
                  <Line type="monotone" dataKey="Real" stroke="#94a3b8" strokeDasharray="3 3" dot={{ r: 5 }} isAnimationActive={false} />
                  <Line type="monotone" dataKey="Total" stroke="#0f172a" strokeWidth={2.5} dot={{ r: 4, cursor: 'pointer' }} activeDot={{ r: 7 }} connectNulls={false} isAnimationActive={false} />
                </LineChart>
              </ResponsiveContainer>
              <div className="mt-2 flex flex-wrap gap-1.5" role="group" aria-label="Elegir corte">
                {life.map(c => (
                  <button key={c.cutoff} onClick={() => setSelectedCut(c.cutoff)} aria-pressed={c.cutoff === cut.cutoff}
                    className={`rounded-lg border px-2 py-1 font-mono text-[11px] font-bold ${c.cutoff === cut.cutoff ? 'border-indigo-400 bg-indigo-50 text-indigo-700' : 'border-slate-200 text-slate-500 hover:border-indigo-300'}`}>
                    {short(c.cutoff)} · {c.rating ?? 'NR'}
                  </button>
                ))}
              </div>
            </div>
          </div>

          {msg && <p className={`mb-3 text-sm font-bold ${msg.startsWith('✓') ? 'text-emerald-700' : 'text-rose-600'}`}>{msg}</p>}

          <div className="mb-6 grid items-start gap-4 xl:grid-cols-[1fr_340px]">
            {/* Simulador por rubro */}
            <div className="flex flex-col gap-3">
              {shown.rubros.map(r => {
                const isOpen = openRubros[r.rubro] ?? false;
                return (
                  <div key={r.rubro} className="overflow-hidden rounded-2xl border border-slate-200 bg-white">
                    <button type="button" onClick={() => setOpenRubros(o => ({ ...o, [r.rubro]: !isOpen }))} aria-expanded={isOpen}
                      className="grid w-full grid-cols-[1fr_auto_auto_auto] items-center gap-3 px-5 py-3.5 text-left hover:bg-slate-50">
                      <span className="flex items-center gap-2 text-base font-black text-slate-800"><i className="inline-block h-2.5 w-2.5 rounded-sm" style={{ background: RUBRO_COLORS[r.rubro] }} />{r.rubro}</span>
                      <span className="text-right text-[11px] font-semibold text-slate-400">{((1 - r.nrWeight) * 100).toFixed(0)}% con dato<br />peso {(r.stageWeight * 100).toFixed(0)}% → {(r.effectiveStageWeight * 100).toFixed(0)}%</span>
                      <span className={`min-w-[64px] text-right text-2xl font-black ${scoreTone(r.score)}`}>{s2(r.score)}</span>
                      <ChevronDown className={`h-4 w-4 text-slate-400 transition-transform ${isOpen ? 'rotate-180' : ''}`} />
                    </button>
                    {isOpen && shown.indicators.filter(i => i.def.rubro === r.rubro).map(i => {
                      const realV = cut.indicators.find(x => x.def.id === i.def.id)?.value ?? null;
                      const [a, b] = domain(i.def, i.value ?? realV);
                      const simulated = i.def.id in sim;
                      return (
                        <div key={i.def.id} className="border-t border-slate-100">
                          <div className="grid grid-cols-1 items-center gap-3 px-5 py-2.5 md:grid-cols-[minmax(0,1.2fr)_minmax(0,1.6fr)_70px_24px]">
                            <div className="min-w-0">
                              <p className="font-semibold text-slate-800">{i.def.name}{simulated && <span className="ml-1.5 rounded-full bg-amber-50 px-1.5 py-0.5 text-[10px] font-bold text-amber-700">simulado</span>}</p>
                              <p className="text-[11px] text-slate-400">{i.def.formula}{i.note && i.note !== 'Simulación' ? ` · ${i.note}` : ''}</p>
                            </div>
                            <div className="min-w-0">
                              {i.value === null ? (
                                <div className="flex items-center justify-between gap-2">
                                  <span className="text-xs text-slate-400">{i.def.auto ? 'No sale de los datos de este corte' : 'Lo captura el analista'}</span>
                                  <button onClick={() => setSim(x => ({ ...x, [i.def.id]: i.def.fmt === 'bin' ? 1 : (i.def.a1 + i.def.a10) / 2 }))} className="rounded-lg border border-dashed border-slate-300 px-2 py-1 text-xs font-semibold text-slate-500 hover:border-indigo-400 hover:text-indigo-600">Simular un valor</button>
                                </div>
                              ) : (
                                <div className="flex flex-col gap-1">
                                  <div className="relative h-2 rounded-full" style={{ background: 'linear-gradient(90deg,#ef4444,#f59e0b 50%,#10b981)' }} aria-hidden="true">
                                    {simulated && realV !== null && <i className="absolute -top-1 h-4 w-1 -translate-x-0.5 rounded bg-slate-400/70" style={{ left: `${marker(i.def, realV)}%` }} />}
                                    <i className="absolute -top-1 h-4 w-1 -translate-x-0.5 rounded bg-slate-900" style={{ left: `${marker(i.def, i.value)}%` }} />
                                  </div>
                                  {i.def.fmt === 'bin' ? (
                                    <div className="flex gap-2 text-xs">{[1, 0].map(v => <button key={v} onClick={() => setSim(x => ({ ...x, [i.def.id]: v }))} className={`rounded-md border px-2 py-0.5 font-bold ${i.value === v ? 'border-indigo-400 bg-indigo-50 text-indigo-700' : 'border-slate-200 text-slate-500'}`}>{v ? 'Sí' : 'No'}</button>)}</div>
                                  ) : (
                                    <input type="range" min={0} max={1000} step={1} aria-label={`${i.def.name} (a la derecha mejora)`} className="w-full accent-indigo-600"
                                      value={toPos(i.def, i.value, a, b)} onChange={e => { const v = fromPos(i.def, Number(e.target.value), a, b); setSim(x => ({ ...x, [i.def.id]: v })); }} />
                                  )}
                                  <div className="flex justify-between text-[11px] text-slate-400"><span>1 = {formatIndicator(i.def.fmt, i.def.a1)}</span><span className="font-mono font-bold text-slate-700">{formatIndicator(i.def.fmt, i.value)}</span><span>10 = {formatIndicator(i.def.fmt, i.def.a10)}</span></div>
                                </div>
                              )}
                            </div>
                            <span className={`rounded-md px-2 py-1 text-center font-mono text-sm font-black ${scoreFill(i.score)}`}>{i.score === null ? 'NR' : i.score.toFixed(1)}</span>
                            <button onClick={() => startEdit('value', i.def.id)} title="Capturar el dato real (se guarda)" className="text-slate-300 hover:text-indigo-600"><Pencil className="h-3.5 w-3.5" /></button>
                          </div>
                          {editing?.kind === 'value' && editing.id === i.def.id && (
                            <div className="border-t border-indigo-100 bg-indigo-50/50 px-5 py-2.5">
                              <div className="flex flex-wrap items-end gap-2">
                                <label className="text-[10px] font-black uppercase text-slate-500">Valor real ({i.def.fmt === 'pct' ? '%' : i.def.fmt === 'bin' ? '1 sí / 0 no' : i.def.fmt})<input className={input} value={draft.value} onChange={e => setDraft({ ...draft, value: e.target.value })} placeholder="vacío = NR" /></label>
                                <label className="text-[10px] font-black uppercase text-slate-500">Vigente desde<input type="month" className={input} value={draft.month} onChange={e => setDraft({ ...draft, month: e.target.value })} /></label>
                                <label className="min-w-[200px] flex-1 text-[10px] font-black uppercase text-slate-500">Fuente / nota<input className={input} value={draft.note} onChange={e => setDraft({ ...draft, note: e.target.value })} placeholder={i.def.source} /></label>
                                <button onClick={commit} className="flex h-9 items-center gap-1 rounded-lg bg-slate-900 px-3 text-xs font-black text-white"><Save className="h-3.5 w-3.5" />Guardar</button>
                                <button onClick={() => setEditing(null)} className="h-9 px-2 text-slate-400"><X className="h-4 w-4" /></button>
                              </div>
                              <p className="mt-1 text-[11px] text-slate-500">La captura se guarda y manda sobre el cálculo automático desde ese mes.</p>
                            </div>
                          )}
                        </div>
                      );
                    })}
                  </div>
                );
              })}
            </div>

            {/* Lateral: subir de escalón, qué lo movió, vetos y ajustes */}
            <aside className="flex flex-col gap-3 xl:sticky xl:top-4">
              <div className="rounded-2xl border border-slate-200 bg-white p-5">
                <p className="text-sm font-black text-slate-800">Para subir un escalón</p>
                {shown.total === null ? <p className="mt-1 text-xs text-slate-500">Sin score en este corte: primero hace falta dato en al menos un rubro.</p>
                  : !ups.length ? <p className="mt-1 text-xs text-slate-500">Ningún indicador alcanza solo: hacen falta varios cambios o capturar los NR.</p> : (
                  <>
                    <p className="mt-1 text-xs text-slate-500">Para {ups[0].nextRating}(ax), cambio necesario en un solo indicador con el resto igual:</p>
                    <ul className="mt-2 divide-y divide-slate-100">
                      {ups.map(u => (
                        <li key={u.id} className="flex items-center justify-between gap-2 py-2">
                          <span className="min-w-0"><span className="block text-sm font-semibold text-slate-800">{u.name}</span><span className="font-mono text-xs font-bold text-slate-600">{formatIndicator(u.fmt, u.from)} → {formatIndicator(u.fmt, u.to)}</span></span>
                          <button onClick={() => { setSim(x => ({ ...x, [u.id]: u.to })); setOpenRubros(o => ({ ...o, [SCORE_INDICATORS.find(d => d.id === u.id)!.rubro]: true })); }} className="shrink-0 rounded-lg border border-slate-200 px-2 py-1 text-xs font-bold text-indigo-600 hover:border-indigo-400">Probar</button>
                        </li>
                      ))}
                    </ul>
                  </>
                )}
              </div>

              <div className="rounded-2xl border border-slate-200 bg-white p-5">
                <p className="text-sm font-black text-slate-800">Qué movió el score</p>
                {!prevRated || cut.total === null ? <p className="mt-1 text-xs text-slate-500">No hay un corte calificado anterior para comparar.</p> : (
                  <>
                    <p className="mt-1 text-xs text-slate-500">Contra {prevRated.cutoff}: {cut.total - (prevRated.total as number) >= 0 ? '+' : ''}{(cut.total - (prevRated.total as number)).toFixed(2)} puntos.</p>
                    <ul className="mt-2 divide-y divide-slate-100">
                      {drivers.length ? drivers.map(d => (
                        <li key={d.name} className="py-2">
                          <span className="text-sm font-semibold text-slate-800">{d.name} <span className={`font-mono ${d.delta >= 0 ? 'text-emerald-700' : 'text-rose-700'}`}>{d.delta >= 0 ? '+' : ''}{d.delta.toFixed(2)}</span></span>
                          <span className="block text-xs text-slate-500">{formatIndicator(SCORE_INDICATORS.find(x => x.name === d.name)!.fmt, d.from)} → {formatIndicator(SCORE_INDICATORS.find(x => x.name === d.name)!.fmt, d.to)}</span>
                        </li>
                      )) : <li className="py-2 text-xs text-slate-500">Sin cambios relevantes.</li>}
                    </ul>
                  </>
                )}
              </div>

              <div className="rounded-2xl border border-slate-200 bg-white p-5">
                <p className="mb-2 flex items-center gap-1.5 text-sm font-black text-slate-800"><ShieldAlert className="h-4 w-4 text-rose-600" />Vetos</p>
                <ul className="flex flex-col gap-1.5">
                  {shown.vetos.map(v => (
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
                  <p className="text-sm font-black text-slate-800">Ajustes del comité (±2 notches)</p>
                  <button onClick={() => startEdit('adjust', 'new')} className="text-xs font-black text-indigo-600">Agregar</button>
                </div>
                {data!.manual.adjustments.length ? (
                  <ul className="flex flex-col gap-1 text-xs text-slate-600">{data!.manual.adjustments.map((a, k) => <li key={k}><span className="font-black">{a.notches > 0 ? '+' : ''}{a.notches}</span> desde {a.month}: {a.justification}</li>)}</ul>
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

              <div className="rounded-2xl border border-slate-200 bg-white p-5 text-xs text-slate-500">
                <p className="mb-1 text-sm font-black text-slate-800">Cómo se calcula</p>
                Cada indicador va de 1 a 10 entre dos anclas de C&R (10 = mejor del portafolio, 1 = límite de tolerancia). Los rubros promedian sus indicadores con peso y se combinan con los pesos de la etapa. Un rubro con más de 40% de su peso sin dato queda NR y su peso se reparte. IMOR mayor a 8% veta la calificación.
              </div>
            </aside>
          </div>
        </>
      )}
      <p className="mt-6 text-[11px] text-slate-400">Calificación interna; no es una calificación de agencia autorizada por la CNBV. Anclas, pesos y vetos: metodología Score Axcess aprobada por C&R (vetos: {SCORE_VETOS.length}).</p>
    </div>
  );
}
