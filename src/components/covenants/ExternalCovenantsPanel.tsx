import React, { useEffect, useMemo, useState } from 'react';
import { BadgeCheck, ChevronDown, ChevronRight, CloudDownload, FileText, Plus, Trash2, X, AlertTriangle, CheckCircle, XCircle, Clock, PauseCircle } from 'lucide-react';
import { db, type Client, type Covenant_DB, type Transaction } from '../../db/index';
import type { Session } from '../../services/auth';
import { useClientMonitored } from '../clients/MonitoringContext';
import { findEntityByRfc, syntageGet, type SyntageCollection } from '../../services/syntage';
import {
  EXTERNAL_TEMPLATES, OUTLOOK_LABEL, RATING_AGENCIES, SOURCE_LABEL, OPERATOR_TEXT,
  buroScoreFromReport, evaluateExternalCovenant, externalOf, newReadingId, readingFromTaxComplianceCheck, requirementText,
  sortReadings, summarizeExternalStatuses, writeExternalData, formatReadingValue, parseRating,
  type ExternalCovenantData, type ExternalCovenantRule, type ExternalOperator, type ExternalOutlook, type ExternalReading, type ExternalStatus,
} from '../../lib/externalCovenants';

interface Props {
  clientId: string;
  client: Client;
  transactions?: Transaction[];
  session: Session;
  onCovenantsChange: (covenants: Covenant_DB[]) => void;
}

const STATUS_UI: Record<ExternalStatus | 'pausado', { label: string; cls: string; icon: React.ReactNode }> = {
  cumple: { label: 'Cumple', cls: 'bg-emerald-100 text-emerald-800 border-emerald-200', icon: <CheckCircle className="w-3 h-3" /> },
  alerta: { label: 'Alerta', cls: 'bg-amber-100 text-amber-800 border-amber-200', icon: <AlertTriangle className="w-3 h-3" /> },
  incumple: { label: 'Incumple', cls: 'bg-rose-100 text-rose-800 border-rose-200', icon: <XCircle className="w-3 h-3" /> },
  sin_dato: { label: 'Sin dato', cls: 'bg-slate-100 text-slate-600 border-slate-200', icon: <Clock className="w-3 h-3" /> },
  pausado: { label: 'Sin monitoreo', cls: 'bg-slate-50 text-slate-400 border-slate-200', icon: <PauseCircle className="w-3 h-3" /> },
};

const fmtDate = (d?: string | null) => {
  if (!d) return 'Sin fecha';
  const [y, m, day] = d.slice(0, 10).split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, day)).toLocaleDateString('es-MX', { day: '2-digit', month: 'short', year: 'numeric', timeZone: 'UTC' });
};

const today = () => new Date().toISOString().slice(0, 10);

interface CovForm { templateId: string; name: string; transactionId: string; description: string; rule: ExternalCovenantRule }
const formFromTemplate = (id: string): CovForm => {
  const t = EXTERNAL_TEMPLATES.find(x => x.id === id) || EXTERNAL_TEMPLATES[0];
  return { templateId: t.id, name: t.name, transactionId: '', description: t.description, rule: { ...t.rule } };
};

interface ReadingForm { date: string; value: string; outlook: ExternalOutlook; agency: string; notes: string; file: File | null }
const EMPTY_READING: ReadingForm = { date: today(), value: '', outlook: '', agency: '', notes: '', file: null };

function StatusChip({ status }: { status: ExternalStatus | 'pausado' }) {
  const s = STATUS_UI[status];
  return <span className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[10px] font-black uppercase ${s.cls}`}>{s.icon}{s.label}</span>;
}

const ExternalCovenantsPanel: React.FC<Props> = ({ clientId, client, transactions = [], session, onCovenantsChange }) => {
  const monitored = useClientMonitored();
  const [covenants, setCovenants] = useState<Covenant_DB[]>([]);
  const [loading, setLoading] = useState(true);
  const [showForm, setShowForm] = useState(false);
  const [form, setForm] = useState<CovForm>(formFromTemplate('rating_min'));
  const [saving, setSaving] = useState(false);
  const [expanded, setExpanded] = useState<string | null>(null);
  const [readingFor, setReadingFor] = useState<string | null>(null);
  const [reading, setReading] = useState<ReadingForm>(EMPTY_READING);
  const [busy, setBusy] = useState<string | null>(null);
  const [message, setMessage] = useState<{ tone: 'ok' | 'warn' | 'error'; text: string } | null>(null);

  const load = async () => {
    setLoading(true);
    try {
      const all = await db.getCovenants(clientId);
      setCovenants(all.filter(c => c.type === 'externo' && externalOf(c)));
      onCovenantsChange(all);
    } catch (err: any) {
      setMessage({ tone: 'error', text: err?.message || 'No se pudieron cargar los covenants.' });
    } finally {
      setLoading(false);
    }
  };
  useEffect(() => { void load(); }, [clientId]);

  const rows = useMemo(() => covenants.map(cov => {
    const data = externalOf(cov)!;
    const ev = evaluateExternalCovenant(data.rule, data.readings);
    const paused = !monitored || !!cov.monitoringPaused;
    return { cov, data, ev, status: (paused ? 'pausado' : ev.status) as ExternalStatus | 'pausado' };
  }), [covenants, monitored]);
  const counts = summarizeExternalStatuses(rows.filter(r => r.status !== 'pausado').map(r => r.ev));
  const txName = (id?: string) => transactions.find(t => t.id === id)?.name || '';

  const saveData = async (cov: Covenant_DB, data: ExternalCovenantData) => {
    await db.updateCovenant(cov.id, { formulaByPeriod: writeExternalData(cov.formulaByPeriod, data), threshold: data.rule.threshold });
  };

  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!form.name.trim()) return;
    if (form.rule.kind === 'rating' && !parseRating(form.rule.threshold)) { setMessage({ tone: 'error', text: `No se reconoce la calificación mínima "${form.rule.threshold}". Usa por ejemplo BBB-, A(mex) o HR A-.` }); return; }
    if (form.rule.kind === 'number' && !form.rule.threshold.trim()) { setMessage({ tone: 'error', text: 'Captura el umbral numérico del covenant.' }); return; }
    setSaving(true);
    try {
      const rule: ExternalCovenantRule = { ...form.rule, validityMonths: Math.max(1, Math.round(form.rule.validityMonths || 12)) };
      await db.createCovenant({
        clientId, transactionId: form.transactionId || undefined, name: form.name.trim(), type: 'externo',
        formula: `externo:${rule.source}`, threshold: rule.threshold, operator: 'none', description: form.description.trim(), isCustom: true,
        formulaByPeriod: writeExternalData({}, { rule, readings: [] }),
      });
      setShowForm(false);
      setForm(formFromTemplate('rating_min'));
      setMessage({ tone: 'ok', text: 'Covenant externo creado. Agrega su primera lectura.' });
      await load();
    } catch (err: any) {
      setMessage({ tone: 'error', text: err?.message || 'No se pudo crear el covenant.' });
    } finally {
      setSaving(false);
    }
  };

  const handleDelete = async (cov: Covenant_DB) => {
    if (!confirm(`¿Eliminar "${cov.name}" y su historial de lecturas? Los documentos adjuntos se conservan en el expediente.`)) return;
    await db.deleteCovenant(cov.id);
    await load();
  };

  const openReading = (cov: Covenant_DB, data: ExternalCovenantData) => {
    const last = sortReadings(data.readings).at(-1);
    setReading({ ...EMPTY_READING, agency: last?.agency || data.rule.agency || '' });
    setReadingFor(cov.id);
    setExpanded(cov.id);
  };

  const handleAddReading = async (cov: Covenant_DB, data: ExternalCovenantData) => {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(reading.date)) { setMessage({ tone: 'error', text: 'Captura la fecha del documento.' }); return; }
    if (!reading.value.trim()) { setMessage({ tone: 'error', text: 'Captura el valor de la lectura.' }); return; }
    if (data.rule.kind === 'rating' && !parseRating(reading.value)) { setMessage({ tone: 'error', text: `No se reconoce la calificación "${reading.value}". Captura la de largo plazo (ej. HR A-, A-(mex), mxA-).` }); return; }
    setBusy(cov.id);
    try {
      let documentId: string | undefined, documentName: string | undefined;
      if (reading.file) {
        const doc = await db.uploadClientDocument(clientId, reading.file, 'other', { kind: 'external_covenant', covenantId: cov.id, source: data.rule.source, date: reading.date });
        documentId = doc.id || undefined;
        documentName = reading.file.name;
      }
      const next: ExternalReading = {
        id: newReadingId(), date: reading.date, value: reading.value.trim(), outlook: data.rule.kind === 'rating' ? reading.outlook : undefined,
        agency: reading.agency || undefined, origin: reading.file ? 'documento' : 'manual', documentId, documentName,
        notes: reading.notes.trim() || undefined, capturedBy: session.userName, capturedAt: new Date().toISOString(),
      };
      await saveData(cov, { rule: data.rule, readings: [...data.readings, next] });
      setReadingFor(null);
      setReading(EMPTY_READING);
      setMessage({ tone: 'ok', text: 'Lectura guardada.' });
      await load();
    } catch (err: any) {
      setMessage({ tone: 'error', text: err?.message || 'No se pudo guardar la lectura.' });
    } finally {
      setBusy(null);
    }
  };

  const handleDeleteReading = async (cov: Covenant_DB, data: ExternalCovenantData, id: string) => {
    if (!confirm('¿Eliminar esta lectura del historial?')) return;
    await saveData(cov, { rule: data.rule, readings: data.readings.filter(r => r.id !== id) });
    await load();
  };

  const openDocument = async (documentId: string) => {
    try {
      const url = await db.createSignedDocumentUrl(documentId, 120);
      window.open(url, '_blank', 'noopener');
    } catch (err: any) {
      setMessage({ tone: 'error', text: err?.message || 'No se pudo abrir el documento.' });
    }
  };

  // Trae de Syntage la opinión de cumplimiento (SAT) o el reporte de Buró de la acreditada, por su RFC.
  const handleSyntage = async (cov: Covenant_DB, data: ExternalCovenantData) => {
    const rfc = (client.taxId || '').trim();
    if (!rfc) { setMessage({ tone: 'warn', text: 'El cliente no tiene RFC capturado en su ficha; agrégalo para consultar Syntage.' }); return; }
    setBusy(cov.id);
    setMessage(null);
    try {
      const entityId = data.rule.syntageEntityId || (await findEntityByRfc(rfc))?.id;
      if (!entityId) { setMessage({ tone: 'warn', text: `El RFC ${rfc} no está dado de alta en Syntage. Captura la lectura con el documento.` }); return; }
      const known = new Set(data.readings.map(r => r.externalId).filter(Boolean));
      let added: ExternalReading[] = [];
      let note = '';
      if (data.rule.source === 'sat') {
        const page = await syntageGet<SyntageCollection>(`/entities/${encodeURIComponent(entityId)}/tax-compliance-checks`, { 'order[checkedAt]': 'desc', itemsPerPage: 12 });
        added = page['hydra:member'].map(readingFromTaxComplianceCheck).filter((r): r is ExternalReading => !!r && !known.has(r.externalId));
        if (!page['hydra:member'].length) note = 'Syntage no tiene opiniones de cumplimiento para este RFC.';
      } else if (data.rule.source === 'buro') {
        const page = await syntageGet<SyntageCollection>(`/entities/${encodeURIComponent(entityId)}/datasources/mx/buro-de-credito/reports`, { 'order[createdAt]': 'desc', itemsPerPage: 6 });
        const reports = page['hydra:member'];
        if (!reports.length) note = 'Syntage no tiene reportes de Buró de Crédito para este RFC (falta la autorización de Buró de la acreditada).';
        else if (data.rule.kind === 'number' && /score/i.test(data.rule.metricLabel || '')) {
          added = reports.flatMap(rep => {
            const score = buroScoreFromReport(rep);
            const date = String(rep.createdAt || '').slice(0, 10);
            if (score === null || !/^\d{4}-\d{2}-\d{2}$/.test(date) || known.has(String(rep.id))) return [];
            return [{ id: newReadingId(), date, value: String(score), origin: 'syntage' as const, externalId: String(rep.id), notes: 'Score vía Syntage', capturedBy: session.userName, capturedAt: new Date().toISOString() }];
          });
          if (!added.length) note = `Syntage tiene ${reports.length} reporte(s) de Buró, pero no trae el score como dato. Captúralo del PDF.`;
        } else {
          note = `Syntage tiene ${reports.length} reporte(s) de Buró (último: ${fmtDate(String(reports[0].createdAt || '').slice(0, 10))}). Este covenant se captura del PDF del reporte.`;
        }
      }
      added = added.map(r => ({ ...r, capturedBy: session.userName }));
      if (added.length || !data.rule.syntageEntityId) {
        await saveData(cov, { rule: { ...data.rule, syntageEntityId: entityId }, readings: [...data.readings, ...added] });
        await load();
      }
      setMessage(added.length
        ? { tone: 'ok', text: `${added.length} lectura(s) nueva(s) desde Syntage.` }
        : { tone: 'warn', text: note || 'Syntage no tiene lecturas nuevas.' });
    } catch (err: any) {
      setMessage({ tone: 'error', text: `Syntage: ${err?.message || 'error de consulta'}` });
    } finally {
      setBusy(null);
    }
  };

  const fbs = client.fiscalBuroStatus || {};
  const ruleSetter = (patch: Partial<ExternalCovenantRule>) => setForm(f => ({ ...f, rule: { ...f.rule, ...patch } }));

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <h2 className="text-xl font-black text-slate-900">Calificaciones, Buró y SAT</h2>
          <p className="mt-1 max-w-3xl text-sm text-slate-500">
            Covenants que dependen de un tercero, no de los estados financieros ni del loan tape: calificación de calificadora, Buró de Crédito,
            opinión de cumplimiento del SAT, dictamen del auditor u otra constancia. Cada lectura tiene fecha, soporte y vigencia; al vencer, el covenant queda sin dato hasta que se capture una nueva.
          </p>
        </div>
        <button onClick={() => { setShowForm(true); setMessage(null); }} className="inline-flex items-center gap-2 rounded-xl bg-[#0018e6] px-4 py-2.5 text-sm font-bold text-white hover:bg-[#0012b0]">
          <Plus className="h-4 w-4" /> Nuevo covenant externo
        </button>
      </div>

      <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
        {(['cumple', 'alerta', 'incumple', 'sin_dato'] as ExternalStatus[]).map(s => (
          <div key={s} className="rounded-2xl border border-slate-200 bg-white px-4 py-3">
            <div className="text-[10px] font-black uppercase tracking-widest text-slate-400">{STATUS_UI[s].label}</div>
            <div className="mt-1 text-2xl font-black text-slate-900">{counts[s]}</div>
          </div>
        ))}
      </div>

      {(fbs.buroScore != null || fbs.satAlCorriente != null) && (
        <p className="rounded-xl border border-slate-200 bg-slate-50 px-4 py-2 text-xs text-slate-600">
          En la ficha del cliente hay datos capturados antes: {fbs.buroScore != null ? `score de Buró ${fbs.buroScore}${fbs.buroFechaConsulta ? ` (${fmtDate(fbs.buroFechaConsulta)})` : ''}` : ''}
          {fbs.buroScore != null && fbs.satAlCorriente != null ? ' · ' : ''}
          {fbs.satAlCorriente != null ? `SAT ${fbs.satAlCorriente ? 'al corriente' : 'no al corriente'}` : ''}. Regístralos como lectura con su fecha para que cuenten en el monitoreo.
        </p>
      )}

      {message && (
        <div role="status" className={`flex items-start justify-between gap-3 rounded-xl border px-4 py-2.5 text-sm ${message.tone === 'ok' ? 'border-emerald-200 bg-emerald-50 text-emerald-800' : message.tone === 'warn' ? 'border-amber-200 bg-amber-50 text-amber-800' : 'border-rose-200 bg-rose-50 text-rose-800'}`}>
          <span>{message.text}</span>
          <button onClick={() => setMessage(null)} aria-label="Cerrar"><X className="h-4 w-4" /></button>
        </div>
      )}

      {showForm && (
        <form onSubmit={handleCreate} className="space-y-4 rounded-2xl border border-slate-200 bg-white p-6">
          <div className="flex items-center justify-between">
            <h3 className="font-black text-slate-900">Nuevo covenant externo</h3>
            <button type="button" onClick={() => setShowForm(false)} className="text-slate-400 hover:text-slate-700"><X className="h-5 w-5" /></button>
          </div>
          <div className="flex flex-wrap gap-2">
            {EXTERNAL_TEMPLATES.map(t => (
              <button key={t.id} type="button" onClick={() => setForm(f => ({ ...formFromTemplate(t.id), transactionId: f.transactionId }))}
                className={`rounded-full border px-3 py-1.5 text-xs font-bold ${form.templateId === t.id ? 'border-[#0018e6] bg-[#0018e6] text-white' : 'border-slate-200 bg-white text-slate-600 hover:border-slate-300'}`}>
                {t.name}
              </button>
            ))}
          </div>
          <div className="grid gap-4 md:grid-cols-2">
            <label className="text-xs font-bold text-slate-600">Nombre
              <input value={form.name} onChange={e => setForm(f => ({ ...f, name: e.target.value }))} className="mt-1 w-full rounded-lg border border-slate-200 px-3 py-2 text-sm font-normal" />
            </label>
            <label className="text-xs font-bold text-slate-600">Facility
              <select value={form.transactionId} onChange={e => setForm(f => ({ ...f, transactionId: e.target.value }))} className="mt-1 w-full rounded-lg border border-slate-200 px-3 py-2 text-sm font-normal">
                <option value="">General (todas)</option>
                {transactions.map(t => <option key={t.id} value={t.id}>{t.name}</option>)}
              </select>
            </label>
            {form.rule.kind === 'rating' && (
              <>
                <label className="text-xs font-bold text-slate-600">Calificación mínima (largo plazo)
                  <input value={form.rule.threshold} onChange={e => ruleSetter({ threshold: e.target.value })} placeholder="BBB-, A(mex), HR A-" className="mt-1 w-full rounded-lg border border-slate-200 px-3 py-2 text-sm font-normal" />
                  <span className="mt-1 block font-normal text-slate-400">{parseRating(form.rule.threshold) ? `Equivale a ${parseRating(form.rule.threshold)!.label} en la escala común.` : 'Escribe la calificación como la publica la calificadora.'}</span>
                </label>
                <label className="text-xs font-bold text-slate-600">Calificadora (opcional)
                  <select value={form.rule.agency || ''} onChange={e => ruleSetter({ agency: e.target.value })} className="mt-1 w-full rounded-lg border border-slate-200 px-3 py-2 text-sm font-normal">
                    <option value="">Cualquiera autorizada</option>
                    {RATING_AGENCIES.map(a => <option key={a} value={a}>{a}</option>)}
                  </select>
                </label>
              </>
            )}
            {form.rule.kind === 'number' && (
              <div className="grid grid-cols-[1fr_90px_1fr] gap-2">
                <label className="text-xs font-bold text-slate-600">Indicador
                  <input value={form.rule.metricLabel || ''} onChange={e => ruleSetter({ metricLabel: e.target.value })} className="mt-1 w-full rounded-lg border border-slate-200 px-3 py-2 text-sm font-normal" />
                </label>
                <label className="text-xs font-bold text-slate-600">Regla
                  <select value={form.rule.operator} onChange={e => ruleSetter({ operator: e.target.value as ExternalOperator })} className="mt-1 w-full rounded-lg border border-slate-200 px-2 py-2 text-sm font-normal">
                    {(['gte', 'gt', 'lte', 'lt'] as ExternalOperator[]).map(o => <option key={o} value={o}>{OPERATOR_TEXT[o]}</option>)}
                  </select>
                </label>
                <label className="text-xs font-bold text-slate-600">Umbral
                  <input value={form.rule.threshold} onChange={e => ruleSetter({ threshold: e.target.value })} inputMode="decimal" className="mt-1 w-full rounded-lg border border-slate-200 px-3 py-2 text-sm font-normal" />
                </label>
              </div>
            )}
            {form.rule.kind === 'boolean' && (
              <label className="text-xs font-bold text-slate-600">Qué se verifica
                <input value={form.rule.metricLabel || ''} onChange={e => ruleSetter({ metricLabel: e.target.value })} className="mt-1 w-full rounded-lg border border-slate-200 px-3 py-2 text-sm font-normal" />
                <span className="mt-1 block font-normal text-slate-400">Cumple cuando la lectura es "Sí".</span>
              </label>
            )}
            <label className="text-xs font-bold text-slate-600">Vigencia de cada lectura (meses)
              <input type="number" min={1} max={36} value={form.rule.validityMonths} onChange={e => ruleSetter({ validityMonths: Number(e.target.value) })} className="mt-1 w-full rounded-lg border border-slate-200 px-3 py-2 text-sm font-normal" />
              <span className="mt-1 block font-normal text-slate-400">Pasado este plazo sin una lectura nueva, el covenant queda "sin dato".</span>
            </label>
            <label className="text-xs font-bold text-slate-600 md:col-span-2">Redacción del contrato
              <textarea value={form.description} onChange={e => setForm(f => ({ ...f, description: e.target.value }))} rows={2} className="mt-1 w-full rounded-lg border border-slate-200 px-3 py-2 text-sm font-normal" />
            </label>
          </div>
          <div className="flex justify-end gap-2">
            <button type="button" onClick={() => setShowForm(false)} className="rounded-xl border border-slate-200 px-4 py-2 text-sm font-bold text-slate-600">Cancelar</button>
            <button type="submit" disabled={saving} className="rounded-xl bg-[#0018e6] px-4 py-2 text-sm font-bold text-white disabled:opacity-50">{saving ? 'Guardando…' : 'Crear covenant'}</button>
          </div>
        </form>
      )}

      {loading ? <p className="text-sm text-slate-400">Cargando…</p> : rows.length === 0 ? (
        <div className="rounded-2xl border border-dashed border-slate-300 bg-white p-10 text-center">
          <BadgeCheck className="mx-auto h-8 w-8 text-slate-300" />
          <p className="mt-2 text-sm font-bold text-slate-700">Sin covenants externos</p>
          <p className="mt-1 text-xs text-slate-500">Da de alta la calificación mínima, el Buró o la opinión del SAT que pide el contrato.</p>
        </div>
      ) : (
        <div className="space-y-3">
          {rows.map(({ cov, data, ev, status }) => {
            const isOpen = expanded === cov.id;
            const history = sortReadings(data.readings).reverse();
            const canSyntage = data.rule.source === 'sat' || data.rule.source === 'buro';
            return (
              <div key={cov.id} className="overflow-hidden rounded-2xl border border-slate-200 bg-white">
                <div className="flex flex-wrap items-start gap-4 px-6 py-4">
                  <button onClick={() => setExpanded(isOpen ? null : cov.id)} className="mt-0.5 text-slate-400 hover:text-slate-700" aria-label={isOpen ? 'Contraer' : 'Expandir'}>
                    {isOpen ? <ChevronDown className="h-5 w-5" /> : <ChevronRight className="h-5 w-5" />}
                  </button>
                  <div className="min-w-[240px] flex-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <h4 className="text-sm font-black text-slate-900">{cov.name}</h4>
                      <StatusChip status={status} />
                      <span className="rounded-full border border-slate-200 bg-slate-50 px-2 py-0.5 text-[10px] font-black text-slate-600">{SOURCE_LABEL[data.rule.source]}</span>
                      {txName(cov.transactionId) && <span className="rounded-full border border-slate-200 bg-slate-100 px-2 py-0.5 text-[10px] font-black text-slate-700">{txName(cov.transactionId)}</span>}
                    </div>
                    <p className="mt-1 text-xs text-slate-500">
                      Requisito: <b className="text-slate-700">{requirementText(data.rule)}</b>{data.rule.agency ? ` · ${data.rule.agency}` : ''} · vigencia {data.rule.validityMonths} {data.rule.validityMonths === 1 ? 'mes' : 'meses'}
                    </p>
                    {status !== 'pausado' && ev.reasons.length > 0 && <p className={`mt-1 text-xs ${ev.status === 'incumple' ? 'text-rose-700' : ev.status === 'alerta' ? 'text-amber-700' : 'text-slate-500'}`}>{ev.reasons.join(' ')}</p>}
                  </div>
                  <div className="min-w-[170px] text-right">
                    <div className="text-[10px] font-black uppercase tracking-widest text-slate-400">Última lectura</div>
                    <div className="text-sm font-black text-slate-900">{ev.displayValue}</div>
                    <div className="text-[11px] text-slate-500">{ev.latest ? `${fmtDate(ev.latest.date)} · vence ${fmtDate(ev.expiresOn)}` : 'Sin lectura'}</div>
                  </div>
                  <div className="flex items-center gap-2">
                    {canSyntage && (
                      <button onClick={() => handleSyntage(cov, data)} disabled={busy === cov.id} title="Consultar Syntage por el RFC del cliente"
                        className="inline-flex items-center gap-1 rounded-lg border border-slate-200 px-2.5 py-1.5 text-xs font-bold text-slate-600 hover:border-slate-300 disabled:opacity-50">
                        <CloudDownload className="h-3.5 w-3.5" /> Syntage
                      </button>
                    )}
                    <button onClick={() => openReading(cov, data)} className="inline-flex items-center gap-1 rounded-lg bg-[#0018e6] px-2.5 py-1.5 text-xs font-bold text-white hover:bg-[#0012b0]">
                      <Plus className="h-3.5 w-3.5" /> Lectura
                    </button>
                    <button onClick={() => handleDelete(cov)} className="text-slate-300 hover:text-rose-500" aria-label="Eliminar covenant"><Trash2 className="h-4 w-4" /></button>
                  </div>
                </div>

                {isOpen && (
                  <div className="space-y-4 border-t border-slate-100 bg-slate-50/60 px-6 py-4">
                    {cov.description && <p className="text-xs text-slate-600">{cov.description}</p>}
                    {readingFor === cov.id && (
                      <div className="space-y-3 rounded-xl border border-slate-200 bg-white p-4">
                        <div className="grid gap-3 md:grid-cols-4">
                          <label className="text-xs font-bold text-slate-600">Fecha del documento
                            <input type="date" value={reading.date} max={today()} onChange={e => setReading(r => ({ ...r, date: e.target.value }))} className="mt-1 w-full rounded-lg border border-slate-200 px-3 py-2 text-sm font-normal" />
                          </label>
                          <label className="text-xs font-bold text-slate-600">{data.rule.kind === 'rating' ? 'Calificación' : data.rule.metricLabel || 'Valor'}
                            {data.rule.kind === 'boolean' ? (
                              <select value={reading.value} onChange={e => setReading(r => ({ ...r, value: e.target.value }))} className="mt-1 w-full rounded-lg border border-slate-200 px-3 py-2 text-sm font-normal">
                                <option value="">Selecciona…</option><option value="sí">Sí</option><option value="no">No</option>
                              </select>
                            ) : (
                              <input value={reading.value} onChange={e => setReading(r => ({ ...r, value: e.target.value }))} inputMode={data.rule.kind === 'number' ? 'decimal' : undefined}
                                placeholder={data.rule.kind === 'rating' ? 'HR A-, A-(mex)…' : ''} className="mt-1 w-full rounded-lg border border-slate-200 px-3 py-2 text-sm font-normal" />
                            )}
                            {data.rule.kind === 'rating' && reading.value && <span className="mt-1 block font-normal text-slate-400">{parseRating(reading.value) ? `= ${parseRating(reading.value)!.label}` : 'No se reconoce'}</span>}
                          </label>
                          {data.rule.kind === 'rating' ? (
                            <>
                              <label className="text-xs font-bold text-slate-600">Perspectiva
                                <select value={reading.outlook} onChange={e => setReading(r => ({ ...r, outlook: e.target.value as ExternalOutlook }))} className="mt-1 w-full rounded-lg border border-slate-200 px-3 py-2 text-sm font-normal">
                                  {(Object.keys(OUTLOOK_LABEL) as ExternalOutlook[]).map(o => <option key={o} value={o}>{OUTLOOK_LABEL[o]}</option>)}
                                </select>
                              </label>
                              <label className="text-xs font-bold text-slate-600">Calificadora
                                <select value={reading.agency} onChange={e => setReading(r => ({ ...r, agency: e.target.value }))} className="mt-1 w-full rounded-lg border border-slate-200 px-3 py-2 text-sm font-normal">
                                  <option value="">Sin especificar</option>
                                  {RATING_AGENCIES.map(a => <option key={a} value={a}>{a}</option>)}
                                </select>
                              </label>
                            </>
                          ) : (
                            <label className="text-xs font-bold text-slate-600 md:col-span-2">Notas
                              <input value={reading.notes} onChange={e => setReading(r => ({ ...r, notes: e.target.value }))} className="mt-1 w-full rounded-lg border border-slate-200 px-3 py-2 text-sm font-normal" />
                            </label>
                          )}
                        </div>
                        {data.rule.source === 'buro' && data.rule.kind === 'number' && fbs.buroScore != null && /score/i.test(data.rule.metricLabel || '') && (
                          <button type="button" onClick={() => setReading(r => ({ ...r, value: String(fbs.buroScore), date: fbs.buroFechaConsulta?.slice(0, 10) || r.date }))} className="text-xs font-bold text-[#0018e6] hover:underline">
                            Usar el score capturado en la ficha ({fbs.buroScore}{fbs.buroFechaConsulta ? `, ${fmtDate(fbs.buroFechaConsulta)}` : ''})
                          </button>
                        )}
                        <div className="flex flex-wrap items-center justify-between gap-3">
                          <label className="text-xs font-bold text-slate-600">Documento de soporte (PDF o imagen)
                            <input type="file" accept=".pdf,image/*" onChange={e => setReading(r => ({ ...r, file: e.target.files?.[0] || null }))} className="mt-1 block text-xs font-normal" />
                          </label>
                          <div className="flex gap-2">
                            <button type="button" onClick={() => setReadingFor(null)} className="rounded-lg border border-slate-200 px-3 py-1.5 text-xs font-bold text-slate-600">Cancelar</button>
                            <button type="button" onClick={() => handleAddReading(cov, data)} disabled={busy === cov.id} className="rounded-lg bg-[#0018e6] px-3 py-1.5 text-xs font-bold text-white disabled:opacity-50">{busy === cov.id ? 'Guardando…' : 'Guardar lectura'}</button>
                          </div>
                        </div>
                      </div>
                    )}
                    <div>
                      <div className="mb-2 text-[10px] font-black uppercase tracking-widest text-slate-400">Historial de lecturas</div>
                      {history.length === 0 ? <p className="text-xs text-slate-500">Sin lecturas.</p> : (
                        <table className="w-full text-xs">
                          <thead><tr className="text-left text-[10px] uppercase tracking-wider text-slate-400">
                            <th className="py-1 pr-3">Fecha</th><th className="py-1 pr-3">Valor</th><th className="py-1 pr-3">Fuente</th><th className="py-1 pr-3">Soporte</th><th className="py-1 pr-3">Capturó</th><th />
                          </tr></thead>
                          <tbody>
                            {history.map(r => (
                              <tr key={r.id} className="border-t border-slate-200">
                                <td className="py-1.5 pr-3 font-bold text-slate-700">{fmtDate(r.date)}</td>
                                <td className="py-1.5 pr-3">{formatReadingValue(data.rule, r)}{r.agency ? ` · ${r.agency}` : ''}</td>
                                <td className="py-1.5 pr-3">{r.origin === 'syntage' ? 'Syntage' : r.origin === 'documento' ? 'Documento' : 'Captura manual'}</td>
                                <td className="py-1.5 pr-3">
                                  {r.documentId ? <button onClick={() => openDocument(r.documentId!)} className="inline-flex items-center gap-1 font-bold text-[#0018e6] hover:underline"><FileText className="h-3 w-3" />{r.documentName || 'Abrir'}</button>
                                    : r.documentName || r.notes || '—'}
                                </td>
                                <td className="py-1.5 pr-3 text-slate-500">{r.capturedBy || '—'}</td>
                                <td className="py-1.5 text-right"><button onClick={() => handleDeleteReading(cov, data, r.id)} className="text-slate-300 hover:text-rose-500" aria-label="Eliminar lectura"><Trash2 className="h-3.5 w-3.5" /></button></td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      )}
                    </div>
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
};

export default ExternalCovenantsPanel;
