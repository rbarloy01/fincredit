import React, { useMemo, useState } from 'react';
import { MEXICO_STATES } from '../../lib/mexicoStatesGeo';
import { parsePct, stateName, type EligibilityCriteria } from '../../lib/aforoEligibility';

interface Props {
  criteria: EligibilityCriteria | undefined;
  products: string[];                 // productos que aparecen en los tapes (sugerencias)
  disabled?: boolean;
  onSave: (criteria: EligibilityCriteria) => Promise<void>;
}

const input = 'w-full rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-sm tabular-nums';
const lbl = 'text-[10px] font-black text-slate-500 uppercase tracking-wider block mb-1';
const pctText = (v: number | null | undefined) => (v == null ? '' : String(Number((v * 100).toFixed(2))));
const STATES = [...MEXICO_STATES].sort((a, b) => a.name.localeCompare(b.name, 'es'));

function AforoCriteriaEditor({ criteria, products, disabled, onSave }: Props) {
  const c = criteria || {};
  const [allowed, setAllowed] = useState<string[]>(c.allowedStates || []);
  const [maxState, setMaxState] = useState(pctText(c.maxStatePct));
  const [limits, setLimits] = useState<Array<{ id: string; pct: string }>>(Object.entries(c.stateLimits || {}).map(([id, v]) => ({ id, pct: pctText(v) })));
  const [maxClient, setMaxClient] = useState(pctText(c.maxClientPct));
  const [maxClientAmt, setMaxClientAmt] = useState(c.maxClientAmount == null ? '' : String(c.maxClientAmount));
  const [clientFrom, setClientFrom] = useState(c.maxClientFrom || '');
  const [minRate, setMinRate] = useState(pctText(c.minRate));
  const [maxMonths, setMaxMonths] = useState(c.maxRemainingMonths == null ? '' : String(c.maxRemainingMonths));
  const [maxBalance, setMaxBalance] = useState(c.maxLoanBalance == null ? '' : String(c.maxLoanBalance));
  const [prods, setProds] = useState<string[]>(c.allowedProducts || []);
  const [prodLimits, setProdLimits] = useState<Array<{ product: string; pct: string }>>(Object.entries(c.productLimits || {}).map(([product, v]) => ({ product, pct: pctText(v) })));
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState('');

  const built = useMemo(() => {
    const errors: string[] = [];
    const pct = (text: string, name: string) => { if (!text.trim()) return null; const v = parsePct(text); if (v === null) errors.push(`${name}: captura un % entre 0 y 100.`); return v; };
    const num = (text: string, name: string) => { if (!text.trim()) return null; const v = Number(text.replace(/[$,\s]/g, '')); if (!Number.isFinite(v) || v <= 0) { errors.push(`${name}: captura un número positivo.`); return null; } return v; };
    const stateLimits: Record<string, number> = {};
    for (const l of limits) { if (!l.id) continue; const v = pct(l.pct, `Límite ${stateName(l.id)}`); if (v !== null) stateLimits[l.id] = v; }
    const productLimits: Record<string, number> = {};
    for (const l of prodLimits) { if (!l.product.trim()) continue; const v = pct(l.pct, `Límite ${l.product}`); if (v !== null) productLimits[l.product.trim()] = v; }
    const next: EligibilityCriteria = {
      allowedStates: allowed.length ? allowed : undefined,
      maxStatePct: pct(maxState, 'Máximo por estado'),
      stateLimits: Object.keys(stateLimits).length ? stateLimits : undefined,
      maxClientPct: pct(maxClient, 'Máximo por cliente'),
      maxClientAmount: num(maxClientAmt, 'Monto máximo por cliente'),
      maxClientFrom: clientFrom || null,
      minRate: pct(minRate, 'Tasa mínima'),
      maxRemainingMonths: num(maxMonths, 'Plazo remanente'),
      maxLoanBalance: num(maxBalance, 'Saldo máximo'),
      allowedProducts: prods.length ? prods : undefined,
      productLimits: Object.keys(productLimits).length ? productLimits : undefined,
    };
    return { next, errors };
  }, [allowed, maxState, limits, maxClient, maxClientAmt, clientFrom, minRate, maxMonths, maxBalance, prods, prodLimits]);
  const dirty = JSON.stringify(built.next) !== JSON.stringify({ allowedStates: c.allowedStates?.length ? c.allowedStates : undefined, maxStatePct: c.maxStatePct ?? null, stateLimits: c.stateLimits && Object.keys(c.stateLimits).length ? c.stateLimits : undefined, maxClientPct: c.maxClientPct ?? null, maxClientAmount: c.maxClientAmount ?? null, maxClientFrom: c.maxClientFrom || null, minRate: c.minRate ?? null, maxRemainingMonths: c.maxRemainingMonths ?? null, maxLoanBalance: c.maxLoanBalance ?? null, allowedProducts: c.allowedProducts?.length ? c.allowedProducts : undefined, productLimits: c.productLimits && Object.keys(c.productLimits).length ? c.productLimits : undefined });

  const save = async () => {
    if (built.errors.length) return;
    setSaving(true); setMessage('');
    try { await onSave(built.next); setMessage('Criterios guardados. Los cortes y el reporte se recalcularon.'); }
    catch (e) { setMessage(e instanceof Error ? e.message : 'No se pudieron guardar los criterios.'); }
    finally { setSaving(false); }
  };
  const off = disabled || saving;

  return <fieldset disabled={off} className="space-y-3 border-t border-slate-200 pt-3 disabled:opacity-60">
    <legend className="text-xs font-bold text-slate-700">Criterios de elegibilidad y concentración</legend>
    <p className="text-[11px] text-slate-500">Un crédito que no cumple un criterio no cuenta como elegible. En los límites de concentración solo se descuenta el exceso sobre el límite, medido contra el colateral elegible. Vacío = sin criterio.</p>

    <div>
      <span className={lbl}>Estados permitidos</span>
      <details className="rounded-lg border border-slate-200 bg-white">
        <summary className="cursor-pointer px-2.5 py-1.5 text-sm text-slate-700">{allowed.length ? `${allowed.length} estado(s): ${allowed.map(stateName).slice(0, 4).join(', ')}${allowed.length > 4 ? '…' : ''}` : 'Todos los estados'}</summary>
        <div className="grid max-h-48 grid-cols-2 gap-x-3 gap-y-1 overflow-auto px-2.5 pb-2 text-xs">
          {STATES.map(s => <label key={s.id} className="flex items-center gap-1.5"><input type="checkbox" checked={allowed.includes(s.id)} onChange={e => setAllowed(old => e.target.checked ? [...old, s.id] : old.filter(x => x !== s.id))} />{s.name}</label>)}
        </div>
        {allowed.length > 0 && <button type="button" className="px-2.5 pb-2 text-[11px] font-bold text-slate-500" onClick={() => setAllowed([])}>Permitir todos</button>}
      </details>
    </div>

    <div className="grid grid-cols-2 gap-3">
      <label><span className={lbl}>Máx. % por estado</span><input aria-label="Máximo por estado" className={input} value={maxState} onChange={e => setMaxState(e.target.value)} placeholder="p. ej. 40" /></label>
      <label><span className={lbl}>Máx. % por cliente</span><input aria-label="Máximo por cliente" className={input} value={maxClient} onChange={e => setMaxClient(e.target.value)} placeholder="p. ej. 15" /></label>
      <label><span className={lbl}>Tasa mínima (%)</span><input aria-label="Tasa mínima" className={input} value={minRate} onChange={e => setMinRate(e.target.value)} placeholder="p. ej. 18" /></label>
      <label><span className={lbl}>Plazo remanente máx. (meses)</span><input aria-label="Plazo remanente máximo" className={input} value={maxMonths} onChange={e => setMaxMonths(e.target.value)} placeholder="p. ej. 60" /></label>
      <label><span className={lbl}>Monto máx. por cliente ($)</span><input aria-label="Monto máximo por cliente" className={input} value={maxClientAmt} onChange={e => setMaxClientAmt(e.target.value)} placeholder="p. ej. 7,500,000" /></label>
      <label><span className={lbl}>Tope por cliente aplica desde</span><input type="date" aria-label="Tope por cliente desde" className={input} value={clientFrom} onChange={e => setClientFrom(e.target.value)} /></label>
      <label className="col-span-2"><span className={lbl}>Monto prendado máx. por crédito ($)</span><input aria-label="Saldo máximo por crédito" className={input} value={maxBalance} onChange={e => setMaxBalance(e.target.value)} placeholder="p. ej. 8,000,000" /></label>
    </div>

    <div>
      <span className={lbl}>Límite para un estado específico</span>
      <div className="space-y-1.5">
        {limits.map((l, i) => <div key={i} className="flex items-center gap-2">
          <select aria-label={`Estado del límite ${i + 1}`} className={input} value={l.id} onChange={e => setLimits(old => old.map((x, j) => j === i ? { ...x, id: e.target.value } : x))}>
            <option value="">Elige un estado</option>{STATES.map(s => <option key={s.id} value={s.id}>{s.name}</option>)}
          </select>
          <span className="relative w-28 shrink-0"><input aria-label={`Máximo para ${l.id ? stateName(l.id) : 'el estado'}`} className={`${input} pr-6 text-right`} value={l.pct} onChange={e => setLimits(old => old.map((x, j) => j === i ? { ...x, pct: e.target.value } : x))} placeholder="30" /><span className="pointer-events-none absolute right-2 top-1.5 text-sm text-slate-400">%</span></span>
          <button type="button" className="text-xs font-bold text-rose-600" onClick={() => setLimits(old => old.filter((_, j) => j !== i))}>Quitar</button>
        </div>)}
        <button type="button" className="text-xs font-bold text-indigo-700" onClick={() => setLimits(old => [...old, { id: '', pct: '' }])}>+ Agregar límite por estado</button>
      </div>
    </div>

    {products.length > 0 && <div>
      <span className={lbl}>Productos permitidos</span>
      <div className="flex flex-wrap gap-1.5">{products.map(p => { const on = prods.includes(p); return <button type="button" key={p} onClick={() => setProds(old => on ? old.filter(x => x !== p) : [...old, p])}
        className={`rounded-md border px-2 py-1 text-[11px] font-bold ${on ? 'border-indigo-300 bg-indigo-50 text-indigo-800' : 'border-slate-200 bg-white text-slate-500'}`}>{p}</button>; })}</div>
      <p className="mt-1 text-[11px] text-slate-400">{prods.length ? `${prods.length} producto(s) permitidos` : 'Ninguno marcado = todos los productos'}</p>
    </div>}

    <div>
      <span className={lbl}>Límite por producto (máx. % del colateral)</span>
      <div className="space-y-1.5">
        {prodLimits.map((l, i) => <div key={i} className="flex items-center gap-2">
          <input aria-label={`Producto del límite ${i + 1}`} list="aforo-products" className={input} value={l.product} onChange={e => setProdLimits(old => old.map((x, j) => j === i ? { ...x, product: e.target.value } : x))} placeholder="p. ej. REESTRUCTURA" />
          <span className="relative w-28 shrink-0"><input aria-label={`Máximo para ${l.product || 'el producto'}`} className={`${input} pr-6 text-right`} value={l.pct} onChange={e => setProdLimits(old => old.map((x, j) => j === i ? { ...x, pct: e.target.value } : x))} placeholder="25" /><span className="pointer-events-none absolute right-2 top-1.5 text-sm text-slate-400">%</span></span>
          <button type="button" className="text-xs font-bold text-rose-600" onClick={() => setProdLimits(old => old.filter((_, j) => j !== i))}>Quitar</button>
        </div>)}
        <datalist id="aforo-products">{products.map(p => <option key={p} value={p} />)}</datalist>
        <button type="button" className="text-xs font-bold text-indigo-700" onClick={() => setProdLimits(old => [...old, { product: '', pct: '' }])}>+ Agregar límite por producto</button>
      </div>
    </div>

    {built.errors.map((e, i) => <p key={i} role="alert" className="text-xs font-semibold text-rose-700">{e}</p>)}
    <div className="flex flex-wrap items-center gap-3">
      <button type="button" disabled={!dirty || !!built.errors.length} onClick={() => void save()} className="rounded-lg bg-indigo-600 px-3 py-2 text-xs font-bold text-white disabled:opacity-40">{saving ? 'Guardando…' : 'Guardar criterios'}</button>
      {dirty && !built.errors.length && <span className="text-xs font-semibold text-amber-700">Cambios sin guardar</span>}
    </div>
    {message && <p role="status" className="text-xs text-slate-600">{message}</p>}
  </fieldset>;
}

export default React.memo(AforoCriteriaEditor);
