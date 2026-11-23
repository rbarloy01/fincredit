import React, { useMemo, useState } from 'react';
import type { StandardLoan } from '../../lib/loanTapeAnalytics';

interface Props {
  rows: StandardLoan[];
  selected: number[] | null;
  onChange: (indexes: number[] | null) => void;
  disabled?: boolean;
}

function AforoCollateralSelector({ rows, selected, onChange, disabled }: Props) {
  const [search, setSearch] = useState('');
  const selectedSet = useMemo(() => new Set(selected ?? rows.map((_, i) => i)), [rows, selected]);
  const filtered = useMemo(() => rows.map((row, index) => ({ row, index })).filter(({ row }) =>
    `${row.loan_id || ''} ${row.client || ''} ${row.loan_type || ''}`.toLocaleLowerCase('es-MX').includes(search.toLocaleLowerCase('es-MX'))), [rows, search]);
  const toggle = (indexes: number[], include: boolean) => {
    const next = new Set<number>(selectedSet);
    indexes.forEach(index => include ? next.add(index) : next.delete(index));
    onChange([...next]);
  };
  return <details className="rounded-xl border border-slate-200 p-3" open>
    <summary className="text-xs font-black text-slate-700 cursor-pointer">Seleccionar colateral del loan tape · {selectedSet.size} de {rows.length}</summary>
    <p className="text-[11px] text-slate-500 mt-2">Sin cartera cedida, elige los créditos que respaldan esta línea. La mora se evalúa con los términos guardados.</p>
    <input aria-label="Buscar créditos para colateral" value={search} onChange={e => setSearch(e.target.value)} placeholder="Buscar crédito, cliente o producto" className="w-full my-2 rounded-lg border border-slate-200 px-2 py-1.5 text-xs" />
    <div className="flex flex-wrap gap-3 text-xs font-bold text-indigo-700 mb-2">
      <button disabled={disabled} onClick={() => onChange(null)}>Toda la cartera</button>
      <button disabled={disabled} onClick={() => onChange([])}>Quitar todos</button>
      <button disabled={disabled} onClick={() => toggle(filtered.map(x => x.index), true)}>Agregar resultados ({filtered.length})</button>
      <button disabled={disabled} onClick={() => toggle(filtered.map(x => x.index), false)}>Quitar resultados</button>
    </div>
    <div className="max-h-56 overflow-auto">
      <table className="w-full text-xs"><thead className="sticky top-0 bg-white text-slate-500"><tr><th /><th className="text-left">Crédito / cliente</th><th className="text-right">Saldo</th><th className="text-right">Días</th></tr></thead>
        <tbody>{filtered.slice(0, 100).map(({ row, index }) => <tr key={index} className="border-t border-slate-100">
          <td className="pr-2"><input type="checkbox" disabled={disabled} aria-label={`Incluir ${row.loan_id || row.client || index}`} checked={selectedSet.has(index)} onChange={e => toggle([index], e.target.checked)} /></td>
          <td className="py-1.5"><span className="font-bold">{row.loan_id || 'Sin ID'}</span><br /><span className="text-slate-500">{row.client || 'Sin cliente'}</span></td>
          <td className="text-right">{row.outstanding_balance?.toLocaleString('es-MX') ?? 'N/D'}</td><td className="text-right">{row.days_overdue ?? 'N/D'}</td>
        </tr>)}</tbody>
      </table>
      {!filtered.length && <p className="py-3 text-xs text-slate-500">Sin coincidencias.</p>}
    </div>
    {filtered.length > 100 && <p className="text-[11px] text-slate-500 mt-2">Primeros 100 resultados; los botones de resultados aplican a los {filtered.length}. Usa el buscador para acotar.</p>}
  </details>;
}

export default React.memo(AforoCollateralSelector);
