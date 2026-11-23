import React, { useState } from 'react';
import type { TransactionHistoryEvent, TransactionHistoryMeta } from '../../lib/transactionHistory';

export const TransactionHistoryEditor: React.FC<{ meta: TransactionHistoryMeta; onSave: (event: TransactionHistoryEvent) => Promise<void> }> = ({ meta, onSave }) => {
  const [type, setType] = useState<TransactionHistoryEvent['type']>('comment');
  const [date, setDate] = useState(() => { const now = new Date(); return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`; });
  const [text, setText] = useState('');
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState('');
  const save = async () => {
    if (!date || !text.trim()) { setMessage('Captura la fecha y el motivo o comentario.'); return; }
    setSaving(true); setMessage('');
    try {
      await onSave({ id: crypto.randomUUID(), date, createdAt: new Date().toISOString(), type, text });
      setText(''); setMessage('Evento guardado en el historial de esta transacción.');
    } catch (error) { setMessage(error instanceof Error ? error.message : 'No se pudo guardar el evento.'); }
    finally { setSaving(false); }
  };
  return <section className="border-t border-slate-200 px-6 py-4 space-y-3" aria-label="Default y comentarios de la transacción">
    <h4 className="text-xs font-black uppercase text-slate-600">Default y comentarios de esta transacción</h4>
    <p className="text-xs text-slate-500">Registra la fecha de ocurrencia. Una regularización conserva el default anterior. Los eventos de una línea cerrada quedan como historial.</p>
    <fieldset disabled={saving} className="grid gap-3 md:grid-cols-3">
      <label className="text-xs font-bold">Tipo de evento<select className="w-full rounded-lg border border-slate-300 bg-white p-2" value={type} onChange={e => setType(e.target.value as TransactionHistoryEvent['type'])}><option value="comment">Comentario</option><option value="default">Default</option><option value="regularizacion">Regularización</option></select></label>
      <label className="text-xs font-bold">Fecha del evento<input type="date" className="w-full rounded-lg border border-slate-300 bg-white p-2" value={date} onChange={e => setDate(e.target.value)} /></label>
      <label className="text-xs font-bold md:col-span-3">Motivo o comentario<textarea className="w-full rounded-lg border border-slate-300 bg-white p-2" rows={2} value={text} onChange={e => setText(e.target.value)} /></label>
      <button type="button" onClick={() => void save()} className="rounded-lg bg-indigo-600 px-3 py-2 text-xs font-black text-white">{saving ? 'Guardando…' : 'Registrar evento'}</button>
    </fieldset>
    {message && <p role="status" className="text-xs font-semibold text-slate-700">{message}</p>}
    <div className="space-y-2">{[...(meta.monitoringHistory || [])].sort((a, b) => b.date.localeCompare(a.date)).map(event => <div key={event.id} className={`rounded-lg border p-3 text-xs ${event.type === 'default' ? 'border-rose-200 bg-rose-50' : 'border-slate-200 bg-white'}`}><p className="font-black">{event.date} · {event.type === 'default' ? 'Default' : event.type === 'regularizacion' ? 'Regularización' : event.type === 'comment' ? 'Comentario' : event.status}</p><p className="mt-1 whitespace-pre-wrap">{event.text}</p></div>)}</div>
  </section>;
};
