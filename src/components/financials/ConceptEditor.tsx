import React, { useState } from 'react';
import { Plus } from 'lucide-react';
import { parseNullableFinancialNumber } from '../../lib/numberParsing';
import { finalizeFormulaTokens } from '../../lib/formulaBar';
import FormulaBarInput from '../common/FormulaBarInput';

type StatementType = 'balance_general' | 'estado_resultados' | 'flujo_efectivo' | 'otro';
const typeLabel: Record<StatementType, string> = {
  balance_general: 'Balance General', estado_resultados: 'Estado de Resultados', flujo_efectivo: 'Flujo de Efectivo', otro: 'Otro',
};
interface Props {
  allNames: string[];
  conceptLabels: Record<string, string>;
  savingConcept: boolean;
  conceptError: string;
  onSave: (name: string, tokens: string[]) => Promise<boolean>;
}

// El borrador vive aquí: escribir no vuelve a renderizar todas las celdas financieras.
export default function ConceptEditor({ allNames, conceptLabels, savingConcept, conceptError, onSave }: Props) {
  const [conceptName, setConceptName] = useState('');
  const [conceptTokens, setConceptTokens] = useState<string[]>([]);
  const [selectedConceptAccount, setSelectedConceptAccount] = useState('');
  const [conceptNumber, setConceptNumber] = useState('');
  const addConcept = async () => {
    if (!conceptName.trim() || !conceptTokens.length || savingConcept) return;
    const finalized = finalizeFormulaTokens(conceptTokens);
    if (await onSave(conceptName.trim(), finalized.errors.length ? conceptTokens : finalized.tokens)) {
      setConceptName(''); setConceptTokens([]);
    }
  };
  return <>
          <div className="flex items-start justify-between gap-4 mb-4">
            <div>
              <h3 className="text-sm font-black text-slate-900 uppercase tracking-widest">Conceptos definidos</h3>
              <p className="text-xs text-slate-400 mt-1">Crea fórmulas reutilizables con cuentas extraídas. Puedes seleccionarlas al crear un indicador financiero.</p>
            </div>
            <button
              onClick={addConcept}
              disabled={savingConcept || !conceptName.trim() || conceptTokens.length === 0}
              className="flex items-center gap-1.5 bg-indigo-600 hover:bg-indigo-500 disabled:opacity-40 text-white font-black px-3 py-2 rounded-xl text-xs"
            >
              <Plus className="w-3.5 h-3.5" /> Guardar
            </button>
          </div>

          {conceptError && <p role="alert" className="text-xs text-rose-700 mb-3">{conceptError}</p>}
          <div className="grid grid-cols-1 lg:grid-cols-[220px_1fr] gap-3 mb-4">
            <input
              value={conceptName}
              onChange={e => setConceptName(e.target.value)}
              placeholder="Nombre del concepto"
              className="bg-slate-50 border border-slate-200 rounded-xl px-3 py-2 text-xs font-bold focus:outline-none focus:ring-2 focus:ring-indigo-400"
            />
            <div className="flex flex-wrap gap-2">
              <select
                value={selectedConceptAccount}
                onChange={e => setSelectedConceptAccount(e.target.value)}
                className="min-w-[260px] bg-slate-50 border border-slate-200 rounded-xl px-3 py-2 text-xs font-bold text-slate-700"
              >
                <option value="">Seleccionar cuenta extraída</option>
                {allNames.map(key => {
                  const [statementType, name] = key.split('||');
                  return <option key={key} value={`ref:account:${statementType}::${name}`}>{typeLabel[(statementType as StatementType) || 'otro']} / {name}</option>;
                })}
              </select>
              <button
                onClick={() => {
                  if (!selectedConceptAccount) return;
                  setConceptTokens(t => [...t, selectedConceptAccount]);
                  setSelectedConceptAccount('');
                }}
                className="px-3 py-2 rounded-xl text-xs font-black bg-slate-900 text-white"
              >
                Cuenta
              </button>
              {['+', '-', '*', '/', '^', '(', ')'].map(op => (
                <button key={op} onClick={() => setConceptTokens(t => [...t, op])} className="w-9 py-2 rounded-xl text-xs font-black bg-slate-100 text-slate-700 border border-slate-200">
                  {op}
                </button>
              ))}
              <input
                type="number"
                value={conceptNumber}
                onChange={e => setConceptNumber(e.target.value)}
                placeholder="Número"
                className="w-24 bg-slate-50 border border-slate-200 rounded-xl px-3 py-2 text-xs font-bold"
              />
              <button
                onClick={() => {
                  const n = parseNullableFinancialNumber(conceptNumber);
                  if (n === null) return;
                  setConceptTokens(t => [...t, `num:${n}`]);
                  setConceptNumber('');
                }}
                className="px-3 py-2 rounded-xl text-xs font-black bg-slate-100 text-slate-700 border border-slate-200"
              >
                Número
              </button>
              <button onClick={() => setConceptTokens(t => t.slice(0, -1))} className="px-3 py-2 rounded-xl text-xs font-black bg-white text-slate-500 border border-slate-200">
                Borrar último
              </button>
            </div>
          </div>

          <div className="rounded-xl bg-slate-50 border border-slate-200 px-3 py-2 mb-4 min-h-10">
            <FormulaBarInput tokens={conceptTokens} labels={conceptLabels} onChange={setConceptTokens} className="w-full bg-transparent text-xs font-mono text-slate-700 outline-none" />
          </div>

  </>;
}
