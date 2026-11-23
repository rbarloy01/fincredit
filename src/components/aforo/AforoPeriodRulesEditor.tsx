import React, { useEffect, useState } from 'react';
import type { Covenant_DB } from '../../db';
import { covenantPeriodRules, covenantRuleBoundary, type CovenantPeriodRule } from '../../lib/covenantPeriodRules';
import { withAforoPeriodRules } from '../../lib/aforoPeriodRules';

interface Props { covenant: Covenant_DB; disabled?: boolean; saveDisabled?: boolean; onDirtyChange?: (dirty: boolean) => void; onSave: (formulaByPeriod: Record<string, string>) => Promise<void> }
const input = 'w-full rounded-lg border border-slate-200 px-2 py-1.5 text-sm';

const AforoPeriodRulesEditor: React.FC<Props> = ({ covenant, disabled, saveDisabled, onDirtyChange, onSave }) => {
  const [rules, setRules] = useState(() => covenantPeriodRules(covenant));
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState('');
  let validation = '';
  try { withAforoPeriodRules(covenant, rules); } catch (error) { validation = error instanceof Error ? error.message : 'Revisa las vigencias.'; }
  const dirty = JSON.stringify(rules) !== JSON.stringify(covenantPeriodRules(covenant));
  useEffect(() => { onDirtyChange?.(dirty); }, [dirty, onDirtyChange]);
  const patch = (id: string, update: Partial<CovenantPeriodRule>) => { setRules(old => old.map(rule => rule.id === id ? { ...rule, ...update } : rule)); setMessage(''); };
  const save = async () => {
    try {
      setMessage('');
      const next = withAforoPeriodRules(covenant, rules);
      setSaving(true);
      await onSave(next);
      setMessage('Vigencias guardadas. Cada corte usa el límite de su fecha.');
    } catch (error) { setMessage(error instanceof Error ? error.message : 'No se pudieron guardar las vigencias.'); }
    finally { setSaving(false); }
  };
  return <fieldset disabled={disabled || saving} className="space-y-3 border-t border-slate-200 pt-3 disabled:opacity-60">
    <legend className="text-xs font-bold text-slate-700">Límites de aforo por fecha</legend>
    <p className="text-xs text-slate-500">Desde y hasta son inclusivos. Fuera de estos rangos se usa el límite base del corte. Editar una vigencia actualiza los cortes de ese rango, conservando su cartera y deuda. La holgura se mide contra el mínimo o máximo de cada fecha.</p>
    {rules.map((rule, i) => <div key={rule.id} className="space-y-2 rounded-lg border border-slate-200 p-3">
      <label className="block text-xs font-bold">Nombre<input aria-label={`Nombre vigencia de aforo ${i + 1}`} className={input} value={rule.name} onChange={e => patch(rule.id, { name: e.target.value })} /></label>
      <div className="grid grid-cols-2 gap-2">
        <label className="text-xs font-bold">Desde<input aria-label={`Desde aforo ${i + 1}`} className={input} type="date" value={covenantRuleBoundary(rule.from)} onChange={e => patch(rule.id, { from: e.target.value })} /></label>
        <label className="text-xs font-bold">Hasta (opcional)<input aria-label={`Hasta aforo ${i + 1}`} className={input} type="date" value={covenantRuleBoundary(rule.to, true)} onChange={e => patch(rule.id, { to: e.target.value })} /></label>
      </div>
      <label className="block text-xs font-bold">Condición de cumplimiento<select aria-label={`Condición de aforo vigencia ${i + 1}`} className={input} value={rule.operator} onChange={e => patch(rule.id, { operator: e.target.value as CovenantPeriodRule['operator'] })}><option value="gte">Mínimo (≥)</option><option value="gt">Mayor que (&gt;)</option><option value="lte">Máximo (≤)</option><option value="lt">Menor que (&lt;)</option><option value="none">Seguimiento sin límite</option></select></label>
      <label className="block text-xs font-bold">Límite de aforo<input aria-label={`Aforo requerido vigencia ${i + 1}`} className={input} value={rule.threshold} placeholder="1.3x o 130%" onChange={e => patch(rule.id, { threshold: e.target.value })} /></label>
      <label className="block text-xs font-bold">Límite nivel 2 (opcional)<input aria-label={`Segundo nivel de aforo vigencia ${i + 1}`} className={input} value={rule.level2} placeholder="Solo si el contrato define otro nivel" onChange={e => patch(rule.id, { level2: e.target.value })} /></label>
      <p className="text-xs text-slate-500">Sin segundo límite se muestra «Incumple». Con dos límites, el nivel 2 debe ser más severo: menor para mínimos y mayor para máximos.</p>
      {(!rule.applies || rule.months.length !== 12 || rule.formula) && <p className="text-xs text-amber-700">Esta regla tiene condiciones adicionales configuradas en Indicadores Financieros. Se conservan al guardar.</p>}
      <button type="button" className="text-xs font-bold text-rose-700" onClick={() => { setRules(old => old.filter(item => item.id !== rule.id)); setMessage(''); }}>Quitar vigencia</button>
    </div>)}
    <div className="flex flex-wrap gap-3">
      <button type="button" className="text-xs font-bold text-indigo-700" onClick={() => { setRules(old => [...old, { id: crypto.randomUUID(), name: `Aforo ${old.length + 1}`, from: '', to: '', months: Array.from({ length: 12 }, (_, i) => i + 1), applies: true, operator: 'gte', threshold: covenant.threshold, level2: '' }]); setMessage(''); }}>Agregar vigencia de aforo</button>
      <button type="button" disabled={!!validation || saveDisabled} className="rounded-lg bg-indigo-600 px-3 py-2 text-xs font-bold text-white disabled:opacity-40" onClick={() => void save()}>{saving ? 'Guardando…' : 'Guardar vigencias de aforo'}</button>
    </div>
    {validation && <p role="alert" className="text-xs font-semibold text-rose-700">{validation}</p>}
    {dirty && !validation && <p className="text-xs font-semibold text-amber-700">Cambios sin guardar. Guarda las vigencias para aplicarlas al aforo y al reporte.</p>}
    {message && <p role="status" className="text-xs text-slate-600">{message}</p>}
  </fieldset>;
};

export default AforoPeriodRulesEditor;
