import React, { useMemo, useState } from 'react';
import type { StandardLoan } from '../../lib/loanTapeAnalytics';
import {
  activePledges, matchPledgeBook, pledgeEntryFromRow, pledgeFromMode, pledgeMode, pledgeStart, pledgeTranches,
  type PledgeEntry, type PledgeMatchStatus, type PledgeMode,
} from '../../lib/aforoPledgeBook';

interface Props {
  book: PledgeEntry[];
  cutRows: StandardLoan[];          // créditos del loan tape del corte
  cutoff: string;
  legacyFrom?: string | null;       // la lista se tomó de la selección de un corte anterior
  disabled?: boolean;
  onChange: (next: PledgeEntry[]) => Promise<void>;
}

const money = (v: number | null | undefined) => (v === null || v === undefined ? '—' : v.toLocaleString('es-MX', { style: 'currency', currency: 'MXN', maximumFractionDigits: 0 }));
const th = 'px-3 py-2 font-bold whitespace-nowrap';
const td = 'px-3 py-1.5 whitespace-nowrap';
const field = 'rounded-md border border-slate-200 bg-white px-2 py-1 text-xs';
const fmtDate = (d: string) => (/^\d{4}-\d{2}-\d{2}$/.test(d) ? `${d.slice(8, 10)}/${d.slice(5, 7)}/${d.slice(0, 4)}` : d || 'Sin dato');
const pledgeText = (e: PledgeEntry) => e.pledgedAmount != null ? `Hasta ${money(e.pledgedAmount)}` : e.pledgedPct != null ? `${(e.pledgedPct * 100).toFixed(2)}% del saldo` : 'Total';
const STATUS: Record<PledgeMatchStatus, { label: string; cls: string }> = {
  encontrado: { label: 'En el tape', cls: 'bg-emerald-50 text-emerald-700 border-emerald-200' },
  liquidado: { label: 'Liquidado / sin saldo', cls: 'bg-amber-50 text-amber-800 border-amber-200' },
  no_aparece: { label: 'No aparece', cls: 'bg-rose-50 text-rose-700 border-rose-200' },
};

// Prenda: tipo explícito (total / % del saldo / monto tope) + valor.
const PledgeInput: React.FC<{ entry: PledgeEntry; disabled?: boolean; onCommit: (patch: Pick<PledgeEntry, 'pledgedPct' | 'pledgedAmount'>) => void }> = ({ entry, disabled, onCommit }) => {
  const mode0 = pledgeMode(entry);
  const value0 = mode0 === 'monto' ? String(entry.pledgedAmount) : mode0 === 'pct' ? String(Number(((entry.pledgedPct ?? 1) * 100).toFixed(2))) : '';
  const [mode, setMode] = useState<PledgeMode>(mode0);
  const [text, setText] = useState(value0);
  const [error, setError] = useState(false);
  const commit = (m: PledgeMode, t: string) => {
    if (m === mode0 && t === value0) return;
    if (m !== 'total' && !t.trim()) return;           // espera el valor
    const parsed = pledgeFromMode(m, t);
    if (!parsed) { setError(true); return; }
    setError(false);
    onCommit(parsed);
  };
  return <div className="inline-flex items-center justify-end gap-1">
    <select aria-label={`Tipo de prenda del crédito ${entry.loanId || ''}`} disabled={disabled} value={mode} className={field}
      onChange={e => { const m = e.target.value as PledgeMode; setMode(m); setError(false); if (m === 'total') { setText(''); commit(m, ''); } else setText(''); }}>
      <option value="total">Total</option><option value="pct">% saldo</option><option value="monto">Monto</option>
    </select>
    {mode !== 'total' && <span className="relative inline-flex items-center">
      {mode === 'monto' && <span className="pointer-events-none absolute left-2 text-xs text-slate-400">$</span>}
      <input aria-label={`Valor de la prenda del crédito ${entry.loanId || ''}`} disabled={disabled} value={text} inputMode="decimal" placeholder={mode === 'pct' ? '75' : '1,500,000'}
        onChange={e => { setText(e.target.value); setError(false); }} onBlur={() => commit(mode, text)} onKeyDown={e => { if (e.key === 'Enter') commit(mode, text); }}
        className={`${field} text-right tabular-nums ${mode === 'monto' ? 'w-28 pl-4' : 'w-16 pr-5'} ${error ? 'border-rose-400 bg-rose-50' : ''}`} />
      {mode === 'pct' && <span className="pointer-events-none absolute right-2 text-xs text-slate-400">%</span>}
    </span>}
  </div>;
};

function AforoPledgeBookEditor({ book, cutRows, cutoff, legacyFrom, disabled, onChange }: Props) {
  const [search, setSearch] = useState('');
  const [onlyFlags, setOnlyFlags] = useState(false);
  const [busy, setBusy] = useState(false);
  const [adding, setAdding] = useState(false);
  const [editing, setEditing] = useState<string | null>(null);
  const [addSearch, setAddSearch] = useState('');
  const [picked, setPicked] = useState<Set<StandardLoan>>(new Set());
  const [trancheDate, setTrancheDate] = useState('');
  const [trancheLabel, setTrancheLabel] = useState('');
  const active = useMemo(() => activePledges(book, cutoff), [book, cutoff]);
  const future = useMemo(() => book.filter(e => !e.removedAt && cutoff && pledgeStart(e) > cutoff), [book, cutoff]);
  const removed = useMemo(() => book.filter(e => e.removedAt && (!cutoff || e.removedAt <= cutoff)), [book, cutoff]);
  const matches = useMemo(() => matchPledgeBook(active, cutRows), [active, cutRows]);
  const tranches = useMemo(() => pledgeTranches(book), [book]);
  const pledgedRows = useMemo(() => new Set(matchPledgeBook(book.filter(e => !e.removedAt), cutRows).map(m => m.row).filter(Boolean) as StandardLoan[]), [book, cutRows]);
  const counts = useMemo(() => ({
    found: matches.filter(m => m.status === 'encontrado').length,
    missing: matches.filter(m => m.status === 'no_aparece').length,
    paid: matches.filter(m => m.status === 'liquidado').length,
    collateral: matches.reduce((s, m) => s + m.collateral, 0),
    partial: active.filter(e => pledgeMode(e) !== 'total').length,
  }), [matches, active]);
  const q = search.toLocaleLowerCase('es-MX');
  const visible = matches.filter(m => (!onlyFlags || m.status !== 'encontrado') && `${m.entry.loanId || ''} ${m.entry.client || ''} ${m.entry.tranche || ''}`.toLocaleLowerCase('es-MX').includes(q));
  const candidates = useMemo(() => cutRows.filter(r => !pledgedRows.has(r) && (!r.source_granularity || r.source_granularity === 'loan') && (r.outstanding_balance ?? 0) > 0), [cutRows, pledgedRows]);
  const aq = addSearch.toLocaleLowerCase('es-MX');
  const candidateHits = candidates.filter(r => !aq || `${r.loan_id || ''} ${r.client || ''} ${r.loan_type || ''} ${r.state || ''}`.toLocaleLowerCase('es-MX').includes(aq));
  const pickedBalance = [...picked].reduce((s, r) => s + (r.outstanding_balance ?? 0), 0);

  const apply = async (next: PledgeEntry[]) => { setBusy(true); try { await onChange(next); } finally { setBusy(false); } };
  const patch = (key: string, update: Partial<PledgeEntry>) => apply(book.map(e => e.key === key ? { ...e, ...update } : e));
  const addPicked = async () => {
    const from = trancheDate || cutoff;
    await apply([...book, ...[...picked].map(r => pledgeEntryFromRow(r, cutoff, { effectiveFrom: from, tranche: trancheLabel.trim() || undefined }))]);
    setPicked(new Set()); setAdding(false); setAddSearch('');
  };
  const togglePick = (rows: StandardLoan[], on: boolean) => setPicked(old => { const next = new Set(old); rows.forEach(r => on ? next.add(r) : next.delete(r)); return next; });
  const off = disabled || busy;

  return <section className="rounded-xl border border-slate-200 p-3 space-y-3">
    <div className="flex flex-wrap items-center justify-between gap-2">
      <p className="text-xs font-black text-slate-700 uppercase tracking-widest">Cartera prendada al {cutoff || 'corte'} · {active.length} créditos</p>
      <button type="button" disabled={off || !cutRows.length} onClick={() => setAdding(a => !a)} className="rounded-lg bg-indigo-600 px-3 py-1.5 text-xs font-bold text-white disabled:opacity-40">{adding ? 'Cerrar' : '+ Agregar créditos (ampliación)'}</button>
    </div>
    <p className="text-[11px] text-slate-500 tabular-nums">{counts.found} en el tape · <span className={counts.missing ? 'font-bold text-rose-700' : ''}>{counts.missing} no aparecen</span> · <span className={counts.paid ? 'font-bold text-amber-700' : ''}>{counts.paid} liquidados</span> · {counts.partial} con prenda parcial · colateral {money(counts.collateral)}</p>
    <p className="text-[11px] text-slate-500">Cada crédito cuenta desde su fecha de prenda (contrato o ampliación) hasta que se da de baja; la lista no se supone fija. Se cruza sola contra el loan tape de cada corte y los cortes guardados se recalculan con esta lista.</p>
    {tranches.length > 0 && <div className="flex flex-wrap gap-2">{tranches.map(t => <span key={`${t.from}|${t.label}`} className="rounded-md border border-slate-200 bg-slate-50 px-2 py-1 text-[11px] text-slate-600 tabular-nums"><b>{t.label || 'Prenda'}</b> desde {t.from || 'sin fecha'} · {t.count} créditos{t.removed ? ` · ${t.removed} de baja` : ''}</span>)}</div>}
    {legacyFrom && <p className="text-[11px] font-semibold text-indigo-700">Lista tomada de la selección del corte {legacyFrom}. Se guarda como cartera prendada al primer cambio o al guardar el corte.</p>}
    {!cutRows.length && <p className="text-[11px] font-semibold text-amber-700">Sin loan tape del corte seleccionado: no se puede cruzar la cartera prendada.</p>}
    {(counts.missing > 0 || counts.paid > 0) && <p role="alert" className="text-xs font-semibold text-rose-700">{counts.missing + counts.paid} crédito(s) prendado(s) ya no tienen saldo en este corte. Revisa si se liquidaron y dalos de baja o sustitúyelos.</p>}
    {future.length > 0 && <p className="text-[11px] text-slate-500">{future.length} crédito(s) prendados después del {cutoff}: no cuentan en este corte.</p>}

    {adding && <div className="space-y-2 rounded-lg border border-indigo-200 bg-indigo-50/40 p-3">
      <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
        <label className="text-[11px] font-bold text-slate-600">Prendado desde (contrato / ampliación)<input type="date" aria-label="Fecha de la ampliación de prenda" value={trancheDate || cutoff} onChange={e => setTrancheDate(e.target.value)} className={`${field} mt-1 w-full`} /></label>
        <label className="text-[11px] font-bold text-slate-600 sm:col-span-2">Etiqueta (opcional)<input aria-label="Etiqueta de la ampliación" value={trancheLabel} onChange={e => setTrancheLabel(e.target.value)} placeholder="Ampliación 14-10-2026" className={`${field} mt-1 w-full`} /></label>
      </div>
      <div className="flex flex-wrap items-center gap-3">
        <input aria-label="Buscar créditos del tape para agregar" value={addSearch} onChange={e => setAddSearch(e.target.value)} placeholder="Buscar crédito, cliente, producto o estado" className={`${field} min-w-[220px] flex-1 py-1.5`} />
        <button type="button" className="text-[11px] font-bold text-indigo-700" onClick={() => togglePick(candidateHits, true)}>Marcar resultados ({candidateHits.length})</button>
        <button type="button" className="text-[11px] font-bold text-slate-500" onClick={() => setPicked(new Set())}>Limpiar</button>
      </div>
      <div className="max-h-60 overflow-auto rounded-md border border-slate-100 bg-white"><table className="w-full text-xs">
        <thead className="sticky top-0 bg-slate-50 text-slate-500"><tr><th className={th} /><th className={`${th} text-left`}>Crédito</th><th className={`${th} text-left`}>Cliente</th><th className={`${th} text-left`}>Estado</th><th className={`${th} text-right`}>Saldo</th><th className={`${th} text-right`}>Días</th></tr></thead>
        <tbody>{candidateHits.slice(0, 300).map((r, i) => <tr key={i} className="border-t border-slate-100">
          <td className={td}><input type="checkbox" aria-label={`Agregar ${r.loan_id || r.client || i}`} checked={picked.has(r)} onChange={e => togglePick([r], e.target.checked)} /></td>
          <td className={`${td} font-mono`}>{r.loan_id || 'Sin ID'}</td><td className={`${td} max-w-[240px] truncate`} title={r.client || ''}>{r.client || 'Sin dato'}</td>
          <td className={td}>{r.state || 'Sin dato'}</td><td className={`${td} text-right tabular-nums`}>{money(r.outstanding_balance)}</td><td className={`${td} text-right tabular-nums`}>{r.days_overdue ?? '—'}</td>
        </tr>)}</tbody></table>
        {!candidateHits.length && <p className="px-3 py-3 text-xs text-slate-500">No hay créditos del tape sin prendar con ese filtro.</p>}
        {candidateHits.length > 300 && <p className="px-3 py-2 text-[11px] text-slate-500">Primeros 300; usa el buscador o «Marcar resultados».</p>}
      </div>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-[11px] text-slate-600 tabular-nums">{picked.size} marcados · saldo {money(pickedBalance)}</p>
        <button type="button" disabled={off || !picked.size} onClick={() => void addPicked()} className="rounded-lg bg-indigo-600 px-3 py-1.5 text-xs font-bold text-white disabled:opacity-40">Agregar {picked.size} a la prenda</button>
      </div>
    </div>}

    <div className="flex flex-wrap items-center gap-3">
      <input aria-label="Buscar en la cartera prendada" value={search} onChange={e => setSearch(e.target.value)} placeholder="Buscar en la cartera prendada" className="min-w-[220px] flex-1 rounded-lg border border-slate-200 px-2.5 py-1.5 text-xs" />
      <label className="text-xs text-slate-600 flex items-center gap-1.5"><input type="checkbox" checked={onlyFlags} onChange={e => setOnlyFlags(e.target.checked)} />Solo por revisar</label>
    </div>
    <div className="max-h-80 overflow-auto rounded-lg border border-slate-100">
      <table className="w-full text-xs">
        <thead className="sticky top-0 bg-slate-50 text-slate-500"><tr>
          <th className={`${th} text-left`}>Crédito</th><th className={`${th} text-left`}>Cliente</th><th className={`${th} text-left`}>Prendado desde</th><th className={`${th} text-right`}>Saldo del tape</th>
          <th className={`${th} text-right`}>Prenda</th><th className={`${th} text-right`}>Colateral</th><th className={`${th} text-right`}>Días</th><th className={`${th} text-left`}>Cruce</th><th className={th} />
        </tr></thead>
        <tbody>{visible.slice(0, 300).map(m => <tr key={m.entry.key} className="border-t border-slate-100">
          <td className={`${td} font-mono font-bold`}>{m.entry.loanId || 'Sin ID'}</td>
          <td className={`${td} max-w-[220px] truncate`} title={m.row?.client || m.entry.client || ''}>{m.row?.client || m.entry.client || 'Sin dato'}</td>
          <td className={td}>{editing === m.entry.key
            ? <input type="date" aria-label={`Prendado desde, crédito ${m.entry.loanId || ''}`} disabled={off} value={pledgeStart(m.entry)} onChange={e => e.target.value && void patch(m.entry.key, { effectiveFrom: e.target.value })} className={field} />
            : <span className="tabular-nums text-slate-700">{fmtDate(pledgeStart(m.entry))}</span>}
            {m.entry.tranche && <span className="block text-[10px] text-slate-400">{m.entry.tranche}</span>}</td>
          <td className={`${td} text-right tabular-nums`}>{money(m.balance)}</td>
          <td className={`${td} text-right`}>{editing === m.entry.key
            ? <PledgeInput key={`${m.entry.key}:${m.entry.pledgedPct}:${m.entry.pledgedAmount}`} entry={m.entry} disabled={off} onCommit={p => void patch(m.entry.key, p)} />
            : <span className={`tabular-nums ${pledgeMode(m.entry) === 'total' ? 'text-slate-500' : 'font-semibold text-indigo-700'}`}>{pledgeText(m.entry)}</span>}</td>
          <td className={`${td} text-right tabular-nums font-semibold`}>{money(m.collateral)}</td>
          <td className={`${td} text-right tabular-nums`}>{m.row?.days_overdue ?? '—'}</td>
          <td className={td}><span className={`inline-flex rounded-md border px-2 py-0.5 text-[10px] font-bold ${STATUS[m.status].cls}`}>{STATUS[m.status].label}</span>{m.status !== 'encontrado' && m.entry.lastSeen && <span className="ml-1.5 text-[10px] text-slate-400">visto {m.entry.lastSeen}</span>}</td>
          <td className={`${td} text-right`}><button type="button" disabled={off} onClick={() => setEditing(e => e === m.entry.key ? null : m.entry.key)} className="mr-3 text-[11px] font-bold text-indigo-700 hover:underline disabled:opacity-40">{editing === m.entry.key ? 'Listo' : 'Editar'}</button><button type="button" disabled={off} onClick={() => void patch(m.entry.key, { removedAt: cutoff })} className="text-[11px] font-bold text-rose-600 hover:underline disabled:opacity-40">Dar de baja</button></td>
        </tr>)}</tbody>
      </table>
      {!visible.length && <p className="px-3 py-3 text-xs text-slate-500">{active.length ? 'Sin créditos con estos filtros.' : 'No hay créditos prendados a esta fecha: sin lista, el colateral es todo el loan tape del corte. Usa «Agregar créditos».'}</p>}
    </div>
    {removed.length > 0 && <details className="text-xs"><summary className="cursor-pointer font-bold text-slate-600">Dados de baja ({removed.length})</summary>
      <ul className="mt-1 space-y-1">{removed.map(e => <li key={e.key} className="flex flex-wrap items-center gap-2"><span className="font-mono">{e.loanId || 'Sin ID'}</span><span className="text-slate-500">{e.client}</span><span className="text-slate-400">baja {e.removedAt}</span>
        <button type="button" disabled={off} onClick={() => void patch(e.key, { removedAt: undefined })} className="font-bold text-indigo-700 hover:underline">Reactivar</button></li>)}</ul></details>}
  </section>;
}

export default React.memo(AforoPledgeBookEditor);
