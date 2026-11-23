import React, { useState } from 'react';
import type { Covenant_DB } from '../../db';
import { covenantPeriodRules, covenantRuleBoundary, validateCovenantPeriodRules, type CovenantPeriodRule } from '../../lib/covenantPeriodRules';
import { KNOWN_INDICATORS, knownIndicatorFormula, thresholdToStore } from '../../lib/covenantBuilder';
import { isPercentCovenant } from '../../lib/financialMetrics';
import { parseCovenantLimit } from '../../lib/covenantFormat';

interface Props {
  covenant: Covenant_DB;
  formulaLabel: (formula: string) => string;
  parseFormula: (text: string) => { tokens: string[]; missing: string[] };
  onSave: (rules: CovenantPeriodRule[]) => Promise<void>;
}
const months = ['Ene', 'Feb', 'Mar', 'Abr', 'May', 'Jun', 'Jul', 'Ago', 'Sep', 'Oct', 'Nov', 'Dic'];
const input = 'w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm';
const allMonths = () => Array.from({ length: 12 }, (_, i) => i + 1);

const CovenantPeriodRulesEditor: React.FC<Props> = ({ covenant, formulaLabel, parseFormula, onSave }) => {
  const [rules, setRules] = useState(() => covenantPeriodRules(covenant));
  const [texts, setTexts] = useState<Record<string, string>>({});
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState('');
  const unit = isPercentCovenant(covenant) ? 'percent' : 'number';
  const patch = (id: string, updates: Partial<CovenantPeriodRule>) => {
    setRules(items => items.map(item => item.id === id ? { ...item, ...updates } : item));
    setMessage('');
  };
  const displayLimit = (value: string) => {
    if (!value) return '';
    return parseCovenantLimit(value, unit).display;
  };
  // Los borradores conservan lo escrito hasta guardar; así no se convierten dos veces los porcentajes.
  const [limits, setLimits] = useState<Record<string, { first: string; second: string }>>(() =>
    Object.fromEntries(rules.map(rule => [rule.id, { first: displayLimit(rule.threshold), second: displayLimit(rule.level2) }])),
  );
  const save = async () => {
    setMessage('');
    try {
      const next = rules.map(rule => {
        const draft = limits[rule.id] || { first: '', second: '' };
        const first = parseCovenantLimit(draft.first, unit);
        const second = parseCovenantLimit(draft.second, unit);
        if (rule.applies && rule.operator !== 'none' && (first.error || second.error)) throw new Error(first.error || second.error);
        let formula = rule.formula;
        if (texts[rule.id]?.trim()) {
          const parsed = parseFormula(texts[rule.id]);
          if (parsed.missing.length || !parsed.tokens.length) throw new Error(`No se reconoció el cálculo de «${rule.name}»: ${parsed.missing.join(', ') || 'escribe una fórmula'}.`);
          formula = `expr:${JSON.stringify(parsed.tokens)}`;
        }
        return { ...rule, formula, threshold: thresholdToStore(draft.first, unit), level2: thresholdToStore(draft.second, unit) };
      });
      validateCovenantPeriodRules(next);
      setSaving(true);
      await onSave(next);
      setRules(next);
      setTexts({});
      setMessage('Reglas guardadas. Cada corte se evalúa con la vigencia correspondiente.');
    } catch (error) { setMessage(error instanceof Error ? error.message : 'No se pudieron guardar las reglas.'); }
    finally { setSaving(false); }
  };
  return <section className="border-b border-slate-100 px-6 py-4 space-y-4" aria-label={`Reglas por vigencia de ${covenant.name}`}>
    <div>
      <h5 className="text-xs font-black uppercase text-slate-600">Reglas por vigencia y niveles de incumplimiento</h5>
      <p className="mt-1 text-xs text-slate-500">Fuera de estas vigencias se usa la regla global. Dentro de cada vigencia solo se evalúan los meses seleccionados. Una excepción de fórmula de un corte concreto tiene prioridad.</p>
      <p className="mt-1 text-xs text-slate-500">«Usar fórmula global» sigue sus cambios; elige un cálculo específico para conservarlo en esa vigencia.</p>
      <p className="mt-1 text-xs text-slate-500">Editar o eliminar una regla recalcula los cortes de su vigencia. El historial de otras vigencias se conserva.</p>
    </div>
    <fieldset disabled={saving} className="space-y-4 disabled:opacity-60">
      {rules.map((rule, index) => <div key={rule.id} className="rounded-xl border border-slate-200 bg-white p-4 space-y-3">
        <div className="flex items-center justify-between gap-3">
          <label className="flex-1 text-xs font-bold">Nombre de la regla
            <input aria-label={`Nombre regla ${index + 1}`} className={input} value={rule.name} onChange={e => patch(rule.id, { name: e.target.value })} />
          </label>
          <button type="button" className="text-xs font-bold text-rose-600" onClick={() => { setRules(items => items.filter(item => item.id !== rule.id)); setMessage(''); }}>Eliminar regla</button>
        </div>
        <div className="grid gap-3 md:grid-cols-3">
          <label className="text-xs font-bold">Desde (incluido)<input aria-label={`Desde regla ${index + 1}`} type={rule.from.length > 7 || rule.to.length > 7 ? "date" : "month"} className={input} value={rule.to.length > 7 ? covenantRuleBoundary(rule.from) : rule.from} onChange={e => patch(rule.id, { from: e.target.value })} /></label>
          <label className="text-xs font-bold">Hasta (incluido, opcional)<input aria-label={`Hasta regla ${index + 1}`} type={rule.from.length > 7 || rule.to.length > 7 ? "date" : "month"} className={input} value={rule.from.length > 7 ? covenantRuleBoundary(rule.to, true) : rule.to} onChange={e => patch(rule.id, { to: e.target.value })} /></label>
          <label className="text-xs font-bold">Aplicación<select className={input} value={rule.applies ? 'yes' : 'no'} onChange={e => patch(rule.id, { applies: e.target.value === 'yes' })}><option value="yes">Evaluar en los meses seleccionados</option><option value="no">No aplica durante esta vigencia</option></select></label>
        </div>
        {rule.applies && <>
          <div className="flex flex-wrap gap-3" role="group" aria-label={`Meses regla ${index + 1}`}>
            {months.map((month, i) => <label key={month} className="text-xs"><input type="checkbox" checked={rule.months.includes(i + 1)} onChange={e => patch(rule.id, { months: e.target.checked ? [...rule.months, i + 1] : rule.months.filter(m => m !== i + 1) })} /> {month}</label>)}
          </div>
          <label className="block text-xs font-bold">Cálculo para esta vigencia
            <select className={input} value={!rule.formula ? '' : KNOWN_INDICATORS.some(ind => knownIndicatorFormula(ind) === rule.formula) ? rule.formula : 'custom'} onChange={e => { patch(rule.id, { formula: e.target.value === 'custom' ? covenant.formula : e.target.value || undefined }); setTexts(old => ({ ...old, [rule.id]: '' })); }}>
              <option value="">Usar fórmula global</option>
              {KNOWN_INDICATORS.filter(ind => ind.unit === unit).map(ind => <option key={ind.key} value={knownIndicatorFormula(ind)}>{ind.label}</option>)}
              <option value="custom">Escribir cálculo específico</option>
            </select>
          </label>
          <p className="text-xs text-slate-500">Cálculo guardado: {formulaLabel(rule.formula || covenant.formula)}</p>
          <label className="block text-xs font-bold">Cálculo con palabras (opcional)
            <input aria-label={`Cálculo regla ${index + 1}`} className={input} placeholder="Ej. capital contable entre activos totales" value={texts[rule.id] || ''} onChange={e => { setTexts(old => ({ ...old, [rule.id]: e.target.value })); setMessage(''); }} />
          </label>
          <div className="grid gap-3 md:grid-cols-3">
            <label className="text-xs font-bold">Cumple cuando es<select className={input} value={rule.operator} onChange={e => patch(rule.id, { operator: e.target.value as Covenant_DB['operator'] })}><option value="none">Seguimiento sin límite</option><option value="gte">≥ mayor o igual</option><option value="gt">&gt; mayor que</option><option value="lte">≤ menor o igual</option><option value="lt">&lt; menor que</option></select></label>
            {rule.operator !== 'none' && <>
              <label className="text-xs font-bold">Límite de cumplimiento ({unit === 'percent' ? '%' : 'veces'})<input aria-label={`Límite de cumplimiento regla ${index + 1}`} className={input} value={limits[rule.id]?.first || ''} onChange={e => { setLimits(old => ({ ...old, [rule.id]: { ...old[rule.id], first: e.target.value, second: old[rule.id]?.second || '' } })); setMessage(''); }} /></label>
              <label className="text-xs font-bold">Límite nivel 2 (opcional)<input aria-label={`Nivel 2 regla ${index + 1}`} className={input} value={limits[rule.id]?.second || ''} onChange={e => { setLimits(old => ({ ...old, [rule.id]: { ...old[rule.id], first: old[rule.id]?.first || '', second: e.target.value } })); setMessage(''); }} /></label>
            </>}
          </div>
          <p className="text-xs text-slate-500">Con un solo límite se muestra «Incumple». Solo al configurar el segundo límite se distinguen los niveles 1 y 2. La alerta por cercanía al límite sigue siendo preventiva.</p>
        </>}
      </div>)}
      <div className="flex flex-wrap gap-3">
        <button type="button" className="rounded-lg border border-indigo-200 px-3 py-2 text-xs font-bold text-indigo-700" onClick={() => { const id = crypto.randomUUID(); setRules(items => [...items, { id, name: `Regla ${items.length + 1}`, from: '', to: '', months: allMonths(), applies: true, operator: covenant.operator, threshold: covenant.threshold, level2: '' }]); setLimits(old => ({ ...old, [id]: { first: displayLimit(covenant.threshold), second: '' } })); setMessage(''); }}>Agregar vigencia</button>
        <button type="button" className="rounded-lg bg-indigo-600 px-3 py-2 text-xs font-bold text-white" onClick={() => void save()}>{saving ? 'Guardando…' : 'Guardar reglas'}</button>
      </div>
    </fieldset>
    {message && <p role="status" className="text-sm font-semibold text-slate-700">{message}</p>}
  </section>;
};

export default CovenantPeriodRulesEditor;
