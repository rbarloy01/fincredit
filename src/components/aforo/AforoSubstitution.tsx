import React, { useMemo, useState } from 'react';
import type { StandardLoan } from '../../lib/loanTapeAnalytics';
import type { AforoResult } from '../../lib/aforo';
import { matchPledgeBook, pledgeEntryFromRow, type PledgeEntry } from '../../lib/aforoPledgeBook';
import { applySubstitution, pledgeMovements, proposeReplacements, releaseSuggestions, simulateActive, type Candidate } from '../../lib/aforoSubstitution';
import { loadExportModule } from '../../lib/exportLoader';
import { reserveDownloadTarget } from '../../lib/browserDownload';
import type { SheetDef } from '../../lib/export';

interface Props {
  book: PledgeEntry[];
  active: PledgeEntry[];               // prenda activa al corte
  cutRows: StandardLoan[];             // loan tape del corte
  cutoff: string;
  current: AforoResult;                // aforo con la prenda actual
  computeFor: (pledged: PledgeEntry[]) => AforoResult;
  clientName: string;
  facilityName: string;
  disabled?: boolean;
  onApply: (next: PledgeEntry[]) => Promise<void>;
}

const money = (v: number | null | undefined) => (v === null || v === undefined ? '—' : v.toLocaleString('es-MX', { style: 'currency', currency: 'MXN', minimumFractionDigits: 2, maximumFractionDigits: 2 }));
const x2 = (v: number | null | undefined) => (v === null || v === undefined ? 'N/D' : `${v.toFixed(2)}x`);
const ddmmyyyy = (d: string) => (/^\d{4}-\d{2}-\d{2}$/.test(d) ? `${d.slice(8, 10)}-${d.slice(5, 7)}-${d.slice(0, 4)}` : d);
const th = 'px-2 py-1.5 font-bold whitespace-nowrap';
const td = 'px-2 py-1 whitespace-nowrap';
const field = 'rounded-md border border-slate-200 bg-white px-2 py-1 text-xs';
const STATUS_TEXT: Record<AforoResult['status'], string> = { cumple: 'Cumple', incumple: 'Incumple', sin_requerido: 'Sin requerido', sin_deuda: 'Sin deuda', sin_colateral: 'Sin colateral', pausado: 'Sin monitoreo', no_aplica: 'No aplica' };

function Summary({ title, r, base }: { title: string; r: AforoResult; base?: AforoResult }) {
  const delta = base && r.totals.eligible - base.totals.eligible;
  return (
    <div className={`rounded-lg border p-3 ${r.status === 'incumple' ? 'border-rose-200 bg-rose-50/50' : r.status === 'cumple' ? 'border-emerald-200 bg-emerald-50/40' : 'border-slate-200 bg-white'}`}>
      <p className="text-[10px] font-black uppercase text-slate-500">{title}</p>
      <p className="text-xl font-black text-slate-900">{x2(r.ratio)} <span className={`text-xs font-black ${r.status === 'incumple' ? 'text-rose-700' : r.status === 'cumple' ? 'text-emerald-700' : 'text-slate-500'}`}>{STATUS_TEXT[r.status]}</span></p>
      <p className="text-[11px] text-slate-600 tabular-nums">Elegible {money(r.totals.eligible)}{delta ? <span className={delta > 0 ? 'text-emerald-700' : 'text-rose-700'}> ({delta > 0 ? '+' : ''}{money(delta)})</span> : null}</p>
      <p className="text-[11px] text-slate-600 tabular-nums">Requerido {money(r.requiredCollateral)} · {r.excess === null ? '' : r.excess >= 0 ? `sobra ${money(r.excess)}` : `falta ${money(-r.excess)}`}</p>
      <p className="text-[11px] text-slate-500 tabular-nums">{r.totals.loans} créditos prendados</p>
    </div>
  );
}

function AforoSubstitution({ book, active, cutRows, cutoff, current, computeFor, clientName, facilityName, disabled, onApply }: Props) {
  const [open, setOpen] = useState(false);
  const [release, setRelease] = useState<Set<string>>(new Set());
  const [add, setAdd] = useState<Set<StandardLoan>>(new Set());
  const [date, setDate] = useState('');
  const [label, setLabel] = useState('');
  const [reason, setReason] = useState('');
  const [qOut, setQOut] = useState('');
  const [qIn, setQIn] = useState('');
  const [onlyEligible, setOnlyEligible] = useState(true);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState('');
  const day = date || cutoff;
  const tag = label.trim() || `Sustitución ${ddmmyyyy(day)}`;

  const matches = useMemo(() => matchPledgeBook(active, cutRows), [active, cutRows]);
  const suggestions = useMemo(() => releaseSuggestions(active, current.rows), [active, current.rows]);
  // Candidatos: créditos del tape con saldo que hoy no están prendados (ni activos ni futuros), evaluados con los mismos criterios.
  const candidates = useMemo<Candidate[]>(() => {
    if (!open) return [];
    const pledgedRows = new Set(matchPledgeBook(book.filter(e => !e.removedAt), cutRows).map(m => m.row).filter(Boolean) as StandardLoan[]);
    const rows = cutRows.filter(r => !pledgedRows.has(r) && (!r.source_granularity || r.source_granularity === 'loan') && (r.outstanding_balance ?? 0) > 0);
    if (!rows.length) return [];
    const res = computeFor(rows.map(r => pledgeEntryFromRow(r, cutoff, { effectiveFrom: cutoff })));
    return rows.map((row, i) => ({ row, collateral: res.rows[i]?.collateral ?? 0, eligible: res.rows[i]?.status === 'elegible' }));
  }, [open, book, cutRows, cutoff, computeFor]);
  const candidateBy = useMemo(() => new Map(candidates.map(c => [c.row, c])), [candidates]);

  const plan = { date: day, label: tag, reason, release: [...release], add: [...add] };
  const after = useMemo(() => (release.size || add.size ? computeFor(simulateActive(active, plan, cutoff)) : current), [release, add, active, cutoff, current, computeFor]); // eslint-disable-line react-hooks/exhaustive-deps
  const releasedEligible = useMemo(() => current.rows.reduce((s, r, i) => s + (release.has(active[i]?.key) && r.status === 'elegible' ? r.collateral : 0), 0), [current.rows, release, active]);
  const addCollateral = [...add].reduce((s, r) => s + (candidateBy.get(r)?.collateral ?? 0), 0);

  const lo = (s: string) => s.toLocaleLowerCase('es-MX');
  const outRows = matches.map((m, i) => ({ m, row: current.rows[i] })).filter(({ m }) => !qOut || lo(`${m.entry.loanId || ''} ${m.entry.client || ''} ${m.row?.client || ''}`).includes(lo(qOut)));
  const inRows = candidates.filter(c => (!onlyEligible || c.eligible) && (!qIn || lo(`${c.row.loan_id || ''} ${c.row.client || ''} ${c.row.loan_type || ''} ${c.row.state || ''}`).includes(lo(qIn))))
    .sort((a, b) => Number(b.eligible) - Number(a.eligible) || (a.row.days_overdue ?? 0) - (b.row.days_overdue ?? 0) || b.collateral - a.collateral);

  const propose = () => {
    const base = computeFor(simulateActive(active, { release: [...release], add: [] }, cutoff));
    const target = base.requiredCollateral !== null ? base.requiredCollateral - base.totals.eligible : releasedEligible;
    const picked = proposeReplacements(candidates.filter(c => !add.has(c.row)), target - addCollateral);
    if (!picked.length) { setMsg(target - addCollateral > 0 ? 'No hay créditos elegibles sin prendar para cubrir el faltante.' : 'Con lo marcado ya se cubre el requerido; no hace falta agregar más.'); return; }
    setAdd(old => new Set([...old, ...picked])); setMsg(`Se propusieron ${picked.length} créditos elegibles. Revisa la cobertura resultante antes de aplicar.`);
  };

  const toggle = <T,>(set: React.Dispatch<React.SetStateAction<Set<T>>>, v: T, on: boolean) => set(old => { const n = new Set(old); on ? n.add(v) : n.delete(v); return n; });

  const anexo = async () => {
    const target = reserveDownloadTarget();
    const outList = matches.filter(m => release.has(m.entry.key));
    const sheets: SheetDef[] = [
      { name: 'Resumen', colWidths: [36, 26], rows: [
        [`SUSTITUCIÓN DE CARTERA PRENDADA — ${clientName} · ${facilityName}`],
        ['Movimiento', tag], ['Fecha', day], ['Corte del loan tape', cutoff], ['Motivo', reason || 'Sin dato'], [],
        ['Créditos liberados', outList.length], ['Saldo liberado', outList.reduce((s, m) => s + (m.balance ?? 0), 0)],
        ['Créditos nuevos', add.size], ['Saldo nuevo', [...add].reduce((s, r) => s + (r.outstanding_balance ?? 0), 0)], [],
        ['Aforo antes', current.ratio === null ? 'N/D' : Number(current.ratio.toFixed(2))], ['Aforo después', after.ratio === null ? 'N/D' : Number(after.ratio.toFixed(2))],
        ['Colateral elegible antes', current.totals.eligible], ['Colateral elegible después', after.totals.eligible], ['Colateral requerido', current.requiredCollateral ?? 'N/D'],
      ] },
      { name: 'Liberados', colWidths: [18, 40, 18, 10, 40], rows: [['Crédito', 'Acreditado', 'Saldo al corte', 'Días', 'Motivo'],
        ...outList.map(m => [m.entry.loanId || 'Sin ID', m.row?.client || m.entry.client || 'Sin dato', m.balance ?? 'Sin dato', m.row?.days_overdue ?? 'Sin dato', suggestions.get(m.entry.key) || reason || 'Sin dato'])] },
      { name: 'Nuevos (anexo)', colWidths: [18, 40, 16, 16, 14, 14, 12, 10, 18], rows: [['Crédito', 'Acreditado', 'Producto', 'Estado', 'Otorgamiento', 'Vencimiento', 'Tasa', 'Días', 'Saldo al corte'],
        ...[...add].map(r => [r.loan_id || 'Sin ID', r.client || 'Sin dato', r.loan_type || 'Sin dato', r.state || 'Sin dato', r.start_date || 'Sin dato', r.end_date || 'Sin dato', r.interest_rate ?? 'Sin dato', r.days_overdue ?? 'Sin dato', r.outstanding_balance ?? 'Sin dato'])] },
    ];
    const { exportToExcel } = await loadExportModule();
    await exportToExcel(sheets, `Sustitucion_prenda_${clientName}_${day}`, target);
  };

  const apply = async () => {
    setBusy(true); setMsg('');
    try {
      await onApply(applySubstitution(book, plan, cutoff));
      setMsg(`✓ ${tag} aplicada: ${release.size} liberados, ${add.size} nuevos.`);
      setRelease(new Set()); setAdd(new Set()); setReason('');
    } catch (e: any) { setMsg(`No se pudo aplicar la sustitución: ${e?.message || e}`); }
    finally { setBusy(false); }
  };

  const moves = useMemo(() => pledgeMovements(book).filter(m => m.released.length || m.label !== 'Prenda inicial'), [book]);
  const off = disabled || busy;

  return (
    <section className="rounded-xl border border-violet-200 bg-violet-50/20 p-3 space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <p className="text-xs font-black text-violet-900 uppercase tracking-widest">Sustitución de prenda</p>
          <p className="text-[11px] text-slate-600">Saca créditos de la prenda y mete otros en un solo movimiento, viendo el aforo antes y después. {suggestions.size > 0 && <b className="text-rose-700">{suggestions.size} prendado(s) ya no cuentan como elegibles.</b>}</p>
        </div>
        <button type="button" disabled={off || !cutRows.length} onClick={() => setOpen(o => !o)} className="rounded-lg bg-violet-700 px-3 py-1.5 text-xs font-bold text-white disabled:opacity-40">{open ? 'Cerrar' : 'Preparar sustitución'}</button>
      </div>

      {open && <>
        <div className="grid grid-cols-1 gap-2 sm:grid-cols-4">
          <label className="text-[11px] font-bold text-slate-600">Fecha del movimiento<input type="date" aria-label="Fecha de la sustitución" value={day} onChange={e => setDate(e.target.value)} className={`${field} mt-1 w-full`} /></label>
          <label className="text-[11px] font-bold text-slate-600">Etiqueta<input aria-label="Etiqueta de la sustitución" value={label} onChange={e => setLabel(e.target.value)} placeholder={`Sustitución ${ddmmyyyy(day)}`} className={`${field} mt-1 w-full`} /></label>
          <label className="text-[11px] font-bold text-slate-600 sm:col-span-2">Motivo<input aria-label="Motivo de la sustitución" value={reason} onChange={e => setReason(e.target.value)} placeholder="Créditos liquidados / en mora; se reponen con cartera elegible" className={`${field} mt-1 w-full`} /></label>
        </div>

        <div className="grid grid-cols-1 gap-2 md:grid-cols-2">
          <Summary title={`Aforo actual al ${cutoff}`} r={current} />
          <Summary title={`Después de la sustitución (${release.size} fuera · ${add.size} dentro)`} r={after} base={current} />
        </div>

        <div className="grid grid-cols-1 gap-3 xl:grid-cols-2">
          <div className="rounded-lg border border-slate-200 bg-white p-2 space-y-2">
            <div className="flex flex-wrap items-center gap-2">
              <p className="text-[11px] font-black text-rose-800">SACAR DE LA PRENDA</p>
              <input aria-label="Buscar en la prenda" value={qOut} onChange={e => setQOut(e.target.value)} placeholder="Buscar crédito o cliente" className={`${field} flex-1 min-w-[140px]`} />
              <button type="button" disabled={!suggestions.size} onClick={() => setRelease(new Set(suggestions.keys()))} className="text-[11px] font-bold text-rose-700 disabled:opacity-40">Marcar sugeridos ({suggestions.size})</button>
              <button type="button" onClick={() => setRelease(new Set())} className="text-[11px] font-bold text-slate-500">Limpiar</button>
            </div>
            <div className="max-h-72 overflow-auto"><table className="w-full text-xs">
              <thead className="sticky top-0 bg-slate-50 text-slate-500"><tr><th className={th} /><th className={`${th} text-left`}>Crédito</th><th className={`${th} text-left`}>Cliente</th><th className={`${th} text-right`}>Colateral</th><th className={`${th} text-right`}>Días</th><th className={`${th} text-left`}>Por qué</th></tr></thead>
              <tbody>{outRows.slice(0, 400).map(({ m, row }) => (
                <tr key={m.entry.key} className={`border-t border-slate-100 ${release.has(m.entry.key) ? 'bg-rose-50' : ''}`}>
                  <td className={td}><input type="checkbox" aria-label={`Sacar ${m.entry.loanId || ''}`} checked={release.has(m.entry.key)} onChange={e => toggle(setRelease, m.entry.key, e.target.checked)} /></td>
                  <td className={`${td} font-mono`}>{m.entry.loanId || 'Sin ID'}</td>
                  <td className={`${td} max-w-[180px] truncate`} title={m.row?.client || m.entry.client || ''}>{m.row?.client || m.entry.client || 'Sin dato'}</td>
                  <td className={`${td} text-right tabular-nums`}>{money(row?.collateral ?? m.collateral)}</td>
                  <td className={`${td} text-right tabular-nums`}>{m.row?.days_overdue ?? '—'}</td>
                  <td className={`${td} max-w-[200px] truncate ${suggestions.has(m.entry.key) ? 'font-semibold text-rose-700' : 'text-slate-400'}`} title={suggestions.get(m.entry.key) || ''}>{suggestions.get(m.entry.key) || 'Elegible'}</td>
                </tr>
              ))}</tbody>
            </table></div>
          </div>

          <div className="rounded-lg border border-slate-200 bg-white p-2 space-y-2">
            <div className="flex flex-wrap items-center gap-2">
              <p className="text-[11px] font-black text-emerald-800">METER A LA PRENDA</p>
              <input aria-label="Buscar créditos para meter" value={qIn} onChange={e => setQIn(e.target.value)} placeholder="Buscar crédito, cliente, producto o estado" className={`${field} flex-1 min-w-[140px]`} />
              <label className="text-[11px] text-slate-600 flex items-center gap-1"><input type="checkbox" checked={onlyEligible} onChange={e => setOnlyEligible(e.target.checked)} />Solo elegibles</label>
              <button type="button" disabled={!candidates.length} onClick={propose} className="text-[11px] font-bold text-emerald-700 disabled:opacity-40">Proponer reemplazos</button>
              <button type="button" onClick={() => setAdd(new Set())} className="text-[11px] font-bold text-slate-500">Limpiar</button>
            </div>
            <div className="max-h-72 overflow-auto"><table className="w-full text-xs">
              <thead className="sticky top-0 bg-slate-50 text-slate-500"><tr><th className={th} /><th className={`${th} text-left`}>Crédito</th><th className={`${th} text-left`}>Cliente</th><th className={`${th} text-left`}>Estado</th><th className={`${th} text-right`}>Saldo</th><th className={`${th} text-right`}>Días</th><th className={`${th} text-left`}>Elegible</th></tr></thead>
              <tbody>{inRows.slice(0, 400).map((c, i) => (
                <tr key={i} className={`border-t border-slate-100 ${add.has(c.row) ? 'bg-emerald-50' : ''}`}>
                  <td className={td}><input type="checkbox" aria-label={`Meter ${c.row.loan_id || ''}`} checked={add.has(c.row)} onChange={e => toggle(setAdd, c.row, e.target.checked)} /></td>
                  <td className={`${td} font-mono`}>{c.row.loan_id || 'Sin ID'}</td>
                  <td className={`${td} max-w-[180px] truncate`} title={c.row.client || ''}>{c.row.client || 'Sin dato'}</td>
                  <td className={td}>{c.row.state || 'Sin dato'}</td>
                  <td className={`${td} text-right tabular-nums`}>{money(c.row.outstanding_balance)}</td>
                  <td className={`${td} text-right tabular-nums`}>{c.row.days_overdue ?? '—'}</td>
                  <td className={td}>{c.eligible ? <span className="font-bold text-emerald-700">Sí</span> : <span className="text-rose-700">No</span>}</td>
                </tr>
              ))}</tbody>
            </table>
            {!inRows.length && <p className="px-2 py-3 text-xs text-slate-500">No hay créditos del tape sin prendar con ese filtro.</p>}</div>
            <p className="text-[11px] text-slate-500 tabular-nums">{candidates.filter(c => c.eligible).length} elegibles sin prendar de {candidates.length} · marcados {add.size} por {money(addCollateral)}</p>
          </div>
        </div>

        {msg && <p className={`text-xs font-semibold ${msg.startsWith('✓') ? 'text-emerald-700' : 'text-amber-700'}`}>{msg}</p>}
        {after.status === 'incumple' && (release.size > 0 || add.size > 0) && <p role="alert" className="text-xs font-bold text-rose-700">Con este movimiento el aforo quedaría por debajo del requerido.</p>}
        <div className="flex flex-wrap items-center justify-end gap-2">
          <button type="button" disabled={!release.size && !add.size} onClick={() => void anexo()} className="rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-bold text-slate-700 disabled:opacity-40">Descargar anexo (Excel)</button>
          <button type="button" disabled={off || (!release.size && !add.size)} onClick={() => void apply()} className="rounded-lg bg-violet-700 px-3 py-1.5 text-xs font-bold text-white disabled:opacity-40">Aplicar sustitución ({release.size} fuera · {add.size} dentro)</button>
        </div>
      </>}

      {moves.length > 0 && <details className="text-xs" open={open}>
        <summary className="cursor-pointer font-bold text-slate-600">Bitácora de movimientos de prenda ({moves.length})</summary>
        <ul className="mt-2 space-y-1">{moves.map(m => (
          <li key={`${m.date}|${m.label}`} className="flex flex-wrap gap-2 tabular-nums"><span className="font-mono text-slate-500">{m.date || 'sin fecha'}</span><b>{m.label}</b>
            {m.added.length > 0 && <span className="text-emerald-700">+{m.added.length} créditos</span>}{m.released.length > 0 && <span className="text-rose-700">−{m.released.length} liberados</span>}</li>
        ))}</ul>
      </details>}
    </section>
  );
}

export default React.memo(AforoSubstitution);
