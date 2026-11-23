// Bitácora de comentarios por línea (Company Overview): notas internas y comentarios del analista de cada periodo.
// Las notas internas nunca salen en el reporte; el comentario del analista es el que va en la primera hoja.
import React, { useEffect, useMemo, useState } from 'react';
import type { Client, Transaction } from '../../db/index';
import { addInternalNote, loadLineComments, removeLineComment, saveLineComments, sortLineComments, type LineComment } from '../../lib/lineComments';

const MONTHS = ['ENE', 'FEB', 'MAR', 'ABR', 'MAY', 'JUN', 'JUL', 'AGO', 'SEP', 'OCT', 'NOV', 'DIC'];
const periodLabel = (p: string) => /^\d{4}-\d{2}$/.test(p) ? `${MONTHS[Number(p.slice(5, 7)) - 1]} ${p.slice(2, 4)}` : p;
const currentMonth = () => new Date().toISOString().slice(0, 7);

export default function LineCommentsLog({ client, transactions }: { client: Client; transactions: Transaction[] }) {
  const [comments, setComments] = useState<LineComment[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [error, setError] = useState('');
  const [facility, setFacility] = useState<string>('all');
  const [kind, setKind] = useState<'all' | 'interno' | 'analista'>('all');
  const [draft, setDraft] = useState({ transactionId: transactions.find(t => !t.monitoringPaused)?.id || transactions[0]?.id || '', period: client.lastPeriod?.slice(0, 7) || currentMonth(), text: '' });

  useEffect(() => {
    let active = true;
    loadLineComments(client.id).then(list => { if (active) { setComments(list); setLoaded(true); } }).catch(() => { if (active) { setError('No se pudo cargar la bitácora.'); setLoaded(true); } });
    return () => { active = false; };
  }, [client.id]);

  const persist = async (next: LineComment[]) => {
    setComments(next);
    try { await saveLineComments(client.id, next); setError(''); } catch { setError('No se pudo guardar. Revisa tu conexión y vuelve a intentar.'); }
  };
  const txName = (id: string) => transactions.find(t => t.id === id)?.name || (id ? 'Facility sin nombre' : 'General del cliente');
  const visible = useMemo(() => sortLineComments(comments.filter(c => (facility === 'all' || (c.transactionId || '') === facility) && (kind === 'all' || c.kind === kind))), [comments, facility, kind]);

  return (
    <div className="bg-white border border-slate-200 rounded-2xl p-6">
      <div className="flex flex-wrap items-start justify-between gap-3 mb-4">
        <div>
          <h3 className="text-base font-black text-slate-900">Bitácora de comentarios por línea</h3>
          <p className="text-sm text-slate-500 mt-1">Notas internas (cuantitativas o de la app; no salen en el reporte) y el comentario del analista de cada periodo (el que va en la primera hoja del reporte).</p>
        </div>
        <div className="flex gap-2">
          <select value={facility} onChange={e => setFacility(e.target.value)} className="text-xs font-bold border border-slate-200 rounded-lg px-2 py-1.5 bg-slate-50">
            <option value="all">Todas las líneas</option>
            {transactions.map(t => <option key={t.id} value={t.id}>{t.name}</option>)}
          </select>
          <select value={kind} onChange={e => setKind(e.target.value as typeof kind)} className="text-xs font-bold border border-slate-200 rounded-lg px-2 py-1.5 bg-slate-50">
            <option value="all">Todos</option>
            <option value="interno">Internos</option>
            <option value="analista">Analista (reporte)</option>
          </select>
        </div>
      </div>

      <div className="rounded-xl border border-amber-200 bg-amber-50/60 p-4 mb-4">
        <p className="text-xs font-black text-amber-900 uppercase tracking-widest mb-2">Nueva nota interna</p>
        <div className="flex flex-wrap gap-2 mb-2">
          <select value={draft.transactionId} onChange={e => setDraft({ ...draft, transactionId: e.target.value })} className="text-xs font-bold border border-amber-200 rounded-lg px-2 py-1.5 bg-white">
            {transactions.length === 0 && <option value="">General del cliente</option>}
            {transactions.map(t => <option key={t.id} value={t.id}>{t.name}</option>)}
          </select>
          <input type="month" value={draft.period} onChange={e => setDraft({ ...draft, period: e.target.value })} className="text-xs font-bold border border-amber-200 rounded-lg px-2 py-1.5 bg-white" />
        </div>
        <textarea value={draft.text} onChange={e => setDraft({ ...draft, text: e.target.value })} rows={3} placeholder="Nota interna" className="w-full bg-white border border-amber-200 rounded-lg px-3 py-2 text-sm text-slate-800 resize-y focus:outline-none focus:ring-2 focus:ring-amber-400" />
        <div className="flex justify-end mt-2">
          <button
            type="button"
            disabled={!draft.text.trim() || !/^\d{4}-\d{2}$/.test(draft.period)}
            onClick={() => { void persist(addInternalNote(comments, { transactionId: draft.transactionId, period: draft.period, text: draft.text, author: client.analystName || 'Analista' })); setDraft({ ...draft, text: '' }); }}
            className="text-xs font-bold bg-amber-600 disabled:bg-amber-300 text-white rounded-lg px-3 py-1.5"
          >
            Guardar nota interna
          </button>
        </div>
      </div>

      {error && <p role="alert" className="text-xs font-bold text-rose-700 mb-2">{error}</p>}
      {!loaded ? <p className="text-sm text-slate-400">Cargando…</p> : visible.length === 0 ? <p className="text-sm text-slate-400">Sin comentarios registrados.</p> : (
        <div className="space-y-2">
          {visible.map(c => (
            <div key={c.id} className={`rounded-lg border px-3 py-2 ${c.kind === 'interno' ? 'border-amber-200 bg-amber-50/60' : 'border-slate-200 bg-slate-50'}`}>
              <div className="flex flex-wrap items-center gap-2 mb-1 text-[11px]">
                <span className="font-black text-slate-700">{periodLabel(c.period)}</span>
                <span className="font-bold text-slate-500">{txName(c.transactionId)}</span>
                <span className={`font-black px-1.5 rounded ${c.kind === 'interno' ? 'bg-amber-200 text-amber-900' : 'bg-indigo-100 text-indigo-800'}`}>{c.kind === 'interno' ? 'Interno' : 'Analista · reporte'}</span>
                <span className="text-slate-400">{c.author} · {c.updatedAt.slice(0, 10)}</span>
                <button type="button" onClick={() => { if (confirm('¿Borrar este comentario?')) void persist(removeLineComment(comments, c.id)); }} className="ml-auto font-bold text-rose-600">Borrar</button>
              </div>
              <p className="text-xs text-slate-700 whitespace-pre-wrap leading-relaxed">{c.text}</p>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
