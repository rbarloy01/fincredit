import React, { useEffect, useMemo, useState } from 'react';
import { Users, X } from 'lucide-react';
import { db, type Transaction } from '../../db/index';
import type { FacilityDisposition } from '../../lib/facilityLife';
import {
  coBorrowerLinksKey, coBorrowersKey, splitFacility, syncCoBorrowerLinks,
  type CoBorrowerLink, type CoBorrowerMap, type FacilitySplit,
} from '../../lib/coBorrowers';

const money = (n: number, currency: string) => `${n.toLocaleString('es-MX', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} ${currency}`;

// Guarda la lista de co-acreditados de una facility en el titular y mantiene el vínculo en cada co-acreditado (alta/baja).
export async function saveFacilityCoBorrowers(ownerClientId: string, transactionId: string, current: CoBorrowerMap, nextIds: string[]): Promise<CoBorrowerMap> {
  const before = current[transactionId] || [];
  const next = { ...current, [transactionId]: nextIds };
  if (!nextIds.length) delete next[transactionId];
  await db.setClientSetting(ownerClientId, coBorrowersKey(ownerClientId), next);
  const link = { ownerClientId, transactionId };
  const touched = [...new Set([...before, ...nextIds])];
  await Promise.all(touched.map(async id => {
    const links = await db.getClientSetting<CoBorrowerLink[]>(id, coBorrowerLinksKey(id), []);
    await db.setClientSetting(id, coBorrowerLinksKey(id), syncCoBorrowerLinks(links, link, nextIds.includes(id)));
  }));
  return next;
}

export const SplitTable: React.FC<{ split: FacilitySplit; currency: string; names: Record<string, string> }> = ({ split, currency, names }) => (
  <div className="space-y-1">
    <table className="w-full text-xs">
      <thead>
        <tr className="text-[10px] uppercase tracking-wider text-slate-500">
          <th className="text-left py-1">Acreditado</th><th className="text-right py-1">Dispuso (histórico)</th><th className="text-right py-1">Saldo vigente</th><th className="text-right py-1">% del saldo</th>
        </tr>
      </thead>
      <tbody>
        {split.shares.map(s => (
          <tr key={s.clientId} className="border-t border-slate-100">
            <td className="py-1 font-semibold text-slate-700">{names[s.clientId] || 'Cliente sin nombre'}{s.isOwner ? ' · titular' : ''}</td>
            <td className="py-1 text-right tabular-nums">{money(s.disbursed, currency)}</td>
            <td className="py-1 text-right tabular-nums">{money(s.outstanding, currency)}</td>
            <td className="py-1 text-right tabular-nums">{s.share === null ? 'sin dato' : `${(s.share * 100).toFixed(2)}%`}</td>
          </tr>
        ))}
        <tr className="border-t border-slate-300 font-black text-slate-800">
          <td className="py-1">Total facility (se cuenta una vez)</td>
          <td />
          <td className={`py-1 text-right tabular-nums ${split.capped ? 'text-rose-700' : ''}`}>{money(split.outstanding, currency)}</td>
          <td className="py-1 text-right tabular-nums">de {money(split.authorized, currency)}</td>
        </tr>
      </tbody>
    </table>
    {split.notes.map((n, i) => <p key={i} className={`text-[11px] ${split.capped ? 'text-rose-700' : 'text-amber-700'}`}>{n}</p>)}
  </div>
);

interface Props {
  ownerClientId: string;
  tx: Transaction;
  dispositions: FacilityDisposition[];
  coBorrowers: CoBorrowerMap;
  clients: Array<{ id: string; name: string }>;
  onChange: (next: CoBorrowerMap) => void;
}

const CoBorrowersEditor: React.FC<Props> = ({ ownerClientId, tx, dispositions, coBorrowers, clients, onChange }) => {
  const [saving, setSaving] = useState(false);
  const [pick, setPick] = useState('');
  const ids = coBorrowers[tx.id] || [];
  const names = useMemo(() => Object.fromEntries(clients.map(c => [c.id, c.name])), [clients]);
  const split = useMemo(() => splitFacility(tx, dispositions, ownerClientId, ids), [tx, dispositions, ownerClientId, ids]);
  const save = async (next: string[]) => {
    setSaving(true);
    try { onChange(await saveFacilityCoBorrowers(ownerClientId, tx.id, coBorrowers, next)); }
    catch (e: any) { alert(`No se pudieron guardar los co-acreditados: ${e?.message || e}`); }
    finally { setSaving(false); setPick(''); }
  };
  return (
    <div className="bg-white border border-slate-200 rounded-xl p-4 space-y-3">
      <div className="flex items-start justify-between gap-3 flex-wrap">
        <div>
          <p className="text-xs font-black text-slate-700 uppercase tracking-widest flex items-center gap-1.5"><Users className="w-3.5 h-3.5" />Co-acreditados</p>
          <p className="text-xs text-slate-400 mt-0.5">Clientes que comparten esta línea. En cada disposición indica quién dispuso: la deuda se reparte por lo dispuesto y entre todos nunca suma más que la línea. Se monitorean juntos en el reporte.</p>
        </div>
        <div className="flex items-center gap-2">
          <select value={pick} disabled={saving} onChange={e => setPick(e.target.value)} className="bg-slate-50 border border-slate-200 rounded-lg px-2 py-1.5 text-xs">
            <option value="">Agregar co-acreditado…</option>
            {clients.filter(c => c.id !== ownerClientId && !ids.includes(c.id)).map(c => <option key={c.id} value={c.id}>{c.name}</option>)}
          </select>
          <button disabled={!pick || saving} onClick={() => void save([...ids, pick])} className="text-xs bg-indigo-600 text-white px-3 py-1.5 rounded-lg font-bold disabled:opacity-40">Agregar</button>
        </div>
      </div>
      {ids.length === 0 ? <p className="text-xs text-slate-400">Sin co-acreditados: la facility es solo del titular.</p> : (
        <>
          <div className="flex flex-wrap gap-2">
            {ids.map(id => (
              <span key={id} className="flex items-center gap-1 text-xs bg-indigo-50 text-indigo-700 font-semibold px-2 py-1 rounded-md">
                {names[id] || 'Cliente no encontrado'}
                <button disabled={saving} onClick={() => void save(ids.filter(x => x !== id))} title="Quitar co-acreditado" className="hover:text-rose-600"><X className="w-3 h-3" /></button>
              </span>
            ))}
          </div>
          <SplitTable split={split} currency={tx.currency} names={names} />
        </>
      )}
    </div>
  );
};

export default CoBorrowersEditor;

// Facilities de otros clientes donde este cliente es co-acreditado (solo lectura: se editan en el titular).
export const SharedFacilities: React.FC<{ clientId: string; clients: Array<{ id: string; name: string }> }> = ({ clientId, clients }) => {
  const [rows, setRows] = useState<Array<{ tx: Transaction; split: FacilitySplit }>>([]);
  const [error, setError] = useState('');
  const names = useMemo(() => Object.fromEntries(clients.map(c => [c.id, c.name])), [clients]);
  useEffect(() => {
    let active = true;
    setRows([]); setError('');
    loadSharedFacilities(clientId).then(r => { if (active) setRows(r); }).catch(() => { if (active) setError('No se pudieron cargar las facilities compartidas.'); });
    return () => { active = false; };
  }, [clientId]);
  if (!rows.length && !error) return null;
  return (
    <div className="bg-indigo-50/40 border border-indigo-100 rounded-2xl p-4 space-y-3">
      <p className="text-xs font-black text-slate-700 uppercase tracking-widest flex items-center gap-1.5"><Users className="w-3.5 h-3.5" />Facilities donde es co-acreditado</p>
      {error && <p className="text-xs text-rose-700">{error}</p>}
      {rows.map(({ tx, split }) => (
        <div key={tx.id} className="bg-white border border-slate-200 rounded-xl p-3 space-y-2">
          <p className="text-sm font-black text-slate-800">{tx.name} <span className="text-xs font-semibold text-slate-500">· titular {names[split.ownerClientId] || 'sin nombre'} · {tx.creditType}</span></p>
          <SplitTable split={split} currency={tx.currency} names={names} />
          <p className="text-[11px] text-slate-400">Se edita en las Transacciones del titular.</p>
        </div>
      ))}
    </div>
  );
};

export async function loadSharedFacilities(clientId: string): Promise<Array<{ tx: Transaction; split: FacilitySplit }>> {
  const links = await db.getClientSetting<CoBorrowerLink[]>(clientId, coBorrowerLinksKey(clientId), []);
  const owners = [...new Set(links.map(l => l.ownerClientId))];
  const perOwner = await Promise.all(owners.map(async owner => {
    const [txs, dispositions, map] = await Promise.all([
      db.getTransactions(owner),
      db.getClientSetting<Record<string, FacilityDisposition[]>>(owner, `finmonitor_transaction_dispositions_${owner}`, {}),
      db.getClientSetting<CoBorrowerMap>(owner, coBorrowersKey(owner), {}),
    ]);
    return links.filter(l => l.ownerClientId === owner).flatMap(l => {
      const tx = txs.find(t => t.id === l.transactionId);
      // Vínculo viejo (la facility se borró o ya no lo lista): no se muestra.
      if (!tx || !(map[tx.id] || []).includes(clientId)) return [];
      return [{ tx, split: splitFacility(tx, dispositions[tx.id] || [], owner, map[tx.id] || []) }];
    });
  }));
  return perOwner.flat();
}
