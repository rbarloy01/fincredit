import React, { useEffect, useMemo, useState } from 'react';
import { Search, X, ChevronLeft, RefreshCw } from 'lucide-react';
import { ResponsiveContainer, ComposedChart, Bar, Line, XAxis, YAxis, CartesianGrid, Tooltip, Legend } from 'recharts';
import { db } from '../../db/index';
import {
  borrowerLoans, borrowerSeries, cutoffsOf, distinctValues, latestCutoff, latestRowsFor, loanHistory, loanInsights, loanKey, movementCounts,
  searchLoans, seriesFor, situationOf, summarizeLoans, MOVEMENT_LABELS, type LoanEvent, type LoanFilters, type LoanIndex, type LoanSituation, type LoanSummary, type Movement,
} from '../../lib/loanIndex';
import { activePledges, pledgeLabel, pledgeStart, type PledgeEntry } from '../../lib/aforoPledgeBook';
import { loadAforo } from '../../lib/aforo';
import { QUALITY_LABELS, type QualityKey } from '../../lib/portfolioRules';
import { MEXICO_STATES } from '../../lib/mexicoStatesGeo';
import ChartCard from './ChartCard';
import MexicoStateMap from './MexicoStateMap';

// Montos compactos y porcentajes siempre con 2 decimales.
const money = (v: number | null | undefined) => (v === null || v === undefined ? 'sin dato'
  : Math.abs(v) >= 1e6 ? `$${(v / 1e6).toLocaleString('es-MX', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}M`
    : `$${v.toLocaleString('es-MX', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`);
const pct = (v: number | null | undefined) => (v === null || v === undefined ? 'sin dato' : `${(v * 100).toFixed(2)}%`);
const monthLabel = (iso: string) => {
  const [y, m] = iso.split('-');
  return `${['ene', 'feb', 'mar', 'abr', 'may', 'jun', 'jul', 'ago', 'sep', 'oct', 'nov', 'dic'][Number(m) - 1] || m}-${y?.slice(2)}`;
};
const QUALITY_STYLE: Record<QualityKey, string> = {
  vigente: 'bg-emerald-50 text-emerald-700 border-emerald-200',
  atrasada: 'bg-amber-50 text-amber-700 border-amber-200',
  vencida: 'bg-rose-50 text-rose-700 border-rose-200',
  sin_dato: 'bg-slate-50 text-slate-500 border-slate-200',
};
const QUALITY_SHORT: Record<QualityKey, string> = { vigente: 'Vigente', atrasada: 'Atrasada', vencida: 'Vencida', sin_dato: 'Sin dato DPD' };
const stateName = (id: string | null) => (id ? MEXICO_STATES.find(s => s.id === id)?.name || id : '');

const SITUATION_BADGE: Record<Exclude<LoanSituation, 'vivo'>, { label: string; title: string; style: string }> = {
  liquidado: { label: 'Liquidado', title: 'El archivo lo marca pagado o con saldo en cero', style: 'bg-slate-100 text-slate-500 border-slate-200' },
  castigado: { label: 'Castigado', title: 'El archivo lo marca castigado', style: 'bg-slate-100 text-slate-700 border-slate-300' },
  ausente: { label: 'Ya no aparece', title: 'Dejó de venir en el archivo sin marcarse pagado', style: 'bg-orange-50 text-orange-700 border-orange-200' },
};

function QualityBadge({ situation, quality }: { situation: LoanSituation; quality: QualityKey }) {
  if (situation !== 'vivo') {
    const b = SITUATION_BADGE[situation];
    return <span title={b.title} className={`text-[10px] font-black px-1.5 py-0.5 rounded border whitespace-nowrap ${b.style}`}>{b.label}</span>;
  }
  return <span className={`text-[10px] font-black px-1.5 py-0.5 rounded border ${QUALITY_STYLE[quality]}`}>{QUALITY_SHORT[quality]}</span>;
}

interface Props { clientId: string; orgId: string; clientName: string; facilities?: Array<{ id: string; name: string }> }

// Dónde está prendado cada crédito (libro de prenda de cada facility del aforo).
export interface PledgeHit { facility: string; entry: PledgeEntry; active: boolean }

const PAGE = 100;

export default function LoanSearchPanel({ clientId, orgId, clientName, facilities = [] }: Props) {
  const [index, setIndex] = useState<LoanIndex | null>(null);
  const [progress, setProgress] = useState<{ done: number; total: number } | null>(null);
  const [error, setError] = useState('');
  const [reload, setReload] = useState(0);
  const [query, setQuery] = useState('');
  const [stateId, setStateId] = useState<string | null>(null);
  const [product, setProduct] = useState<string | null>(null);
  const [quality, setQuality] = useState<QualityKey | null>(null);
  const [onlyLive, setOnlyLive] = useState(true);
  const [limit, setLimit] = useState(PAGE);
  const [selected, setSelected] = useState<string | null>(null);
  const [movement, setMovement] = useState<Movement | null>(null);
  const [pledges, setPledges] = useState<Map<string, PledgeHit[]>>(new Map());

  useEffect(() => {
    let alive = true;
    loadAforo(clientId).then(store => {
      if (!alive) return;
      const names = new Map(facilities.map(f => [f.id, f.name]));
      const map = new Map<string, PledgeHit[]>();
      for (const [fid, book] of Object.entries(store.books || {})) {
        const active = new Set(activePledges(book || []).map(e => e.key));
        for (const e of book || []) {
          if (!e.loanId) continue;
          const k = loanKey({ loan_id: e.loanId, client: e.client, amount: null, start_date: null });
          map.set(k, [...(map.get(k) || []), { facility: names.get(fid) || 'Facility', entry: e, active: active.has(e.key) }]);
        }
      }
      setPledges(map);
    }).catch(() => { /* sin aforo: la ficha no muestra prenda */ });
    return () => { alive = false; };
  }, [clientId, facilities]);

  useEffect(() => {
    const ctrl = new AbortController();
    setError(''); setIndex(null); setProgress(null);
    db.getLoanIndex(clientId, orgId, (done, total) => setProgress({ done, total }), ctrl.signal)
      .then(ix => { if (!ctrl.signal.aborted) setIndex(ix); })
      .catch(e => { if (!ctrl.signal.aborted) setError(e?.message || 'No se pudo armar el índice de créditos.'); });
    return () => ctrl.abort();
  }, [clientId, orgId, reload]);

  const loans = useMemo(() => (index ? summarizeLoans(index) : []), [index]);
  const cuts = useMemo(() => (index ? cutoffsOf(index) : []), [index]);
  const filters: LoanFilters = { query, stateId, product, quality, onlyLive, movement };
  const results = useMemo(() => searchLoans(loans, filters, { latest: cuts.at(-1) || '', prev: cuts.at(-2) || null }), [loans, query, stateId, product, quality, onlyLive, movement, cuts]); // eslint-disable-line react-hooks/exhaustive-deps
  // Las tarjetas cuentan solo los créditos de la búsqueda (texto, estado, producto), igual que la lista al hacer clic.
  const scoped = useMemo(() => (query || stateId || product ? searchLoans(loans, { query, stateId, product }) : loans), [loans, query, stateId, product]);
  const moves = useMemo(() => (index ? movementCounts(index, scoped) : null), [index, scoped]);
  const scopeText = [stateId && stateName(stateId), product, query && `"${query}"`].filter(Boolean).join(' · ');
  const series = useMemo(() => (index ? seriesFor(index, { query, stateId, product }) : []), [index, query, stateId, product]);
  const mapRows = useMemo(() => (index ? latestRowsFor(index, { query, product }) : []), [index, query, product]);
  const products = useMemo(() => distinctValues(loans, l => l.product), [loans]);
  const latest = index ? latestCutoff(index) : '';
  useEffect(() => setLimit(PAGE), [query, stateId, product, quality, onlyLive, movement]);

  if (error) {
    return (
      <div className="p-4 rounded-xl border border-rose-200 bg-rose-50 text-sm text-rose-700 flex items-center justify-between gap-3">
        <span>{error}</span>
        <button onClick={() => setReload(x => x + 1)} className="text-xs font-black underline">Reintentar</button>
      </div>
    );
  }
  if (!index) {
    return (
      <div className="p-6 rounded-xl border border-slate-200 bg-white text-sm text-slate-600">
        {progress && progress.total > 0
          ? <>Indexando cortes de {clientName}: {progress.done} de {progress.total}… <span className="text-slate-400">(solo la primera vez; después solo se leen los tapes nuevos)</span></>
          : 'Cargando índice de créditos…'}
      </div>
    );
  }
  if (!index.tapes.length) return <div className="p-6 rounded-xl border border-slate-200 bg-white text-sm text-slate-500">Este cliente no tiene loan tapes de crédito cargados.</div>;

  const sel = selected ? loans.find(l => l.key === selected) || null : null;
  if (sel) return <LoanCard index={index} loan={sel} loans={loans} pledges={pledges.get(sel.key) || []} onBack={() => setSelected(null)} onOpen={setSelected} />;

  const liveLatest = loans.filter(l => l.inLatest && l.last.live);
  const shown = results.slice(0, limit);
  const sum = results.reduce((a, l) => a + (l.inLatest && l.last.live ? l.last.balance ?? 0 : 0), 0);
  const hasFilter = !!(query || stateId || product || quality || movement);

  return (
    <div className="space-y-4">
      <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
        {[
          ['Cortes indexados', `${index.tapes.length}`, `${monthLabel(index.tapes[0].cutoff || latest)} a ${monthLabel(latest)}`],
          ['Créditos distintos', loans.length.toLocaleString('es-MX'), 'en todos los cortes'],
          ['Vivos al último corte', liveLatest.length.toLocaleString('es-MX'), monthLabel(latest)],
          ['Saldo vivo', money(liveLatest.reduce((a, l) => a + (l.last.balance ?? 0), 0)), monthLabel(latest)],
        ].map(([t, v, s]) => (
          <div key={t} className="rounded-xl border border-slate-200 bg-white px-4 py-3">
            <p className="text-[10px] font-black uppercase tracking-wide text-slate-500">{t}</p>
            <p className="text-lg font-black text-slate-900">{v}</p>
            <p className="text-[11px] text-slate-500">{s}</p>
          </div>
        ))}
      </div>

      <div className="rounded-xl border border-slate-200 bg-white p-3 space-y-2">
        <div className="flex items-center gap-2">
          <Search className="w-4 h-4 text-slate-400" />
          <input value={query} onChange={e => setQuery(e.target.value)} placeholder="Busca por ID de crédito, acreditado, estado o producto…"
            className="flex-1 text-sm outline-none" autoFocus />
          {query && <button onClick={() => setQuery('')} aria-label="Limpiar búsqueda"><X className="w-4 h-4 text-slate-400" /></button>}
          <button onClick={() => setReload(x => x + 1)} title="Releer tapes nuevos" className="text-slate-400 hover:text-slate-700"><RefreshCw className="w-4 h-4" /></button>
        </div>
        <div className="flex flex-wrap items-center gap-2 text-[11px]">
          <select value={stateId || ''} onChange={e => setStateId(e.target.value || null)} className="border border-slate-200 rounded-md px-2 py-1 font-semibold">
            <option value="">Todos los estados</option>
            {MEXICO_STATES.map(s => <option key={s.id} value={s.id}>{s.name}</option>)}
          </select>
          <select value={product || ''} onChange={e => setProduct(e.target.value || null)} className="border border-slate-200 rounded-md px-2 py-1 font-semibold max-w-[220px]">
            <option value="">Todos los productos</option>
            {products.map(p => <option key={p} value={p}>{p}</option>)}
          </select>
          {(['vigente', 'atrasada', 'vencida', 'sin_dato'] as QualityKey[]).map(q => (
            <button key={q} onClick={() => setQuality(quality === q ? null : q)} title={QUALITY_LABELS[q]}
              className={`px-2 py-1 rounded-md border font-black ${quality === q ? 'bg-slate-900 text-white border-slate-900' : QUALITY_STYLE[q]}`}>{QUALITY_SHORT[q]}</button>
          ))}
          <label className="flex items-center gap-1 font-semibold text-slate-600 ml-1">
            <input type="checkbox" checked={onlyLive} onChange={e => setOnlyLive(e.target.checked)} /> Solo vivos al último corte
          </label>
          {hasFilter && <button onClick={() => { setQuery(''); setStateId(null); setProduct(null); setQuality(null); setMovement(null); }} className="ml-auto font-black text-blue-700">Quitar filtros</button>}
        </div>
      </div>

      {moves && cuts.length > 1 && (
        <div className="rounded-xl border border-slate-200 bg-white p-3">
          <p className="text-[10px] font-black uppercase tracking-wide text-slate-500 mb-2">Movimientos {monthLabel(cuts.at(-1)!)} vs {monthLabel(cuts.at(-2)!)} · {scopeText ? <span className="text-blue-700">solo {scopeText}</span> : 'toda la cartera'} · clic para ver los créditos</p>
          <div className="grid grid-cols-2 md:grid-cols-3 xl:grid-cols-6 gap-2">
            {(Object.keys(MOVEMENT_LABELS) as Movement[]).map(m => (
              <button key={m} onClick={() => setMovement(movement === m ? null : m)} disabled={!moves[m].count}
                className={`text-left rounded-lg border px-3 py-2 disabled:opacity-40 ${movement === m ? 'border-slate-900 bg-slate-900 text-white' : m === 'empeoraron' || m === 'desaparecieron' || m === 'vencidos_plazo' ? 'border-rose-200 bg-rose-50/40 hover:border-rose-400' : 'border-slate-200 hover:border-slate-400'}`}>
                <p className={`text-[10px] font-black ${movement === m ? 'text-white' : 'text-slate-600'}`}>{MOVEMENT_LABELS[m]}</p>
                <p className="text-base font-black">{moves[m].count.toLocaleString('es-MX')}</p>
                <p className={`text-[10px] ${movement === m ? 'text-slate-200' : 'text-slate-500'}`}>{money(moves[m].balance)}</p>
              </button>
            ))}
          </div>
        </div>
      )}

      <div className="grid grid-cols-1 xl:grid-cols-2 gap-4">
        <ChartCard title={stateId ? `Cartera viva en ${stateName(stateId)}` : 'Cartera viva por estado'} subtitle={`Corte ${monthLabel(latest)} · clic en un estado para filtrar todo`} fileName={`mapa_${clientName}`}>
          <MexicoStateMap rows={mapRows} selected={stateId} onSelect={setStateId} />
        </ChartCard>
        <ChartCard title={hasFilter ? 'Desempeño de la selección por corte' : 'Desempeño de la cartera por corte'}
          subtitle={[stateId && stateName(stateId), product, query && `"${query}"`].filter(Boolean).join(' · ') || 'Todos los créditos vivos'} fileName={`desempeno_${clientName}`}>
          <ResponsiveContainer width="100%" height={300}>
            <ComposedChart data={series.map(p => ({ ...p, mes: monthLabel(p.cutoff), saldoM: p.balance / 1e6, vencidaP: p.vencidaPct === null ? null : p.vencidaPct * 100, shareP: p.share === null ? null : p.share * 100 }))}>
              <CartesianGrid strokeDasharray="3 3" stroke="#EEF1F6" />
              <XAxis dataKey="mes" tick={{ fontSize: 10 }} />
              <YAxis yAxisId="m" tick={{ fontSize: 10 }} tickFormatter={v => `${Number(v).toFixed(2)}M`} />
              <YAxis yAxisId="p" orientation="right" tick={{ fontSize: 10 }} tickFormatter={v => `${Number(v).toFixed(2)}%`} />
              <Tooltip formatter={(v: any, n: any) => (n === 'Saldo' ? `$${Number(v).toFixed(2)}M` : `${Number(v).toFixed(2)}%`)} />
              <Legend wrapperStyle={{ fontSize: 11 }} />
              <Bar yAxisId="m" dataKey="saldoM" name="Saldo" fill="#1430E6" radius={[3, 3, 0, 0]} />
              <Line yAxisId="p" dataKey="vencidaP" name="% vencida" stroke="#B91C1C" strokeWidth={2} dot={{ r: 2 }} connectNulls />
              {hasFilter && <Line yAxisId="p" dataKey="shareP" name="% del saldo total" stroke="#F59E0B" strokeWidth={2} dot={{ r: 2 }} connectNulls />}
            </ComposedChart>
          </ResponsiveContainer>
        </ChartCard>
      </div>

      <div className="rounded-xl border border-slate-200 bg-white">
        <div className="px-4 py-2 border-b border-slate-100 flex items-center justify-between text-xs">
          <span className="font-black text-slate-800">{results.length.toLocaleString('es-MX')} créditos</span>
          <span className="text-slate-500">Saldo vivo de la selección: <b className="text-slate-900">{money(sum)}</b></span>
        </div>
        <div className="overflow-auto max-h-[560px]">
          <table className="w-full text-xs">
            <thead className="sticky top-0 bg-slate-50 text-slate-500 text-left">
              <tr>
                <th className="px-3 py-2 font-black">Crédito</th><th className="px-3 font-black">Acreditado</th><th className="px-3 font-black">Estado</th>
                <th className="px-3 font-black">Producto</th><th className="px-3 font-black text-right">Saldo</th><th className="px-3 font-black text-right">Días atraso</th>
                <th className="px-3 font-black text-right">Pagos atrasados</th><th className="px-3 font-black text-right" title="Capital, intereses y moratorios vencidos según el archivo">Monto vencido</th>
                <th className="px-3 font-black">Calidad</th><th className="px-3 font-black">Cortes</th>
              </tr>
            </thead>
            <tbody>
              {shown.map(l => (
                <tr key={l.key} onClick={() => setSelected(l.key)} className="border-t border-slate-100 hover:bg-blue-50/50 cursor-pointer">
                  <td className="px-3 py-1.5 font-mono font-bold text-blue-800">{l.loanId || 'sin ID'}</td>
                  <td className="px-3">{l.borrower || <span className="text-slate-400">sin dato</span>}</td>
                  <td className="px-3">{l.state || <span className="text-slate-400">sin dato</span>}</td>
                  <td className="px-3">{l.product || <span className="text-slate-400">sin dato</span>}</td>
                  <td className="px-3 text-right font-mono">{money(l.last.balance)}</td>
                  <td className="px-3 text-right font-mono">{l.last.dpd ?? 'sin dato'}</td>
                  <td className="px-3 text-right font-mono">{l.last.overduePayments ?? <span className="text-slate-400">sin dato</span>}</td>
                  <td className="px-3 text-right font-mono">{l.last.overdueTotal === null ? <span className="text-slate-400">sin dato</span> : money(l.last.overdueTotal)}</td>
                  <td className="px-3"><QualityBadge situation={situationOf(l.last, l.inLatest)} quality={l.last.quality} /></td>
                  <td className="px-3 text-slate-500 whitespace-nowrap">{monthLabel(l.firstCutoff)} → {monthLabel(l.lastCutoff)} ({l.appearances})</td>
                </tr>
              ))}
            </tbody>
          </table>
          {results.length > limit && (
            <button onClick={() => setLimit(x => x + PAGE)} className="w-full py-2 text-xs font-black text-blue-700 border-t border-slate-100">
              Mostrar {Math.min(PAGE, results.length - limit)} más de {(results.length - limit).toLocaleString('es-MX')}
            </button>
          )}
          {!results.length && <p className="p-4 text-xs text-slate-500">Ningún crédito cumple la búsqueda.</p>}
        </div>
      </div>
    </div>
  );
}

const EVENT_STYLE: Record<LoanEvent['kind'], string> = {
  alta: 'bg-blue-500', empeora: 'bg-rose-500', mejora: 'bg-emerald-500', ausente: 'bg-amber-500', reaparece: 'bg-sky-500', liquidado: 'bg-slate-500', monto: 'bg-violet-500',
};

function Stat({ label, value, hint, tone }: { label: string; value: React.ReactNode; hint?: React.ReactNode; tone?: 'bad' | 'good' }) {
  return (
    <div className="rounded-lg border border-slate-100 bg-slate-50/60 px-3 py-2">
      <p className="text-[10px] font-black uppercase text-slate-500">{label}</p>
      <p className={`text-sm font-black ${tone === 'bad' ? 'text-rose-700' : tone === 'good' ? 'text-emerald-700' : 'text-slate-900'}`}>{value}</p>
      {hint && <p className="text-[10px] text-slate-500">{hint}</p>}
    </div>
  );
}

// Desglose del monto vencido; sin intereses ni moratorios separados solo se conoce el total del archivo.
function overdueHint(p: LoanSummary['last']): string | undefined {
  if (p.overdueTotal === null) return 'el archivo no lo trae';
  if (!p.overdueTotal || (p.overdueInterest === null && p.overduePenalty === null)) return undefined;
  const interest = p.overdueInterest ?? 0, penalty = p.overduePenalty ?? 0;
  return `capital ${money(p.overdueTotal - interest - penalty)} · intereses ${money(p.overdueInterest)} · moratorios ${money(p.overduePenalty)}`;
}

function LoanCard({ index, loan, loans, pledges, onBack, onOpen }: { index: LoanIndex; loan: LoanSummary; loans: LoanSummary[]; pledges: PledgeHit[]; onBack: () => void; onOpen: (key: string) => void }) {
  const history = useMemo(() => loanHistory(index, loan.key), [index, loan.key]);
  const siblings = useMemo(() => borrowerLoans(loans, loan.borrower), [loans, loan.borrower]);
  const ins = useMemo(() => loanInsights(index, loans, loan), [index, loans, loan]);
  const bSeries = useMemo(() => borrowerSeries(index, loan.borrower), [index, loan.borrower]);
  const live = loan.inLatest && loan.last.live;
  const borrowerBalance = siblings.reduce((a, l) => a + (l.inLatest && l.last.live ? l.last.balance ?? 0 : 0), 0);
  const latest = latestCutoff(index);
  const gone = !loan.inLatest && loan.last.live; // estaba vivo y dejó de aparecer sin marcarse liquidado
  const m = loan.monthsByQuality;
  const liveMonths = m.vigente + m.atrasada + m.vencida + m.sin_dato;

  return (
    <div className="space-y-4">
      <button onClick={onBack} className="flex items-center gap-1 text-xs font-black text-blue-700"><ChevronLeft className="w-4 h-4" /> Volver al buscador</button>
      <div className="rounded-xl border border-slate-200 bg-white p-4 space-y-4">
        <div className="flex items-start justify-between gap-3 flex-wrap">
          <div>
            <p className="text-[10px] font-black uppercase text-slate-500">Crédito</p>
            <p className="text-xl font-black font-mono text-slate-900">{loan.loanId || 'sin ID'}</p>
            <p className="text-sm text-slate-700">{loan.borrower || 'Acreditado sin dato'} · {loan.state || 'estado sin dato'} · {loan.product || 'producto sin dato'}</p>
          </div>
          <div className="flex flex-wrap items-center gap-2 justify-end">
            {pledges.map((p, i) => (
              <span key={i} title={p.entry.tranche || ''} className={`text-[10px] font-black px-2 py-1 rounded border ${p.active ? 'bg-indigo-50 text-indigo-700 border-indigo-200' : 'bg-slate-50 text-slate-500 border-slate-200'}`}>
                {p.active ? 'Prendado' : 'Prenda liberada'} · {p.facility} · desde {pledgeStart(p.entry) || 'sin fecha'}{p.entry.removedAt ? ` · baja ${p.entry.removedAt}` : ''} · {pledgeLabel(p.entry)}
              </span>
            ))}
            <QualityBadge situation={situationOf(loan.last, loan.inLatest)} quality={loan.last.quality} />
          </div>
        </div>

        <div className="grid grid-cols-2 md:grid-cols-5 gap-2">
          <Stat label="Monto original" value={money(loan.amount)} hint={`${loan.sourceAmount !== null ? `USD ${loan.sourceAmount.toLocaleString('es-MX', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} · ` : ''}${loan.startDate ? `otorgado ${loan.startDate}` : 'sin fecha de otorgamiento'}`} />
          <Stat label="Saldo último" value={money(loan.last.balance)} hint={monthLabel(loan.lastCutoff)} />
          <Stat label="Capital amortizado" value={pct(ins.amortizedPct)} hint={ins.termElapsedPct !== null ? `${pct(ins.termElapsedPct)} del plazo transcurrido` : 'sin plazo'} />
          <Stat label="Vencimiento" value={loan.endDate || 'sin dato'} tone={ins.pastMaturity ? 'bad' : undefined}
            hint={ins.daysToMaturity === null ? undefined : ins.daysToMaturity < 0 ? `vencido por plazo hace ${-ins.daysToMaturity} días con saldo` : `faltan ${ins.daysToMaturity} días`} />
          <Stat label="Días de atraso" value={loan.last.dpd ?? 'sin dato'} tone={loan.last.quality === 'vencida' ? 'bad' : undefined} hint={loan.prev && live ? `antes ${loan.prev.dpd ?? 'sin dato'}` : undefined} />
          <Stat label="Pagos atrasados" value={loan.last.overduePayments ?? 'sin dato'} hint={loan.last.overduePayments === null ? 'el archivo no lo trae' : loan.prev && live && loan.prev.overduePayments !== null ? `antes ${loan.prev.overduePayments}` : undefined} />
          <Stat label="Monto vencido" value={money(loan.last.overdueTotal)} tone={(loan.last.overdueTotal ?? 0) > 0 ? 'bad' : undefined} hint={overdueHint(loan.last)} />
          <Stat label="Peor atraso" value={loan.maxDpd ?? 'sin dato'} hint={loan.maxDpdCutoff ? `en ${monthLabel(loan.maxDpdCutoff)}` : undefined} tone={(loan.maxDpd ?? 0) > 90 ? 'bad' : undefined} />
          <Stat label="Tasa" value={loan.rate === null ? 'sin dato' : pct(loan.rate)} hint={ins.peerRate !== null ? `su producto: ${pct(ins.peerRate)}` : undefined} />
          <Stat label="Meses vivo" value={liveMonths} hint={`${m.vigente} vig · ${m.atrasada} atr · ${m.vencida} venc`} />
        </div>

        <div className="grid grid-cols-1 md:grid-cols-3 gap-2 text-xs">
          <div className="rounded-lg border border-slate-100 p-3">
            <p className="text-[10px] font-black uppercase text-slate-500">Peso en la cartera ({monthLabel(latest)})</p>
            {ins.balanceRank ? <p className="mt-1">Crédito <b>#{ins.balanceRank}</b> de {ins.liveCount.toLocaleString('es-MX')} por saldo · <b>{pct(ins.shareOfPortfolio)}</b> del saldo vivo</p> : <p className="mt-1 text-slate-500">No está vivo en el último corte.</p>}
            {ins.borrowerRank && <p className="mt-1">Acreditado <b>#{ins.borrowerRank}</b> de {ins.borrowerCount.toLocaleString('es-MX')} · <b>{pct(ins.borrowerShare)}</b> de la cartera</p>}
          </div>
          <div className="rounded-lg border border-slate-100 p-3">
            <p className="text-[10px] font-black uppercase text-slate-500">Contra sus pares</p>
            <p className="mt-1">{loan.product ? <>Producto {loan.product}: vencida <b>{pct(ins.peerVencidaPct)}</b> del saldo{ins.peerRate !== null ? <>, tasa promedio <b>{pct(ins.peerRate)}</b></> : null}</> : 'Sin producto para comparar.'}</p>
            <p className="mt-1">{ins.cohortYear ? <>Originados en {ins.cohortYear}: vencida <b>{pct(ins.cohortVencidaPct)}</b> del saldo</> : 'Sin fecha de otorgamiento.'}</p>
          </div>
          <div className="rounded-lg border border-slate-100 p-3">
            <p className="text-[10px] font-black uppercase text-slate-500">Señales</p>
            <ul className="mt-1 space-y-0.5">
              {ins.pastMaturity && <li className="text-rose-700 font-semibold">Vencido por plazo y sigue con saldo.</li>}
              {gone && <li className="text-amber-700 font-semibold">Dejó de aparecer después de {monthLabel(loan.lastCutoff)} sin estatus de liquidado.</li>}
              {loan.prev && live && loan.prev.balance !== null && loan.last.balance !== null && loan.last.balance > loan.prev.balance + 1 && <li className="text-amber-700 font-semibold">El saldo subió vs. el corte anterior ({money(loan.prev.balance)} → {money(loan.last.balance)}).</li>}
              {ins.events.some(e => e.kind === 'monto') && <li className="text-violet-700 font-semibold">Cambió el monto original (posible reestructura o ampliación).</li>}
              {ins.termElapsedPct !== null && ins.amortizedPct !== null && ins.termElapsedPct > 0.5 && ins.amortizedPct < 0.1 && live && <li className="text-amber-700 font-semibold">Más de la mitad del plazo y menos de 10.00% amortizado (puede ser de pago al vencimiento).</li>}
              {!ins.pastMaturity && !gone && !ins.events.some(e => e.kind === 'monto' || e.kind === 'empeora') && <li className="text-slate-500">Sin señales de alerta en los cortes cargados.</li>}
              {ins.events.some(e => e.kind === 'empeora') && <li className="text-rose-700 font-semibold">Ha empeorado de calidad {ins.events.filter(e => e.kind === 'empeora').length} vez/veces.</li>}
            </ul>
          </div>
        </div>
      </div>

      <div className="grid grid-cols-1 xl:grid-cols-[1fr_380px] gap-4">
        <div className="space-y-4">
          <ChartCard title="Historia del crédito por corte" subtitle={`${loan.appearances} cortes donde aparece`} fileName={`credito_${loan.loanId || loan.key}`}>
            <ResponsiveContainer width="100%" height={220}>
              <ComposedChart data={history.map(h => ({ mes: monthLabel(h.cutoff), saldo: h.balance, dpd: h.dpd }))}>
                <CartesianGrid strokeDasharray="3 3" stroke="#EEF1F6" />
                <XAxis dataKey="mes" tick={{ fontSize: 10 }} />
                <YAxis yAxisId="m" tick={{ fontSize: 10 }} tickFormatter={v => money(Number(v))} width={70} />
                <YAxis yAxisId="d" orientation="right" tick={{ fontSize: 10 }} />
                <Tooltip formatter={(v: any, n: any) => (n === 'Saldo' ? money(Number(v)) : `${v} días`)} />
                <Legend wrapperStyle={{ fontSize: 11 }} />
                <Bar yAxisId="m" dataKey="saldo" name="Saldo" fill="#1430E6" radius={[3, 3, 0, 0]} />
                <Line yAxisId="d" dataKey="dpd" name="Días de atraso" stroke="#B91C1C" strokeWidth={2} dot={{ r: 2 }} />
              </ComposedChart>
            </ResponsiveContainer>
            <div className="overflow-auto max-h-[260px] mt-2">
              <table className="w-full text-xs">
                <thead className="text-left text-slate-500"><tr><th className="py-1 font-black">Corte</th><th className="text-right font-black">Saldo</th><th className="text-right font-black">Cambio</th><th className="text-right font-black">Días</th><th className="text-right font-black">Pagos atr.</th><th className="text-right font-black">Vencido</th><th className="pl-3 font-black">Estatus del archivo</th><th className="font-black">Calidad</th></tr></thead>
                <tbody>
                  {history.map((h, i) => {
                    const before = history.slice(0, i).reverse().find(x => x.present);
                    const delta = h.present && before && h.balance !== null && before.balance !== null ? h.balance - before.balance : null;
                    return (
                      <tr key={h.cutoff} className="border-t border-slate-100">
                        <td className="py-1">{monthLabel(h.cutoff)}</td>
                        {h.present ? (
                          <>
                            <td className="text-right font-mono">{money(h.balance)}</td>
                            <td className={`text-right font-mono ${delta !== null && delta > 1 ? 'text-amber-700' : 'text-slate-500'}`}>{delta === null ? '' : `${delta > 0 ? '+' : ''}${money(delta)}`}</td>
                            <td className="text-right font-mono">{h.dpd ?? 'sin dato'}</td>
                            <td className="text-right font-mono">{h.overduePayments ?? 'sin dato'}</td>
                            <td className="text-right font-mono">{money(h.overdueTotal)}</td>
                            <td className="pl-3">{h.status || 'sin dato'}</td>
                            <td><QualityBadge situation={situationOf(h, true)} quality={h.quality} /></td>
                          </>
                        ) : <td colSpan={7} className="text-slate-400 italic">No aparece en este corte</td>}
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </ChartCard>

          <div className="rounded-xl border border-slate-200 bg-white p-4">
            <p className="text-[10px] font-black uppercase text-slate-500 mb-2">Línea de tiempo</p>
            <ol className="space-y-1.5 text-xs">
              {ins.events.map((e, i) => (
                <li key={i} className="flex items-start gap-2">
                  <span className={`mt-1 w-2 h-2 rounded-full shrink-0 ${EVENT_STYLE[e.kind]}`} />
                  <span className="font-mono text-slate-500 w-14 shrink-0">{monthLabel(e.cutoff)}</span>
                  <span>{e.text}</span>
                </li>
              ))}
            </ol>
          </div>
        </div>

        <div className="rounded-xl border border-slate-200 bg-white p-4 text-xs space-y-3">
          <div>
            <p className="text-[10px] font-black uppercase text-slate-500">Acreditado</p>
            <p className="text-sm font-black text-slate-900">{loan.borrower || 'sin dato'}</p>
          </div>
          {loan.borrower ? (
            <>
              <p className="text-slate-600">{siblings.length} créditos · saldo vivo {money(borrowerBalance)}{ins.borrowerShare !== null ? ` · ${pct(ins.borrowerShare)} de la cartera` : ''}</p>
              {bSeries.length > 1 && (
                <ResponsiveContainer width="100%" height={140}>
                  <ComposedChart data={bSeries.map(p => ({ mes: monthLabel(p.cutoff), saldo: p.balance, vencida: p.vencida }))}>
                    <XAxis dataKey="mes" tick={{ fontSize: 9 }} />
                    <YAxis tick={{ fontSize: 9 }} tickFormatter={v => money(Number(v))} width={60} />
                    <Tooltip formatter={(v: any) => money(Number(v))} />
                    <Bar dataKey="saldo" name="Saldo del acreditado" fill="#1430E6" radius={[2, 2, 0, 0]} />
                    <Bar dataKey="vencida" name="Vencida" fill="#B91C1C" radius={[2, 2, 0, 0]} />
                  </ComposedChart>
                </ResponsiveContainer>
              )}
              <div className="space-y-1 max-h-[420px] overflow-auto">
                {siblings.map(s => (
                  <button key={s.key} onClick={() => onOpen(s.key)} className={`w-full text-left px-2 py-1.5 rounded-md border ${s.key === loan.key ? 'border-blue-300 bg-blue-50' : 'border-slate-100 hover:border-slate-300'}`}>
                    <div className="flex justify-between"><span className="font-mono font-bold">{s.loanId || 'sin ID'}</span><QualityBadge situation={situationOf(s.last, s.inLatest)} quality={s.last.quality} /></div>
                    <div className="flex justify-between text-slate-500"><span>{s.product || 'sin dato'} · {monthLabel(s.firstCutoff)} → {monthLabel(s.lastCutoff)}</span><span className="font-mono">{money(s.last.balance)}</span></div>
                  </button>
                ))}
              </div>
            </>
          ) : <p className="text-slate-500">El archivo no trae nombre de acreditado para este crédito.</p>}
        </div>
      </div>
    </div>
  );
}
