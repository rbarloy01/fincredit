import React, { useEffect, useMemo, useRef, useState } from 'react';
import { useClientMonitored } from '../clients/MonitoringContext';
import { Briefcase, CheckCircle2, Clock, Mail, Pencil, Phone, Plus, Save, Star, Trash2, UserRound, UsersRound, X } from 'lucide-react';
import { CrmActivity, CrmActivityType, CrmContact, CrmInfluence, CrmPriority, CrmRelationship, CrmTimelineItem, db } from '../../db/index';
import { HistorialMeta, MasterOrgPipelineMeta, MonitoringLineMeta, UnderwritingMeta } from '../../lib/pipelineAnalytics';
import { Session } from '../../services/auth';
import { computeLineBalance } from '../../lib/lineLedger';
import LineMovementsEditor from './LineMovementsEditor';
import { groupCrmMonitoringLines, linkCrmMonitoringLine, unlinkCrmMonitoringHistory } from '../../lib/crmTransactionLinks';

interface Props {
  clientId: string;
  session: Session;
  onOpenTransactions?: (transactionId?: string) => void;
}

const todayDateTime = () => `${new Date().toISOString().slice(0, 10)}T09:00`;

function toDateTimeInput(value?: string) {
  if (!value) return '';
  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) return value.slice(0, 16);
  const local = new Date(date.getTime() - date.getTimezoneOffset() * 60_000);
  return local.toISOString().slice(0, 16);
}

const emptyContact = (): Omit<CrmContact, 'id' | 'createdAt' | 'updatedAt'> => ({
  clientId: '',
  name: '',
  title: '',
  department: '',
  email: '',
  phone: '',
  influence: 'medium',
  relationship: 'neutral',
  isPrimary: false,
  notes: '',
  createdBy: '',
});

const emptyActivity = (): Omit<CrmActivity, 'id' | 'createdAt' | 'updatedAt'> => ({
  clientId: '',
  contactId: '',
  type: 'task',
  phase: 'Underwriting',
  recordType: 'Comunicación',
  nextStage: '',
  contactName: '',
  analystName: '',
  subject: '',
  quickNote: '',
  nextStep: '',
  detail: '',
  status: 'planned',
  priority: 'normal',
  dueAt: todayDateTime(),
  completedAt: '',
  ownerId: '',
  createdBy: '',
});

function fmtDate(value?: string) {
  if (!value) return 'Sin fecha';
  return new Intl.DateTimeFormat('es-MX', { dateStyle: 'medium', timeStyle: 'short' }).format(new Date(value));
}

function relativeTime(value?: string) {
  if (!value) return '';
  const t = new Date(value).getTime();
  if (!Number.isFinite(t)) return '';
  const diff = t - Date.now();
  const abs = Math.abs(diff);
  const day = 24 * 60 * 60 * 1000;
  const rtf = new Intl.RelativeTimeFormat('es-MX', { numeric: 'auto' });
  if (abs < 60 * 60 * 1000) return rtf.format(Math.round(diff / (60 * 1000)), 'minute');
  if (abs < day) return rtf.format(Math.round(diff / (60 * 60 * 1000)), 'hour');
  if (abs < 30 * day) return rtf.format(Math.round(diff / day), 'day');
  if (abs < 365 * day) return rtf.format(Math.round(diff / (30 * day)), 'month');
  return rtf.format(Math.round(diff / (365 * day)), 'year');
}

function timelineNodeStyle(item: CrmTimelineItem): { ring: string; icon: string } {
  if (item.kind === 'contact') return { ring: 'border-blue-200 bg-blue-50 text-blue-600', icon: 'contact' };
  if (item.status === 'done') return { ring: 'border-emerald-200 bg-emerald-50 text-emerald-600', icon: 'done' };
  if (item.status === 'canceled') return { ring: 'border-slate-200 bg-slate-100 text-slate-400', icon: 'canceled' };
  return { ring: 'border-indigo-200 bg-indigo-50 text-indigo-600', icon: 'planned' };
}

function timelineStatusChip(item: CrmTimelineItem): { label: string; cls: string } | null {
  if (item.kind === 'contact') return null;
  if (item.status === 'done') return { label: 'Completado', cls: 'bg-emerald-100 text-emerald-700' };
  if (item.status === 'canceled') return { label: 'Cancelado', cls: 'bg-slate-100 text-slate-500' };
  if (item.status === 'planned') return { label: 'Pendiente', cls: 'bg-indigo-100 text-indigo-700' };
  return null;
}

function relationshipClass(value: CrmRelationship) {
  if (value === 'champion') return 'bg-emerald-100 text-emerald-800 border-emerald-200';
  if (value === 'risk') return 'bg-rose-100 text-rose-800 border-rose-200';
  return 'bg-slate-100 text-slate-700 border-slate-200';
}

function priorityClass(value: CrmPriority) {
  if (value === 'high') return 'bg-rose-100 text-rose-800';
  if (value === 'low') return 'bg-slate-100 text-slate-600';
  return 'bg-indigo-100 text-indigo-700';
}

function typeLabel(value: CrmActivityType) {
  return {
    call: 'Llamada',
    meeting: 'Reunión',
    email: 'Correo',
    task: 'Tarea',
    note: 'Nota',
    review: 'Revisión',
  }[value];
}

const PHASES = ['Underwriting', 'Monitoring', 'Renovación', 'Apoyo'];
const RECORD_TYPES = ['Comunicación', 'Reunión', 'Doc. Recibido', 'Avance', 'Avance de etapa', 'Disposición', 'Nota'];
const STAGES = ['1. Contacto', '2. Term Sheet', '3. Checklist', '4. Análisis', '5. Due Diligence', '6. Contrato', '7. Disposición', 'Monitoring', 'Dormant', 'Terminado'];

const CATEGORIAS = ['Nuevo Cliente', 'Renovación', 'Reingreso'];
const PRIORIDADES = ['Crítico', 'Alto', 'Medio', 'Bajo'];
const MONITOREO_ESTATUS = ['Cumplimiento', 'Incumplimiento técnico', 'Incumplimiento'];
const RESULTADOS = ['En proceso', 'Aprobado', 'Cerrado', 'Rechazado por Axcess', 'Rechazado por cliente', 'Dormant'];
const REACTIVABLE_OPCIONES = ['Sí', 'No', 'Quizás'];

const emptyUnderwriting = (): UnderwritingMeta => ({
  folio: '', monto: null, montoAjustado: null, categoria: CATEGORIAS[0], prioridad: PRIORIDADES[2],
  etapaActual: '', diasEnEtapa: null, probCierre: '', primerContacto: '', fechaEstComite: '',
  analista: '', ultimaActualizacion: '', motivoRetraso: '', estatus: '',
});
const emptyMonitoringLine = (): MonitoringLineMeta => ({
  contrato: '', monto: null, saldoActual: null, pctUtilizacion: null, concentracionPortafolio: null,
  estatus: MONITOREO_ESTATUS[0], analista: '', ultimaActualizacion: '',
});
const emptyHistorial = (): HistorialMeta => ({
  folio: '', monto: null, categoria: CATEGORIAS[0], prioridad: PRIORIDADES[2], etapaDondeQuedo: '',
  diasEnProceso: null, analista: '', resultado: RESULTADOS[5], motivo: '', reactivable: REACTIVABLE_OPCIONES[1],
  fechaEstimadaReactivacion: '', dealVelocityDias: null,
});
const emptyPipelineMeta = (): MasterOrgPipelineMeta => ({ underwriting: null, monitoring: [], historial: [] });

const toPercentInput = (value: number | null | undefined) => {
  if (value === null || value === undefined || !Number.isFinite(value)) return '';
  return String(Math.round(value * 10000) / 100);
};

const fromPercentInput = (value: string) => {
  if (value === '') return null;
  const numeric = Number(value);
  return Number.isFinite(numeric) ? numeric / 100 : null;
};

const CrmPanel: React.FC<Props> = ({ clientId, session, onOpenTransactions }) => {
  const monitored = useClientMonitored();
  const [contacts, setContacts] = useState<CrmContact[]>([]);
  const [activities, setActivities] = useState<CrmActivity[]>([]);
  const [timeline, setTimeline] = useState<CrmTimelineItem[]>([]);
  const [contactDraft, setContactDraft] = useState(emptyContact);
  const [activityDraft, setActivityDraft] = useState(emptyActivity);
  const [editingContact, setEditingContact] = useState<CrmContact | null>(null);
  const [editingActivity, setEditingActivity] = useState<CrmActivity | null>(null);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [pipeline, setPipeline] = useState<MasterOrgPipelineMeta>(emptyPipelineMeta);
  const [pipelineSaving, setPipelineSaving] = useState(false);
  const [pipelineSaved, setPipelineSaved] = useState(false);
  const [crmLoaded, setCrmLoaded] = useState(false);
  const crmRequest = useRef(0);
  const [timelinePaged, setTimelinePaged] = useState(true);
  const [timelineVisibleCount, setTimelineVisibleCount] = useState(20);

  const loadCrm = async () => {
    const request = ++crmRequest.current;
    setLoading(true);
    setCrmLoaded(false);
    setError('');
    try {
      const [nextContacts, nextActivities, nextTimeline, nextPipeline] = await Promise.all([
        db.getCrmContacts(clientId),
        db.getCrmActivities(clientId),
        db.getCrmTimeline(clientId),
        db.getCrmPipelinesForClients([clientId]).then(result => result[clientId]),
      ]);
      if (request !== crmRequest.current) return;
      setCrmLoaded(true);
      setContacts(nextContacts);
      setActivities(nextActivities);
      setTimeline(nextTimeline);
      setPipeline(nextPipeline);
    } catch (err: any) {
      if (request === crmRequest.current) setError(err.message || 'No se pudo cargar CRM.');
    } finally {
      if (request === crmRequest.current) setLoading(false);
    }
  };

  const savePipeline = async () => {
    setPipelineSaving(true);
    setPipelineSaved(false);
    setError('');
    try {
      await db.setClientSetting(clientId, 'master_org_pipeline', pipeline);
      setPipelineSaved(true);
      window.setTimeout(() => setPipelineSaved(false), 2000);
    } catch (err: any) {
      setError(err.message || 'No se pudo guardar el pipeline.');
    } finally {
      setPipelineSaving(false);
    }
  };

  const addMonitoringLine = () => setPipeline(prev => ({ ...prev, monitoring: [...prev.monitoring, emptyMonitoringLine()] }));
  const removeMonitoringLine = (index: number) => setPipeline(prev => ({ ...prev, monitoring: prev.monitoring.filter((_, i) => i !== index) }));
  const updateMonitoringLine = (index: number, patch: Partial<MonitoringLineMeta>) =>
    setPipeline(prev => ({
      ...prev,
      monitoring: prev.monitoring.map((line, i) => {
        if (i !== index) return line;
        const next = { ...line, ...patch };
        if (!next.movimientos?.length) return next;
        const bal = computeLineBalance(next);
        return { ...next, saldoActual: bal.saldo, pctUtilizacion: bal.utilizacion };
      }),
    }));

  const addHistorial = () => setPipeline(prev => ({ ...prev, historial: [...prev.historial, emptyHistorial()] }));
  const removeHistorial = (index: number) => setPipeline(prev => ({ ...prev, historial: prev.historial.filter((_, i) => i !== index) }));
  const updateHistorial = (index: number, patch: Partial<HistorialMeta>) =>
    setPipeline(prev => ({ ...prev, historial: prev.historial.map((h, i) => (i === index ? { ...h, ...patch } : h)) }));

  useEffect(() => {
    setContactDraft({ ...emptyContact(), clientId, createdBy: session.userId });
    setActivityDraft({ ...emptyActivity(), clientId, createdBy: session.userId, ownerId: session.userId });
    setTimelinePaged(true);
    setTimelineVisibleCount(20);
    void loadCrm();
    return () => { ++crmRequest.current; };
  }, [clientId]);

  const openActivities = useMemo(() => activities.filter(item => item.status === 'planned'), [activities]);
  const doneActivities = useMemo(() => activities.filter(item => item.status === 'done'), [activities]);
  const primaryContact = contacts.find(contact => contact.isPrimary);
  const visibleTimeline = timelinePaged ? timeline.slice(0, timelineVisibleCount) : timeline;
  const hiddenTimelineCount = Math.max(0, timeline.length - visibleTimeline.length);
  const timelinePage = Math.max(1, Math.ceil(visibleTimeline.length / 20));
  const timelinePages = Math.max(1, Math.ceil(timeline.length / 20));

  const toggleTimelineMode = () => {
    setTimelineVisibleCount(20);
    setTimelinePaged(current => !current);
  };

  const saveContact = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!contactDraft.name.trim()) return;
    setSaving(true);
    try {
      await db.createCrmContact({
        ...contactDraft,
        clientId,
        createdBy: session.userId,
        name: contactDraft.name.trim(),
        email: contactDraft.email.trim(),
        phone: contactDraft.phone.trim(),
      });
      setContactDraft({ ...emptyContact(), clientId, createdBy: session.userId });
      await loadCrm();
    } catch (err: any) {
      setError(err.message || 'No se pudo guardar el contacto.');
    } finally {
      setSaving(false);
    }
  };

  const saveActivity = async (event: React.FormEvent) => {
    event.preventDefault();
    const subject = activityDraft.subject.trim() || activityDraft.quickNote.trim() || activityDraft.nextStep.trim();
    if (!subject) return;
    setSaving(true);
    try {
      await db.createCrmActivity({
        ...activityDraft,
        clientId,
        createdBy: session.userId,
        ownerId: session.userId,
        contactId: activityDraft.contactId || undefined,
        contactName: activityDraft.contactName || contacts.find(contact => contact.id === activityDraft.contactId)?.name || '',
        dueAt: activityDraft.dueAt || undefined,
        subject,
      });
      setActivityDraft({ ...emptyActivity(), clientId, createdBy: session.userId, ownerId: session.userId });
      await loadCrm();
    } catch (err: any) {
      setError(err.message || 'No se pudo guardar la actividad.');
    } finally {
      setSaving(false);
    }
  };

  const completeActivity = async (activity: CrmActivity) => {
    await db.updateCrmActivity(activity.id, {
      status: 'done',
      completedAt: new Date().toISOString(),
    });
    await loadCrm();
  };

  const saveEditedContact = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!editingContact?.name.trim()) return;
    setSaving(true);
    setError('');
    try {
      const original = contacts.find(contact => contact.id === editingContact.id);
      const changedFields = original ? [
        ['nombre', original.name, editingContact.name],
        ['cargo', original.title, editingContact.title],
        ['area', original.department, editingContact.department],
        ['email', original.email, editingContact.email],
        ['telefono', original.phone, editingContact.phone],
        ['influencia', original.influence, editingContact.influence],
        ['relacion', original.relationship, editingContact.relationship],
        ['principal', String(original.isPrimary), String(editingContact.isPrimary)],
        ['notas', original.notes, editingContact.notes],
      ].filter(([, before, after]) => String(before || '').trim() !== String(after || '').trim()).map(([label]) => label) : [];
      await db.updateCrmContact(editingContact.id, {
        name: editingContact.name.trim(),
        title: editingContact.title.trim(),
        department: editingContact.department.trim(),
        email: editingContact.email.trim(),
        phone: editingContact.phone.trim(),
        influence: editingContact.influence,
        relationship: editingContact.relationship,
        isPrimary: editingContact.isPrimary,
        notes: editingContact.notes.trim(),
      });
      if (changedFields.length) {
        await db.createCrmActivity({
          clientId,
          contactId: editingContact.id,
          type: 'note',
          phase: 'Apoyo',
          recordType: 'Nota',
          nextStage: '',
          contactName: editingContact.name.trim(),
          analystName: '',
          subject: `Contacto actualizado: ${editingContact.name.trim()}`,
          quickNote: `Campos modificados: ${changedFields.join(', ')}`,
          nextStep: '',
          detail: '',
          status: 'done',
          priority: 'normal',
          dueAt: undefined,
          completedAt: new Date().toISOString(),
          ownerId: session.userId,
          createdBy: session.userId,
        });
      }
      setEditingContact(null);
      await loadCrm();
    } catch (err: any) {
      setError(err.message || 'No se pudo actualizar el contacto.');
    } finally {
      setSaving(false);
    }
  };

  const saveEditedActivity = async (event: React.FormEvent) => {
    event.preventDefault();
    const subject = editingActivity?.subject.trim() || editingActivity?.quickNote.trim() || editingActivity?.nextStep.trim();
    if (!editingActivity || !subject) return;
    setSaving(true);
    setError('');
    try {
      const isDone = editingActivity.status === 'done';
      await db.updateCrmActivity(editingActivity.id, {
        contactId: editingActivity.contactId || undefined,
        type: editingActivity.type,
        phase: editingActivity.phase,
        recordType: editingActivity.recordType,
        nextStage: editingActivity.nextStage,
        contactName: editingActivity.contactName || contacts.find(contact => contact.id === editingActivity.contactId)?.name || '',
        analystName: editingActivity.analystName.trim(),
        subject,
        quickNote: editingActivity.quickNote.trim(),
        nextStep: editingActivity.nextStep.trim(),
        detail: editingActivity.detail.trim(),
        status: editingActivity.status,
        priority: editingActivity.priority,
        dueAt: editingActivity.dueAt || undefined,
        completedAt: isDone ? editingActivity.completedAt || new Date().toISOString() : '',
        ownerId: editingActivity.ownerId || session.userId,
      });
      setEditingActivity(null);
      await loadCrm();
    } catch (err: any) {
      setError(err.message || 'No se pudo actualizar la actividad.');
    } finally {
      setSaving(false);
    }
  };

  const removeContact = async (contact: CrmContact) => {
    if (!confirm(`¿Eliminar contacto "${contact.name}"?`)) return;
    await db.deleteCrmContact(contact.id);
    await loadCrm();
  };

  const removeActivity = async (activity: CrmActivity) => {
    if (!confirm(`¿Eliminar actividad "${activity.subject}"?`)) return;
    await db.deleteCrmActivity(activity.id);
    await loadCrm();
  };

  const inputClass = 'crm-input w-full rounded-lg border border-slate-300 bg-white px-3 py-2.5 text-sm font-semibold text-slate-800 outline-none focus:ring-2 focus:ring-blue-200';
  const labelClass = 'mb-1 block text-[10px] font-black uppercase tracking-widest text-slate-500';

  if (loading) {
    return (
      <div className="flex items-center justify-center py-20">
        <svg className="h-8 w-8 animate-spin text-indigo-500" viewBox="0 0 24 24" fill="none">
          <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4" />
          <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8v8H4z" />
        </svg>
      </div>
    );
  }

  if (!crmLoaded) return <div role="alert" className="rounded-lg border border-rose-200 bg-rose-50 p-5 text-sm text-rose-800">
    <p>{error || 'No se pudo cargar CRM.'}</p>
    <button type="button" onClick={() => void loadCrm()} className="mt-2 font-bold underline">Reintentar</button>
  </div>;

  return (
    <div className="crm-page crm-detail space-y-5">
      {error && (
        <div className="rounded-lg border border-rose-200 bg-rose-50 px-4 py-3 text-sm font-bold text-rose-700">
          {error}
        </div>
      )}

      <div className="grid grid-cols-1 gap-3 xl:grid-cols-4">
        <div className="crm-card crm-metric crm-metric-slate">
          <p className="text-[11px] font-black uppercase tracking-wider text-slate-500">Contactos</p>
          <p className="mt-1 text-2xl font-black text-slate-900">{contacts.length}</p>
        </div>
        <div className="crm-card crm-metric crm-metric-amber">
          <p className="text-[11px] font-black uppercase tracking-wider text-amber-700">Pendientes</p>
          <p className="mt-1 text-2xl font-black text-amber-700">{openActivities.length}</p>
        </div>
        <div className="crm-card crm-metric crm-metric-emerald">
          <p className="text-[11px] font-black uppercase tracking-wider text-emerald-700">Completadas</p>
          <p className="mt-1 text-2xl font-black text-emerald-700">{doneActivities.length}</p>
        </div>
        <div className="crm-card crm-metric crm-metric-blue">
          <p className="text-[11px] font-black uppercase tracking-wider text-blue-700">Contacto principal</p>
          <p className="mt-1 truncate text-lg font-black text-slate-900">{primaryContact?.name || 'Sin asignar'}</p>
        </div>
      </div>

      <div className="crm-card p-5">
        <div className="mb-4 flex items-center justify-between gap-3 border-b border-slate-200 pb-3">
          <div className="flex items-center gap-2">
            <Briefcase className="h-4 w-4 text-indigo-600" />
            <h2 className="text-sm font-black uppercase tracking-widest text-slate-900">Pipeline (Master Org)</h2>
          </div>
          <button
            type="button"
            onClick={savePipeline}
            disabled={pipelineSaving}
            className="flex items-center gap-2 rounded-lg bg-indigo-700 px-3 py-2 text-xs font-black text-white hover:bg-indigo-600 disabled:opacity-50"
          >
            <Save className="h-3.5 w-3.5" />
            {pipelineSaving ? 'Guardando…' : pipelineSaved ? 'Guardado ✓' : 'Guardar pipeline'}
          </button>
        </div>

        <div className="grid grid-cols-1 gap-5 xl:grid-cols-3">
          {/* Underwriting */}
          <div>
            <label className="mb-3 flex items-center gap-2 text-sm font-bold text-slate-600">
              <input
                className="h-4 w-4 rounded border-slate-300 text-indigo-600"
                type="checkbox"
                checked={!!pipeline.underwriting}
                onChange={e => setPipeline(prev => ({ ...prev, underwriting: e.target.checked ? emptyUnderwriting() : null }))}
              />
              Deal activo en Underwriting
            </label>
            {pipeline.underwriting && (
              <div className="space-y-3">
                <label>
                  <span className={labelClass}>Monto</span>
                  <input
                    className={inputClass}
                    type="number"
                    value={pipeline.underwriting.monto ?? ''}
                    onChange={e => setPipeline(prev => ({ ...prev, underwriting: prev.underwriting && { ...prev.underwriting, monto: e.target.value === '' ? null : Number(e.target.value) } }))}
                    placeholder="MXN"
                  />
                </label>
                <label>
                  <span className={labelClass}>Categoría</span>
                  <select
                    className={inputClass}
                    value={pipeline.underwriting.categoria}
                    onChange={e => setPipeline(prev => ({ ...prev, underwriting: prev.underwriting && { ...prev.underwriting, categoria: e.target.value } }))}
                  >
                    {CATEGORIAS.map(c => <option key={c} value={c}>{c}</option>)}
                  </select>
                </label>
                <label>
                  <span className={labelClass}>Prioridad</span>
                  <select
                    className={inputClass}
                    value={pipeline.underwriting.prioridad}
                    onChange={e => setPipeline(prev => ({ ...prev, underwriting: prev.underwriting && { ...prev.underwriting, prioridad: e.target.value } }))}
                  >
                    {PRIORIDADES.map(p => <option key={p} value={p}>{p}</option>)}
                  </select>
                </label>
                <label>
                  <span className={labelClass}>Fecha estimada de comité</span>
                  <input
                    className={inputClass}
                    type="date"
                    value={pipeline.underwriting.fechaEstComite}
                    onChange={e => setPipeline(prev => ({ ...prev, underwriting: prev.underwriting && { ...prev.underwriting, fechaEstComite: e.target.value } }))}
                  />
                </label>
                <p className="text-[11px] font-semibold text-slate-400">La etapa actual se calcula en vivo desde el Timeline (más abajo) — no se edita aquí.</p>
              </div>
            )}
          </div>

          {/* Monitoring */}
          <div>
            <div className="mb-3 flex items-center justify-between">
              <p className={labelClass}>Líneas de monitoreo</p>
              <button type="button" onClick={() => onOpenTransactions ? onOpenTransactions() : addMonitoringLine()} className="flex items-center gap-1 rounded-md border border-slate-200 px-2 py-1 text-[10px] font-black uppercase tracking-wider text-slate-600 hover:bg-slate-50">
                <Plus className="h-3 w-3" />{onOpenTransactions ? 'Administrar transacciones' : 'Agregar'}
              </button>
            </div>
            <div className="space-y-4">
              <p className="text-xs text-slate-500">Las líneas vinculadas muestran los datos de Transacciones. Edita allí su monto, saldo, disposiciones y estado.</p>
              <p className="text-xs text-slate-500">Las transacciones cerradas conservan su historial y se consultan por separado de las líneas actuales.</p>
              {pipeline.monitoring.length === 0 && <p className="text-xs font-semibold text-slate-400">Sin líneas. Agrega una transacción para iniciar su monitoreo.</p>}
              {groupCrmMonitoringLines(pipeline.monitoring).filter(group => group.id !== 'manual').map(group => (
                <details key={group.id} open={group.id === 'current'} className="rounded-lg border border-slate-200 p-3">
                  <summary className="cursor-pointer text-sm font-bold text-slate-700">{group.title} ({group.entries.length})</summary>
                  <div className="mt-3 space-y-3">
                  {group.id === 'current' && group.entries.length === 0 && <p className="text-xs text-slate-500">Sin transacciones en monitoreo.</p>}
                  {group.entries.map(({ line, index: i }) => line.transactionId ? (
                <div key={line.transactionId} className="rounded-lg border border-indigo-200 bg-indigo-50/40 p-3 space-y-2">
                  <div className="flex items-center justify-between gap-2">
                    <p className="text-sm font-black text-slate-800">{line.contrato}</p>
                    {!line.orphaned && <button type="button" onClick={() => onOpenTransactions?.(line.transactionId)} className="text-xs font-bold text-indigo-700 hover:underline">Ver / editar transacción</button>}
                  </div>
                  <p className="text-xs font-semibold text-slate-500">{line.orphaned ? 'Transacción no disponible · antecedente conservado' : `Vinculada a Transacciones · ${line.pipelineStage}`}</p>
                  <div className="grid grid-cols-2 gap-2 text-xs">
                    <p>Monto autorizado: <strong>{line.monto === null ? 'N/D' : new Intl.NumberFormat('es-MX', { style: 'currency', currency: line.currency || 'MXN' }).format(line.monto)}</strong></p>
                    <p>Saldo actual: <strong>{line.saldoActual === null ? 'N/D' : new Intl.NumberFormat('es-MX', { style: 'currency', currency: line.currency || 'MXN' }).format(line.saldoActual)}</strong></p>
                    <p>Utilización: <strong>{line.pctUtilizacion === null ? 'N/D' : `${(line.pctUtilizacion * 100).toFixed(2)}%`}</strong></p>
                    <p>Estado del analista: <strong>{!monitored || line.monitoringPaused ? 'Sin monitoreo' : line.estatus}</strong></p>
                    <p>Analista: <strong>{line.analista || 'Sin asignar'}</strong></p>
                    <p>Última actualización: <strong>{line.ultimaActualizacion || 'Sin fecha'}</strong></p>
                  </div>
                  {!!line.crmHistory?.length && <details className="text-xs text-slate-500"><summary className="cursor-pointer font-bold">{line.crmHistory.length} captura(s) anterior(es) de CRM</summary>
                    {line.crmHistory.map((old, index) => <p key={index} className="mt-1">{old.contrato} · monto {old.monto ?? 'N/D'} · saldo {old.saldoActual ?? 'N/D'} · {old.estatus || 'Sin estatus'} · {old.movimientos?.length || 0} movimiento(s) conservado(s) <button type="button" className="ml-2 font-bold text-indigo-700 underline" onClick={() => setPipeline(prev => unlinkCrmMonitoringHistory(prev, line.transactionId!, index))}>Restaurar como captura sin vínculo</button></p>)}
                  </details>}
                </div>
              ) : (
                <div key={i} className="space-y-2 rounded-lg border border-slate-200 p-3">
                  <p className="text-xs font-semibold text-amber-700">Captura manual sin transacción vinculada</p>
                  {pipeline.monitoring.some(candidate => candidate.transactionId && !candidate.orphaned) && <label className="block text-xs font-bold text-slate-600">
                    Vincular con una transacción (se conserva esta captura como antecedente)
                    <select className={inputClass} value="" onChange={e => { const id = e.target.value; setPipeline(prev => linkCrmMonitoringLine(prev, i, id)); }}>
                      <option value="">Seleccionar transacción…</option>
                      {pipeline.monitoring.filter(candidate => candidate.transactionId && !candidate.orphaned).map(candidate => <option key={candidate.transactionId} value={candidate.transactionId}>{candidate.contrato}</option>)}
                    </select>
                  </label>}
                  <div className="flex items-end justify-between gap-2">
                    <label className="flex-1">
                      <span className={labelClass}>Folio / contrato</span>
                      <input
                        className={`${inputClass} !py-1.5 text-xs`}
                        value={line.contrato}
                        onChange={e => updateMonitoringLine(i, { contrato: e.target.value })}
                        placeholder="Contrato, línea o facility"
                      />
                    </label>
                    <button type="button" onClick={() => removeMonitoringLine(i)} className="ml-2 rounded-md p-1.5 text-slate-400 hover:bg-rose-50 hover:text-rose-600">
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  </div>
                  <div className="grid grid-cols-2 gap-2">
                    <label>
                      <span className={labelClass}>Monto original</span>
                      <input className={`${inputClass} !py-1.5 text-xs`} type="number" value={line.monto ?? ''} onChange={e => updateMonitoringLine(i, { monto: e.target.value === '' ? null : Number(e.target.value) })} placeholder="0.00" />
                    </label>
                    <label>
                      <span className={labelClass}>Saldo actual {line.movimientos?.length ? '(calculado)' : ''}</span>
                      <input
                        className={`${inputClass} !py-1.5 text-xs ${line.movimientos?.length ? 'bg-slate-100' : ''}`}
                        type="number"
                        readOnly={!!line.movimientos?.length}
                        value={line.saldoActual ?? ''}
                        onChange={e => updateMonitoringLine(i, { saldoActual: e.target.value === '' ? null : Number(e.target.value) })}
                        placeholder="0.00"
                      />
                    </label>
                  </div>
                  <LineMovementsEditor movements={line.movimientos || []} onChange={movimientos => updateMonitoringLine(i, { movimientos })} />
                  <div className="grid grid-cols-2 gap-2">
                    <label>
                      <span className={labelClass}>Utilización (calculada)</span>
                      <input className={`${inputClass} !py-1.5 text-xs bg-slate-100`} readOnly value={(() => { const u = computeLineBalance(line).utilizacion; return u === null || !Number.isFinite(u) ? '' : `${(u * 100).toFixed(2)}%`; })()} placeholder="—" />
                    </label>
                    <label>
                      <span className={labelClass}>Estatus</span>
                      <select className={`${inputClass} !py-1.5 text-xs`} value={line.estatus} onChange={e => updateMonitoringLine(i, { estatus: e.target.value })}>
                        {(monitored ? MONITOREO_ESTATUS : MONITOREO_ESTATUS.filter(st => !st.startsWith('Incumplimiento'))).map(s => <option key={s} value={s}>{s}</option>)}
                      </select>
                    </label>
                  </div>
                  <div className="grid grid-cols-2 gap-2">
                    <label>
                      <span className={labelClass}>Concentración portafolio (%)</span>
                      <input className={`${inputClass} !py-1.5 text-xs`} type="number" step="0.01" min="0" value={toPercentInput(line.concentracionPortafolio)} onChange={e => updateMonitoringLine(i, { concentracionPortafolio: fromPercentInput(e.target.value) })} placeholder="0.00" />
                    </label>
                    <label>
                      <span className={labelClass}>Última actualización</span>
                      <input className={`${inputClass} !py-1.5 text-xs`} type="date" value={line.ultimaActualizacion} onChange={e => updateMonitoringLine(i, { ultimaActualizacion: e.target.value })} />
                    </label>
                  </div>
                  <label>
                    <span className={labelClass}>Analista</span>
                    <input className={`${inputClass} !py-1.5 text-xs`} value={line.analista} onChange={e => updateMonitoringLine(i, { analista: e.target.value })} placeholder="Responsable" />
                  </label>
                </div>
                  ))}
                  </div>
                </details>
              ))}
            </div>
          </div>

          {/* Historial: un cliente puede tener más de un desenlace (ej. rechazado y luego aprobado en un reingreso) */}
          <div>
            <div className="mb-3 flex items-center justify-between">
              <p className={labelClass}>Desenlaces históricos</p>
              <button type="button" onClick={addHistorial} className="flex items-center gap-1 rounded-md border border-slate-200 px-2 py-1 text-[10px] font-black uppercase tracking-wider text-slate-600 hover:bg-slate-50">
                <Plus className="h-3 w-3" />Agregar
              </button>
            </div>
            <div className="space-y-4">
              {pipeline.historial.length === 0 && <p className="text-xs font-semibold text-slate-400">Sin desenlaces registrados.</p>}
              {pipeline.historial.map((h, i) => (
                <div key={i} className="space-y-2 rounded-lg border border-slate-200 p-3">
                  <div className="flex items-center justify-between gap-2">
                    <select className={`${inputClass} !py-1.5 text-xs`} value={h.resultado} onChange={e => updateHistorial(i, { resultado: e.target.value })}>
                      {RESULTADOS.map(r => <option key={r} value={r}>{r}</option>)}
                    </select>
                    <button type="button" onClick={() => removeHistorial(i)} className="ml-2 rounded-md p-1.5 text-slate-400 hover:bg-rose-50 hover:text-rose-600">
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  </div>
                  <input className={`${inputClass} !py-1.5 text-xs`} value={h.motivo} onChange={e => updateHistorial(i, { motivo: e.target.value })} placeholder="Motivo: riesgo identificado, tasa muy alta…" />
                  <div className="grid grid-cols-2 gap-2">
                    <select className={`${inputClass} !py-1.5 text-xs`} value={h.reactivable} onChange={e => updateHistorial(i, { reactivable: e.target.value })}>
                      {REACTIVABLE_OPCIONES.map(r => <option key={r} value={r}>{`Reactivable: ${r}`}</option>)}
                    </select>
                    <input className={`${inputClass} !py-1.5 text-xs`} type="number" value={h.dealVelocityDias ?? ''} onChange={e => updateHistorial(i, { dealVelocityDias: e.target.value === '' ? null : Number(e.target.value) })} placeholder="Deal velocity (días)" />
                  </div>
                </div>
              ))}
            </div>
          </div>
        </div>
      </div>

      <div className="grid grid-cols-1 gap-6 xl:grid-cols-[0.9fr_1.1fr]">
        <section className="space-y-4">
          <div className="crm-card p-5">
            <div className="mb-4 flex items-center gap-2 border-b border-slate-200 pb-3">
              <UsersRound className="h-4 w-4 text-blue-600" />
              <h2 className="text-sm font-black uppercase tracking-widest text-slate-900">Nuevo contacto</h2>
            </div>
            <form onSubmit={saveContact} className="space-y-3">
              <label>
                <span className={labelClass}>Nombre</span>
                <input className={inputClass} value={contactDraft.name} onChange={e => setContactDraft(prev => ({ ...prev, name: e.target.value }))} placeholder="Nombre completo" />
              </label>
              <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
                <label>
                  <span className={labelClass}>Cargo</span>
                  <input className={inputClass} value={contactDraft.title} onChange={e => setContactDraft(prev => ({ ...prev, title: e.target.value }))} placeholder="CFO, Legal, Tesorería" />
                </label>
                <label>
                  <span className={labelClass}>Área</span>
                  <input className={inputClass} value={contactDraft.department} onChange={e => setContactDraft(prev => ({ ...prev, department: e.target.value }))} placeholder="Finanzas" />
                </label>
              </div>
              <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
                <label>
                  <span className={labelClass}>Email</span>
                  <input className={inputClass} type="email" value={contactDraft.email} onChange={e => setContactDraft(prev => ({ ...prev, email: e.target.value }))} placeholder="correo@empresa.com" />
                </label>
                <label>
                  <span className={labelClass}>Teléfono</span>
                  <input className={inputClass} value={contactDraft.phone} onChange={e => setContactDraft(prev => ({ ...prev, phone: e.target.value }))} placeholder="+52..." />
                </label>
              </div>
              <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
                <label>
                  <span className={labelClass}>Influencia</span>
                  <select className={inputClass} value={contactDraft.influence} onChange={e => setContactDraft(prev => ({ ...prev, influence: e.target.value as CrmInfluence }))}>
                    <option value="medium">Media</option>
                    <option value="high">Alta</option>
                    <option value="decision_maker">Decisor</option>
                    <option value="low">Baja</option>
                  </select>
                </label>
                <label>
                  <span className={labelClass}>Relación</span>
                  <select className={inputClass} value={contactDraft.relationship} onChange={e => setContactDraft(prev => ({ ...prev, relationship: e.target.value as CrmRelationship }))}>
                    <option value="neutral">Neutral</option>
                    <option value="champion">Aliado</option>
                    <option value="risk">Riesgo</option>
                  </select>
                </label>
              </div>
              <label className="flex items-center gap-2 text-sm font-bold text-slate-600">
                <input className="h-4 w-4 rounded border-slate-300 text-blue-600" type="checkbox" checked={contactDraft.isPrimary} onChange={e => setContactDraft(prev => ({ ...prev, isPrimary: e.target.checked }))} />
                Contacto principal
              </label>
              <label>
                <span className={labelClass}>Notas</span>
                <textarea className={`${inputClass} min-h-20`} value={contactDraft.notes} onChange={e => setContactDraft(prev => ({ ...prev, notes: e.target.value }))} placeholder="Preferencias, contexto y señales de relación" />
              </label>
              <button disabled={saving || !contactDraft.name.trim()} className="flex w-full items-center justify-center gap-2 rounded-lg bg-blue-700 px-4 py-3 text-sm font-black text-white hover:bg-blue-600 disabled:opacity-50">
                <Plus className="h-4 w-4" />
                Agregar contacto
              </button>
            </form>
          </div>

          <div className="space-y-3">
            {contacts.map(contact => (
              <article key={contact.id} className="crm-card p-4">
                {editingContact?.id === contact.id ? (
                  <form onSubmit={saveEditedContact} className="space-y-3">
                    <label>
                      <span className={labelClass}>Nombre</span>
                      <input className={inputClass} value={editingContact.name} onChange={e => setEditingContact(prev => prev ? ({ ...prev, name: e.target.value }) : prev)} />
                    </label>
                    <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
                      <label>
                        <span className={labelClass}>Cargo</span>
                        <input className={inputClass} value={editingContact.title} onChange={e => setEditingContact(prev => prev ? ({ ...prev, title: e.target.value }) : prev)} />
                      </label>
                      <label>
                        <span className={labelClass}>Área</span>
                        <input className={inputClass} value={editingContact.department} onChange={e => setEditingContact(prev => prev ? ({ ...prev, department: e.target.value }) : prev)} />
                      </label>
                    </div>
                    <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
                      <label>
                        <span className={labelClass}>Email</span>
                        <input className={inputClass} type="email" value={editingContact.email} onChange={e => setEditingContact(prev => prev ? ({ ...prev, email: e.target.value }) : prev)} />
                      </label>
                      <label>
                        <span className={labelClass}>Teléfono</span>
                        <input className={inputClass} value={editingContact.phone} onChange={e => setEditingContact(prev => prev ? ({ ...prev, phone: e.target.value }) : prev)} />
                      </label>
                    </div>
                    <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
                      <label>
                        <span className={labelClass}>Influencia</span>
                        <select className={inputClass} value={editingContact.influence} onChange={e => setEditingContact(prev => prev ? ({ ...prev, influence: e.target.value as CrmInfluence }) : prev)}>
                          <option value="medium">Media</option>
                          <option value="high">Alta</option>
                          <option value="decision_maker">Decisor</option>
                          <option value="low">Baja</option>
                        </select>
                      </label>
                      <label>
                        <span className={labelClass}>Relación</span>
                        <select className={inputClass} value={editingContact.relationship} onChange={e => setEditingContact(prev => prev ? ({ ...prev, relationship: e.target.value as CrmRelationship }) : prev)}>
                          <option value="neutral">Neutral</option>
                          <option value="champion">Aliado</option>
                          <option value="risk">Riesgo</option>
                        </select>
                      </label>
                    </div>
                    <label className="flex items-center gap-2 text-sm font-bold text-slate-600">
                      <input className="h-4 w-4 rounded border-slate-300 text-blue-600" type="checkbox" checked={editingContact.isPrimary} onChange={e => setEditingContact(prev => prev ? ({ ...prev, isPrimary: e.target.checked }) : prev)} />
                      Contacto principal
                    </label>
                    <label>
                      <span className={labelClass}>Notas</span>
                      <textarea className={`${inputClass} min-h-20`} value={editingContact.notes} onChange={e => setEditingContact(prev => prev ? ({ ...prev, notes: e.target.value }) : prev)} />
                    </label>
                    <div className="flex items-center justify-end gap-2">
                      <button type="button" onClick={() => setEditingContact(null)} className="rounded-lg border border-slate-200 px-3 py-2 text-xs font-black text-slate-600 hover:bg-slate-50">
                        <X className="mr-1 inline h-3.5 w-3.5" />
                        Cancelar
                      </button>
                      <button disabled={saving || !editingContact.name.trim()} className="rounded-lg bg-blue-700 px-3 py-2 text-xs font-black text-white hover:bg-blue-600 disabled:opacity-50">
                        <Save className="mr-1 inline h-3.5 w-3.5" />
                        Guardar
                      </button>
                    </div>
                  </form>
                ) : (
                  <>
                    <div className="flex items-start justify-between gap-3">
                      <div className="min-w-0">
                        <div className="flex items-center gap-2">
                          <h3 className="truncate text-sm font-black text-slate-900">{contact.name}</h3>
                          {contact.isPrimary && <Star className="h-3.5 w-3.5 fill-amber-400 text-amber-400" />}
                        </div>
                        <p className="mt-1 text-xs font-bold text-slate-500">{[contact.title, contact.department].filter(Boolean).join(' · ') || 'Sin cargo'}</p>
                      </div>
                      <div className="flex items-center gap-1">
                        <button onClick={() => setEditingContact(contact)} className="rounded-md p-2 text-slate-500 hover:bg-blue-50 hover:text-blue-700" title="Editar contacto">
                          <Pencil className="h-4 w-4" />
                        </button>
                        <button onClick={() => removeContact(contact)} className="rounded-md p-2 text-slate-400 hover:bg-rose-50 hover:text-rose-600" title="Eliminar contacto">
                          <Trash2 className="h-4 w-4" />
                        </button>
                      </div>
                    </div>
                    <div className="mt-3 flex flex-wrap gap-2">
                      <span className={`rounded-md border px-2 py-1 text-[10px] font-black uppercase tracking-wider ${relationshipClass(contact.relationship)}`}>{contact.relationship}</span>
                      <span className="rounded-md border border-slate-200 bg-slate-50 px-2 py-1 text-[10px] font-black uppercase tracking-wider text-slate-600">{contact.influence}</span>
                    </div>
                    {(contact.email || contact.phone) && (
                      <div className="mt-3 space-y-1 text-xs font-semibold text-slate-500">
                        {contact.email && <p className="flex items-center gap-2"><Mail className="h-3.5 w-3.5" />{contact.email}</p>}
                        {contact.phone && <p className="flex items-center gap-2"><Phone className="h-3.5 w-3.5" />{contact.phone}</p>}
                      </div>
                    )}
                    {contact.notes && <p className="mt-3 text-sm leading-6 text-slate-600">{contact.notes}</p>}
                  </>
                )}
              </article>
            ))}
          </div>
        </section>

        <section className="space-y-4">
          <div className="crm-card p-5">
            <div className="mb-4 flex items-center gap-2 border-b border-slate-200 pb-3">
              <Clock className="h-4 w-4 text-blue-600" />
              <h2 className="text-sm font-black uppercase tracking-widest text-slate-900">Nueva actividad</h2>
            </div>
            <form onSubmit={saveActivity} className="space-y-3">
              <div className="grid grid-cols-1 gap-3 md:grid-cols-3">
                <label>
                  <span className={labelClass}>Fase</span>
                  <select className={inputClass} value={activityDraft.phase} onChange={e => setActivityDraft(prev => ({ ...prev, phase: e.target.value }))}>
                    {PHASES.map(phase => <option key={phase} value={phase}>{phase}</option>)}
                  </select>
                </label>
                <label>
                  <span className={labelClass}>Tipo de registro</span>
                  <select
                    className={inputClass}
                    value={activityDraft.recordType}
                    onChange={e => {
                      const recordType = e.target.value;
                      const type = recordType === 'Reunión' ? 'meeting' : recordType === 'Doc. Recibido' ? 'review' : recordType === 'Nota' ? 'note' : 'email';
                      setActivityDraft(prev => ({ ...prev, recordType, type }));
                    }}
                  >
                    {RECORD_TYPES.map(recordType => <option key={recordType} value={recordType}>{recordType}</option>)}
                  </select>
                </label>
                <label>
                  <span className={labelClass}>Nueva etapa</span>
                  <select className={inputClass} value={activityDraft.nextStage} onChange={e => setActivityDraft(prev => ({ ...prev, nextStage: e.target.value }))}>
                    <option value="">Sin cambio</option>
                    {STAGES.map(stage => <option key={stage} value={stage}>{stage}</option>)}
                  </select>
                </label>
              </div>
              <div className="grid grid-cols-1 gap-3 md:grid-cols-3">
                <label>
                  <span className={labelClass}>Canal</span>
                  <select className={inputClass} value={activityDraft.type} onChange={e => setActivityDraft(prev => ({ ...prev, type: e.target.value as CrmActivityType }))}>
                    <option value="task">Tarea</option>
                    <option value="call">Llamada</option>
                    <option value="meeting">Reunión</option>
                    <option value="email">Correo</option>
                    <option value="review">Revisión</option>
                    <option value="note">Nota</option>
                  </select>
                </label>
                <label>
                  <span className={labelClass}>Prioridad</span>
                  <select className={inputClass} value={activityDraft.priority} onChange={e => setActivityDraft(prev => ({ ...prev, priority: e.target.value as CrmPriority }))}>
                    <option value="normal">Normal</option>
                    <option value="high">Alta</option>
                    <option value="low">Baja</option>
                  </select>
                </label>
                <label>
                  <span className={labelClass}>Fecha</span>
                  <input className={inputClass} type="datetime-local" value={activityDraft.dueAt || ''} onChange={e => setActivityDraft(prev => ({ ...prev, dueAt: e.target.value }))} />
                </label>
              </div>
              <label>
                <span className={labelClass}>Asunto</span>
                <input className={inputClass} value={activityDraft.subject} onChange={e => setActivityDraft(prev => ({ ...prev, subject: e.target.value }))} placeholder="Dar seguimiento a estados financieros de junio" />
              </label>
              <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
                <label>
                  <span className={labelClass}>Contacto</span>
                  <select
                    className={inputClass}
                    value={activityDraft.contactId || ''}
                    onChange={e => {
                      const contactId = e.target.value;
                      setActivityDraft(prev => ({ ...prev, contactId, contactName: contacts.find(contact => contact.id === contactId)?.name || prev.contactName }));
                    }}
                  >
                    <option value="">Sin contacto ligado</option>
                    {contacts.map(contact => <option key={contact.id} value={contact.id}>{contact.name}</option>)}
                  </select>
                </label>
                <label>
                  <span className={labelClass}>Contacto en tracker</span>
                  <input className={inputClass} value={activityDraft.contactName} onChange={e => setActivityDraft(prev => ({ ...prev, contactName: e.target.value }))} placeholder="Nombre si aún no está en contactos" />
                </label>
              </div>
              <label>
                <span className={labelClass}>Analista</span>
                <input className={inputClass} value={activityDraft.analystName} onChange={e => setActivityDraft(prev => ({ ...prev, analystName: e.target.value }))} placeholder="Denise C., Corde M., etc." />
              </label>
              <label>
                <span className={labelClass}>Nota rápida</span>
                <textarea className={`${inputClass} min-h-20`} value={activityDraft.quickNote} onChange={e => setActivityDraft(prev => ({ ...prev, quickNote: e.target.value }))} placeholder="Resumen corto de lo que pasó" />
              </label>
              <label>
                <span className={labelClass}>Siguiente paso</span>
                <textarea className={`${inputClass} min-h-20`} value={activityDraft.nextStep} onChange={e => setActivityDraft(prev => ({ ...prev, nextStep: e.target.value }))} placeholder="Qué toca hacer después" />
              </label>
              <label>
                <span className={labelClass}>Detalle</span>
                <textarea className={`${inputClass} min-h-20`} value={activityDraft.detail} onChange={e => setActivityDraft(prev => ({ ...prev, detail: e.target.value }))} placeholder="Contexto, acuerdos y próximos pasos" />
              </label>
              <button disabled={saving || !(activityDraft.subject.trim() || activityDraft.quickNote.trim() || activityDraft.nextStep.trim())} className="flex w-full items-center justify-center gap-2 rounded-lg bg-slate-950 px-4 py-3 text-sm font-black text-white hover:bg-slate-800 disabled:opacity-50">
                <Plus className="h-4 w-4" />
                Agregar actividad
              </button>
            </form>
          </div>

          <div className="crm-card overflow-hidden">
            <div className="border-b border-slate-200 bg-slate-50 px-5 py-4">
              <h2 className="text-sm font-black uppercase tracking-widest text-slate-900">Pendientes</h2>
            </div>
            <div className="divide-y divide-slate-100">
              {openActivities.length === 0 && <p className="px-5 py-8 text-center text-sm font-semibold text-slate-400">Sin actividades pendientes</p>}
              {openActivities.map(activity => (
                <article key={activity.id} className="p-5">
                  {editingActivity?.id === activity.id ? (
                    <form onSubmit={saveEditedActivity} className="space-y-3">
                      <div className="grid grid-cols-1 gap-3 md:grid-cols-3">
                        <label>
                          <span className={labelClass}>Fase</span>
                          <select className={inputClass} value={editingActivity.phase} onChange={e => setEditingActivity(prev => prev ? ({ ...prev, phase: e.target.value }) : prev)}>
                            {PHASES.map(phase => <option key={phase} value={phase}>{phase}</option>)}
                          </select>
                        </label>
                        <label>
                          <span className={labelClass}>Tipo</span>
                          <select className={inputClass} value={editingActivity.recordType} onChange={e => setEditingActivity(prev => prev ? ({ ...prev, recordType: e.target.value }) : prev)}>
                            {RECORD_TYPES.map(recordType => <option key={recordType} value={recordType}>{recordType}</option>)}
                          </select>
                        </label>
                        <label>
                          <span className={labelClass}>Etapa</span>
                          <select className={inputClass} value={editingActivity.nextStage} onChange={e => setEditingActivity(prev => prev ? ({ ...prev, nextStage: e.target.value }) : prev)}>
                            <option value="">Sin cambio</option>
                            {STAGES.map(stage => <option key={stage} value={stage}>{stage}</option>)}
                          </select>
                        </label>
                      </div>
                      <div className="grid grid-cols-1 gap-3 md:grid-cols-3">
                        <label>
                          <span className={labelClass}>Canal</span>
                          <select className={inputClass} value={editingActivity.type} onChange={e => setEditingActivity(prev => prev ? ({ ...prev, type: e.target.value as CrmActivityType }) : prev)}>
                            <option value="task">Tarea</option>
                            <option value="call">Llamada</option>
                            <option value="meeting">Reunión</option>
                            <option value="email">Correo</option>
                            <option value="review">Revisión</option>
                            <option value="note">Nota</option>
                          </select>
                        </label>
                        <label>
                          <span className={labelClass}>Prioridad</span>
                          <select className={inputClass} value={editingActivity.priority} onChange={e => setEditingActivity(prev => prev ? ({ ...prev, priority: e.target.value as CrmPriority }) : prev)}>
                            <option value="normal">Normal</option>
                            <option value="high">Alta</option>
                            <option value="low">Baja</option>
                          </select>
                        </label>
                        <label>
                          <span className={labelClass}>Fecha</span>
                          <input className={inputClass} type="datetime-local" value={toDateTimeInput(editingActivity.dueAt)} onChange={e => setEditingActivity(prev => prev ? ({ ...prev, dueAt: e.target.value }) : prev)} />
                        </label>
                      </div>
                      <label>
                        <span className={labelClass}>Asunto</span>
                        <input className={inputClass} value={editingActivity.subject} onChange={e => setEditingActivity(prev => prev ? ({ ...prev, subject: e.target.value }) : prev)} />
                      </label>
                      <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
                        <label>
                          <span className={labelClass}>Contacto</span>
                          <select
                            className={inputClass}
                            value={editingActivity.contactId || ''}
                            onChange={e => {
                              const contactId = e.target.value;
                              setEditingActivity(prev => prev ? ({ ...prev, contactId, contactName: contacts.find(contact => contact.id === contactId)?.name || prev.contactName }) : prev);
                            }}
                          >
                            <option value="">Sin contacto ligado</option>
                            {contacts.map(contact => <option key={contact.id} value={contact.id}>{contact.name}</option>)}
                          </select>
                        </label>
                        <label>
                          <span className={labelClass}>Contacto en tracker</span>
                          <input className={inputClass} value={editingActivity.contactName} onChange={e => setEditingActivity(prev => prev ? ({ ...prev, contactName: e.target.value }) : prev)} />
                        </label>
                      </div>
                      <label>
                        <span className={labelClass}>Analista</span>
                        <input className={inputClass} value={editingActivity.analystName} onChange={e => setEditingActivity(prev => prev ? ({ ...prev, analystName: e.target.value }) : prev)} />
                      </label>
                      <label>
                        <span className={labelClass}>Nota rápida</span>
                        <textarea className={`${inputClass} min-h-20`} value={editingActivity.quickNote} onChange={e => setEditingActivity(prev => prev ? ({ ...prev, quickNote: e.target.value }) : prev)} />
                      </label>
                      <label>
                        <span className={labelClass}>Siguiente paso</span>
                        <textarea className={`${inputClass} min-h-20`} value={editingActivity.nextStep} onChange={e => setEditingActivity(prev => prev ? ({ ...prev, nextStep: e.target.value }) : prev)} />
                      </label>
                      <label>
                        <span className={labelClass}>Detalle</span>
                        <textarea className={`${inputClass} min-h-20`} value={editingActivity.detail} onChange={e => setEditingActivity(prev => prev ? ({ ...prev, detail: e.target.value }) : prev)} />
                      </label>
                      <div className="flex items-center justify-end gap-2">
                        <button type="button" onClick={() => setEditingActivity(null)} className="rounded-lg border border-slate-200 px-3 py-2 text-xs font-black text-slate-600 hover:bg-slate-50">
                          <X className="mr-1 inline h-3.5 w-3.5" />
                          Cancelar
                        </button>
                        <button disabled={saving || !(editingActivity.subject.trim() || editingActivity.quickNote.trim() || editingActivity.nextStep.trim())} className="rounded-lg bg-blue-700 px-3 py-2 text-xs font-black text-white hover:bg-blue-600 disabled:opacity-50">
                          <Save className="mr-1 inline h-3.5 w-3.5" />
                          Guardar
                        </button>
                      </div>
                    </form>
                  ) : (
                    <>
                      <div className="flex items-start justify-between gap-3">
                        <div>
                          <p className="text-sm font-black text-slate-900">{activity.subject}</p>
                          <p className="mt-1 text-xs font-bold text-slate-500">{activity.phase || 'Sin fase'} · {activity.recordType || typeLabel(activity.type)} · {fmtDate(activity.dueAt)}</p>
                        </div>
                        <div className="flex items-center gap-1">
                          <button onClick={() => setEditingActivity(activity)} className="rounded-md p-2 text-slate-500 hover:bg-blue-50 hover:text-blue-700" title="Editar actividad">
                            <Pencil className="h-4 w-4" />
                          </button>
                          <button onClick={() => completeActivity(activity)} className="rounded-md p-2 text-emerald-600 hover:bg-emerald-50" title="Marcar como completada">
                            <CheckCircle2 className="h-4 w-4" />
                          </button>
                          <button onClick={() => removeActivity(activity)} className="rounded-md p-2 text-slate-400 hover:bg-rose-50 hover:text-rose-600" title="Eliminar actividad">
                            <Trash2 className="h-4 w-4" />
                          </button>
                        </div>
                      </div>
                      <div className="mt-3 flex flex-wrap gap-2">
                        <span className={`rounded-md px-2 py-1 text-[10px] font-black uppercase tracking-wider ${priorityClass(activity.priority)}`}>{activity.priority}</span>
                        {(activity.contactName || activity.contactId) && <span className="rounded-md bg-slate-100 px-2 py-1 text-[10px] font-black uppercase tracking-wider text-slate-600">{activity.contactName || contacts.find(c => c.id === activity.contactId)?.name || 'Contacto'}</span>}
                        {activity.nextStage && <span className="rounded-md bg-emerald-100 px-2 py-1 text-[10px] font-black uppercase tracking-wider text-emerald-700">{activity.nextStage}</span>}
                        {activity.analystName && <span className="rounded-md bg-blue-100 px-2 py-1 text-[10px] font-black uppercase tracking-wider text-blue-700">{activity.analystName}</span>}
                      </div>
                      {activity.quickNote && <p className="mt-3 text-sm leading-6 text-slate-700">{activity.quickNote}</p>}
                      {activity.nextStep && <p className="mt-2 text-sm font-bold leading-6 text-slate-600">Siguiente paso: {activity.nextStep}</p>}
                      {activity.detail && <p className="mt-2 text-sm leading-6 text-slate-500">{activity.detail}</p>}
                    </>
                  )}
                </article>
              ))}
            </div>
          </div>

          <div className="crm-card p-5">
            <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-200 pb-3">
              <h2 className="text-sm font-black uppercase tracking-widest text-slate-900">Timeline</h2>
              <div className="flex items-center gap-2">
                {timeline.length > 20 && (
                  <button
                    type="button"
                    onClick={toggleTimelineMode}
                    className="rounded-lg border border-slate-200 px-3 py-1.5 text-[10px] font-black uppercase tracking-wider text-slate-600 transition hover:bg-slate-50"
                  >
                    {timelinePaged ? 'Mostrar todo' : 'Ver 20 en 20'}
                  </button>
                )}
                {timeline.length > 0 && (
                  <span className="rounded-md bg-slate-100 px-2 py-0.5 text-[10px] font-black text-slate-500">
                    {timelinePaged ? `${visibleTimeline.length}/${timeline.length} · Pag. ${timelinePage}/${timelinePages}` : `${timeline.length} total`}
                  </span>
                )}
              </div>
            </div>
            <div className="relative mt-5">
              {timeline.length === 0 && <p className="py-8 text-center text-sm font-semibold text-slate-400">Aún no hay historia CRM para este cliente</p>}
              {timeline.length > 0 && <span className="absolute left-4 top-2 bottom-2 w-px bg-slate-200" aria-hidden />}
              <div className="space-y-5">
                {visibleTimeline.map(item => {
                  const nodeStyle = timelineNodeStyle(item);
                  const chip = timelineStatusChip(item);
                  return (
                    <div key={`${item.kind}-${item.id}-${item.at}`} className="relative flex gap-3">
                      <div className={`z-10 mt-0.5 flex h-8 w-8 flex-shrink-0 items-center justify-center rounded-full border-2 ${nodeStyle.ring}`}>
                        {nodeStyle.icon === 'contact' ? <UserRound className="h-4 w-4" />
                          : nodeStyle.icon === 'done' ? <CheckCircle2 className="h-4 w-4" />
                          : nodeStyle.icon === 'canceled' ? <Trash2 className="h-4 w-4" />
                          : <Clock className="h-4 w-4" />}
                      </div>
                      <div className="min-w-0 flex-1 pb-1">
                        <div className="flex flex-wrap items-center gap-2">
                          <p className="text-sm font-black text-slate-900">{item.title || 'Actividad'}</p>
                          {chip && <span className={`rounded-md px-1.5 py-0.5 text-[9px] font-black uppercase tracking-wider ${chip.cls}`}>{chip.label}</span>}
                        </div>
                        <p className="mt-0.5 text-xs font-bold text-slate-400" title={fmtDate(item.at)}>
                          {relativeTime(item.at)} <span className="text-slate-300">·</span> {fmtDate(item.at)}
                        </p>
                        {item.detail && <p className="mt-1.5 text-sm leading-6 text-slate-600">{item.detail}</p>}
                      </div>
                    </div>
                  );
                })}
                {timelinePaged && hiddenTimelineCount > 0 && (
                  <div className="relative pl-11">
                    <button
                      type="button"
                      onClick={() => setTimelineVisibleCount(count => Math.min(count + 20, timeline.length))}
                      className="rounded-lg border border-slate-200 px-3 py-2 text-xs font-black text-slate-600 transition hover:bg-slate-50"
                    >
                      Cargar siguientes {Math.min(20, hiddenTimelineCount)} ({hiddenTimelineCount} restantes)
                    </button>
                  </div>
                )}
              </div>
            </div>
          </div>
        </section>
      </div>
    </div>
  );
};

export default CrmPanel;
