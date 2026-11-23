import { COMPLIANCE_LOG_KEY, type ComplianceLog } from '../../lib/covenantCompliance';
import { loadTapePortfolio } from '../../lib/tapePortfolio';
import React, { useEffect, useMemo, useState } from 'react';
import { isClientMonitored } from '../../lib/clientStatus';
import {
  Activity,
  AlertTriangle,
  CalendarDays,
  CheckCircle2,
  CircleDollarSign,
  ClipboardCheck,
  FileSpreadsheet,
  FileText,
  Filter,
  Landmark,
  Loader2,
  Search,
  ShieldCheck,
  TrendingDown,
  TrendingUp,
} from 'lucide-react';
import { db, Client, Covenant_DB, FinancialStatement_DB, Transaction } from '../../db/index';
import { ALL_FACILITIES } from '../../lib/facilityHistory';
import { buildEvents, buildCovenantMatrix, type CovenantMatrix, type LifeRow, type TimelineEvent, type PipelineMetaMap } from '../../lib/lifecycleTimeline';
import { facilityLife, statementsDuringLife, dispositionStatus, DISPOSITION_STATUS_LABEL, type FacilityDisposition, type FacilityLife } from '../../lib/facilityLife';
import type { LifecycleLoanTape } from '../../lib/lifecycleLoanTape';
import { parseFinancialNumber } from '../../lib/numberParsing';

type Disposition = FacilityDisposition;

const pipelineMetaKey = (clientId: string) => `finmonitor_transaction_pipeline_meta_${clientId}`;

type DispositionMap = Record<string, Disposition[]>;

const dispositionsKey = (clientId: string) => `finmonitor_transaction_dispositions_${clientId}`;

type FacilitySummary = {
  id: string;
  name: string;
  type: string;
  amount: number;
  currency: string;
  startDate: string;
  endDate: string;
  status: 'vigente' | 'vencida' | 'terminada' | 'sin-fecha' | 'pausado';
};

const eventIcon = {
  contract: Landmark,
  disposition: CircleDollarSign,
  payment: CircleDollarSign,
  aforo: ShieldCheck,
  statement: FileText,
  loantape: FileSpreadsheet,
  covenant: ClipboardCheck,
  maturity: CalendarDays,
  comment: FileText,
  default: AlertTriangle,
};

const severityClass = {
  good: 'bg-emerald-50 text-emerald-700 border-emerald-200',
  warning: 'bg-amber-50 text-amber-700 border-amber-200',
  bad: 'bg-rose-50 text-rose-700 border-rose-200',
  info: 'bg-indigo-50 text-indigo-700 border-indigo-200',
};

const dotClass = {
  good: 'bg-emerald-500',
  warning: 'bg-amber-500',
  bad: 'bg-rose-500',
  info: 'bg-indigo-500',
};

function parsePeriodDate(value?: string) {
  if (!value) return '';
  const clean = String(value).trim();
  if (/^\d{4}-\d{2}/.test(clean)) return clean.length === 7 ? `${clean}-01` : clean.substring(0, 10);

  const monthMap: Record<string, string> = {
    ene: '01',
    feb: '02',
    mar: '03',
    abr: '04',
    may: '05',
    jun: '06',
    jul: '07',
    ago: '08',
    sep: '09',
    oct: '10',
    nov: '11',
    dic: '12',
  };
  const match = clean.toLowerCase().match(/(ene|feb|mar|abr|may|jun|jul|ago|sep|oct|nov|dic)[\s-]*(\d{2,4})/);
  if (!match) return '';
  const year = match[2].length === 2 ? `20${match[2]}` : match[2];
  return `${year}-${monthMap[match[1]]}-01`;
}

function fmtDate(value?: string) {
  if (!value) return 'Sin fecha';
  const d = new Date(/^\d{4}-\d{2}-\d{2}$/.test(value) ? `${value}T12:00:00` : value);
  if (Number.isNaN(d.getTime())) return value;
  return new Intl.DateTimeFormat('es-MX', { month: 'short', year: 'numeric' }).format(d).replace('.', '');
}

function fmtFullDate(value?: string) {
  if (!value) return 'Sin fecha';
  const d = new Date(/^\d{4}-\d{2}-\d{2}$/.test(value) ? `${value}T12:00:00` : value);
  if (Number.isNaN(d.getTime())) return value;
  return new Intl.DateTimeFormat('es-MX', { day: '2-digit', month: 'short', year: 'numeric' }).format(d).replace('.', '');
}

function fmtCurrency(value: number | undefined, currency: string) {
  if (value === undefined || value === null) return '';
  return new Intl.NumberFormat('es-MX', {
    style: 'currency',
    currency,
    maximumFractionDigits: 0,
  }).format(value);
}

function lifeOf(row: LifeRow, tx: Transaction): FacilityLife {
  return facilityLife({ ...tx, closedAt: row.pipelineMeta[tx.id]?.closedAt }, row.dispositions[tx.id] || [], row.pipelineMeta[tx.id]?.pipelineStage);
}

function facilitySummaries(row: LifeRow): FacilitySummary[] {
  return row.transactions.map(tx => {
    const life = lifeOf(row, tx);
    const startDate = life.start || tx.createdAt || '';
    const endDate = life.end || '';
    const status: FacilitySummary['status'] = tx.monitoringPaused ? 'pausado' : life.status;
    return {
      id: tx.id,
      name: tx.name || tx.creditType || 'Facility sin nombre',
      type: tx.creditType || row.client.creditType?.join(', ') || 'Sin tipo',
      amount: tx.originalAmount || 0,
      currency: tx.currency || row.client.currency || 'MXN',
      startDate,
      endDate,
      status,
    };
  }).sort((a, b) => new Date(b.startDate || 0).getTime() - new Date(a.startDate || 0).getTime());
}

function covenantSeverity(status: string): TimelineEvent['severity'] {
  if (status === 'incumple') return 'bad';
  if (status === 'alerta') return 'warning';
  if (status === 'cumple') return 'good';
  return 'info';
}

const cellClass: Record<string, string> = {
  cumple: 'bg-emerald-50 text-emerald-800',
  alerta: 'bg-amber-50 text-amber-800',
  incumple: 'bg-rose-100 text-rose-800 font-black',
};

const CovenantLifeMatrix: React.FC<{ matrix: CovenantMatrix }> = ({ matrix }) => {
  const { life } = matrix;
  const breaches = matrix.rows.reduce((n, r) => n + r.cells.filter(c => c.status === 'incumple').length, 0);
  return (
    <section className="mb-8 rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
      <div className="mb-4 flex flex-col gap-1 md:flex-row md:items-end md:justify-between">
        <div>
          <h2 className="text-sm font-black uppercase tracking-widest text-slate-900">Covenants durante la vigencia · {matrix.facilityName}</h2>
          <p className="mt-1 text-xs font-semibold text-slate-500">
            {life.start ? fmtFullDate(life.start) : '¿?'} → {life.end ? fmtFullDate(life.end) : 'sin fecha'} · {life.status === 'terminada' ? 'terminada' : life.status}
            {' '}· {matrix.periods.length} cortes mensuales · {matrix.statementCount} con EEFF · {matrix.missingStatementMonths.length} sin EEFF
            {matrix.generalOnly ? ' · la facility no tiene covenants propios: se muestran los generales del cliente con límite' : ''}
          </p>
        </div>
        {matrix.rows.length > 0 && matrix.periods.length > 0 && (
          <span className={`rounded-full px-3 py-1 text-xs font-black ${breaches ? 'bg-rose-100 text-rose-700' : 'bg-emerald-100 text-emerald-700'}`}>{breaches ? `${breaches} incumplimiento${breaches !== 1 ? 's' : ''} en su vida` : 'Sin incumplimientos en su vida'}</span>
        )}
      </div>
      {!matrix.rows.length ? (
        <p className="text-sm font-semibold text-slate-500">Esta facility no tiene covenants financieros con límite. Asígnalos en Indicadores financieros (detalle del covenant → Facility).</p>
      ) : !matrix.periods.length ? (
        <p className="text-sm font-semibold text-slate-500">No hay estados financieros con corte dentro de la vigencia de esta facility.</p>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full text-xs">
            <thead>
              <tr className="text-left text-slate-500">
                <th className="py-1.5 pr-3">Covenant</th>
                <th className="pr-3">Límite</th>
                {matrix.periods.map(p => <th key={p} className="px-2 text-right whitespace-nowrap">{p.slice(0, 7)}{matrix.missingStatementMonths.includes(p) && <span className="block text-xs font-normal">Sin EEFF</span>}</th>)}
              </tr>
            </thead>
            <tbody>
              {matrix.rows.map(r => (
                <tr key={r.id} className="border-t border-slate-100">
                  <td className="py-1.5 pr-3 font-bold text-slate-800">{r.name}</td>
                  <td className="pr-3 font-mono text-slate-500 whitespace-nowrap">{r.requirement}</td>
                  {r.cells.map((c, i) => <td key={i} className={`px-2 py-1 text-right font-mono whitespace-nowrap ${cellClass[c.status] || 'text-slate-400'}`}>{c.display}<span className="block text-[10px]">{c.status === 'incumple' ? `Incumple${c.level ? ` · nivel ${c.level}` : ''}` : c.status === 'no_aplica' ? 'No aplica' : c.status === 'sin_dato' ? 'Sin dato' : c.status === 'alerta' ? 'Alerta' : 'Cumple'}</span><span className="block text-[9px] opacity-70">{c.requirement}</span></td>)}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
};

function eventScore(event: TimelineEvent) {
  if (event.severity === 'bad') return -2;
  if (event.severity === 'warning') return -1;
  if (event.severity === 'good') return 1;
  return 0;
}

const LifecyclePage: React.FC = () => {
  const [clients, setClients] = useState<Client[]>([]);
  const [rows, setRows] = useState<LifeRow[]>([]);
  const [selectedClientId, setSelectedClientId] = useState<string>(ALL_FACILITIES);
  const [selectedTransactionId, setSelectedTransactionId] = useState<string>(ALL_FACILITIES);
  // Buscador de cliente (sustituye al dropdown): texto libre, coincidencias sin acentos, Enter o clic selecciona.
  const [clientQuery, setClientQuery] = useState('');
  const [clientSearchOpen, setClientSearchOpen] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    db.getClients().then(loaded => {
      if (!active) return;
      setClients(loaded);
      if (loaded.length) setSelectedClientId(loaded[0].id);
      else setLoading(false);
    }).catch((err: any) => {
      if (active) {
        setError(err.message || 'No se pudieron cargar los clientes.');
        setLoading(false);
      }
    });
    return () => { active = false; };
  }, []);

  useEffect(() => {
    const client = clients.find(item => item.id === selectedClientId);
    if (!client) return;
    let active = true;
    const load = async () => {
      setLoading(true);
      setError(null);
      try {
        // La cronología solo necesita al cliente seleccionado, no todas las carteras de la organización.
        let loanTapeError = false;
        let complianceError = false;
        const [transactions, statements, covenants, loanTapes, dispositions, pipelineMeta, complianceLog] = await Promise.all([
          db.getTransactions(client.id),
          db.getStatements(client.id),
          db.getCovenants(client.id),
          db.getLoanTapesForLifecycle(client.id).catch(() => { loanTapeError = true; return []; }),
          db.getClientSetting<DispositionMap>(client.id, dispositionsKey(client.id), {}),
          db.getClientSetting<PipelineMetaMap>(client.id, pipelineMetaKey(client.id), {}),
          db.getClientSetting<ComplianceLog>(client.id, COMPLIANCE_LOG_KEY, {}).catch(() => { complianceError = true; return {}; }),
          loadTapePortfolio(client.id),
        ]);
        let annotationError = false;
        const annotations = await db.getAnnotationsForCovenants(covenants.map(c => c.id)).catch(() => { annotationError = true; return {}; });
        if (active) setRows([{ client, transactions, statements, covenants, loanTapes, dispositions, pipelineMeta, loanTapeError, annotations, annotationError, complianceLog, complianceError }]);
      } catch (err: any) {
        if (active) setError(err.message || 'No se pudo cargar la línea de vida.');
      } finally {
        if (active) setLoading(false);
      }
    };
    load();
    return () => { active = false; };
  }, [clients, selectedClientId]);

  const selectedRow = useMemo(() => {
    return rows.find(row => row.client.id === selectedClientId);
  }, [rows, selectedClientId]);

  const transactionOptions = selectedRow?.transactions || [];

  useEffect(() => {
    setSelectedTransactionId(ALL_FACILITIES);
  }, [selectedClientId]);

  const events = useMemo(() => {
    if (!selectedRow) return [];
    return buildEvents(selectedRow, selectedTransactionId);
  }, [selectedRow, selectedTransactionId]);

  const facilities = useMemo(() => {
    if (!selectedRow) return [];
    return facilitySummaries(selectedRow);
  }, [selectedRow]);

  const covenantMatrix = useMemo(() => {
    if (!selectedRow || selectedTransactionId === ALL_FACILITIES) return null;
    const tx = selectedRow.transactions.find(t => t.id === selectedTransactionId);
    if (!tx) return null;
    return buildCovenantMatrix(selectedRow, tx);
  }, [selectedRow, selectedTransactionId]);

  const filteredEvents = events;
  const foldText = (v: string) => v.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
  const clientMatches = useMemo(() => {
    const q = foldText(clientQuery.trim());
    const list = q ? clients.filter(c => foldText(c.name || '').includes(q)) : clients;
    return [...list].sort((a, b) => (a.name || '').localeCompare(b.name || '')).slice(0, 12);
  }, [clients, clientQuery]);
  const selectedClientName = clients.find(c => c.id === selectedClientId)?.name || '';
  const pickClient = (id: string) => { setSelectedClientId(id); setClientQuery(''); setClientSearchOpen(false); };

  const summary = useMemo(() => {
    const selected = selectedRow?.transactions.find(tx => tx.id === selectedTransactionId);
    const balance = selected ? selected.originalAmount || 0 : selectedRow?.loanTapes.at(0) ? selectedRow.loanTapes[0].stats.total : selectedRow?.client.totalCreditValue || 0;
    return {
      credits: selected ? 1 : selectedRow?.transactions.length || 0,
      events: events.length,
      riskEvents: events.filter(event => event.severity === 'bad' || event.severity === 'warning').length,
      health: events.reduce((sum, event) => sum + eventScore(event), 0),
      balance,
    };
  }, [selectedRow, events, selectedTransactionId]);

  if (loading) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-slate-50">
        <div className="flex items-center gap-3 rounded-xl border border-slate-200 bg-white px-5 py-4 text-sm font-black text-slate-600 shadow-sm">
          <Loader2 className="h-5 w-5 animate-spin text-indigo-600" />
          Cargando línea de vida...
        </div>
      </div>
    );
  }

  if (error) {
    return (
      <div className="min-h-screen bg-slate-50 p-8">
        <div className="rounded-2xl border border-rose-200 bg-rose-50 p-6 text-rose-700">
          <p className="font-black">No se pudo cargar la sección</p>
          <p className="mt-1 text-sm font-semibold">{error}</p>
        </div>
      </div>
    );
  }

  if (!selectedRow) {
    return (
      <div className="flex min-h-screen flex-col items-center justify-center bg-slate-50 p-8 text-center">
        <Activity className="mb-4 h-12 w-12 text-slate-300" />
        <h1 className="text-2xl font-black text-slate-900">Línea de vida</h1>
        <p className="mt-2 text-sm font-semibold text-slate-500">Crea un cliente para comenzar a visualizar la vida de sus créditos.</p>
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-slate-50 p-8">
      <div className="mb-8 flex flex-col gap-5 xl:flex-row xl:items-end xl:justify-between">
        <div>
          <div className="mb-3 inline-flex items-center gap-2 rounded-full border border-indigo-100 bg-indigo-50 px-3 py-1 text-[11px] font-black uppercase tracking-widest text-indigo-700">
            <Activity className="h-3.5 w-3.5" />
            Monitoreo por crédito
          </div>
          <h1 className="text-3xl font-black tracking-tight text-slate-900">Línea de vida</h1>
          <p className="mt-1 max-w-2xl text-sm font-semibold text-slate-500">
            Cronología de contratos, pagos, aforo, covenants, estados financieros y loan tapes para cada crédito.
          </p>
        </div>

        <div className="grid gap-3 md:grid-cols-2 xl:min-w-[560px]">
          <div className="relative block">
            <span className="mb-1 block text-[10px] font-black uppercase tracking-widest text-slate-400">Cliente</span>
            <div className="relative">
              <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
              <input
                value={clientSearchOpen ? clientQuery : selectedClientName}
                onFocus={() => { setClientSearchOpen(true); setClientQuery(''); }}
                onBlur={() => window.setTimeout(() => setClientSearchOpen(false), 150)}
                onChange={event => { setClientQuery(event.target.value); setClientSearchOpen(true); }}
                onKeyDown={event => {
                  if (event.key === 'Enter' && clientMatches[0]) { event.preventDefault(); pickClient(clientMatches[0].id); (event.target as HTMLInputElement).blur(); }
                  if (event.key === 'Escape') { setClientSearchOpen(false); (event.target as HTMLInputElement).blur(); }
                }}
                placeholder="Buscar cliente..."
                className="h-11 w-full rounded-xl border border-slate-200 bg-white pl-9 pr-3 text-sm font-bold text-slate-700 outline-none focus:ring-2 focus:ring-indigo-300"
              />
            </div>
            {clientSearchOpen && (
              <ul className="absolute z-20 mt-1 max-h-72 w-full overflow-auto rounded-xl border border-slate-200 bg-white py-1 shadow-lg">
                {clientMatches.length ? clientMatches.map(client => (
                  <li key={client.id}>
                    <button
                      type="button"
                      onMouseDown={event => { event.preventDefault(); pickClient(client.id); }}
                      className={`block w-full px-3 py-2 text-left text-sm font-semibold hover:bg-indigo-50 ${client.id === selectedClientId ? 'text-indigo-700' : 'text-slate-700'}`}
                    >
                      {client.name}
                    </button>
                  </li>
                )) : <li className="px-3 py-2 text-sm text-slate-400">Sin coincidencias</li>}
              </ul>
            )}
          </div>
          <label className="block">
            <span className="mb-1 block text-[10px] font-black uppercase tracking-widest text-slate-400">Crédito</span>
            <select
              value={selectedTransactionId}
              onChange={event => setSelectedTransactionId(event.target.value)}
              className="h-11 w-full rounded-xl border border-slate-200 bg-white px-3 text-sm font-bold text-slate-700 outline-none focus:ring-2 focus:ring-indigo-300"
            >
              <option value={ALL_FACILITIES}>Todos los créditos</option>
              {transactionOptions.map(tx => (
                <option key={tx.id} value={tx.id}>{tx.name || tx.creditType || 'Crédito sin nombre'}</option>
              ))}
            </select>
          </label>
        </div>
      </div>

      <div className="mb-8 grid grid-cols-2 gap-4 xl:grid-cols-5">
        <div className="rounded-2xl border border-slate-200 bg-white p-4">
          <p className="text-[10px] font-black uppercase tracking-widest text-slate-400">Cliente</p>
          <p className="mt-1 truncate text-lg font-black text-slate-900">{selectedRow.client.name}</p>
        </div>
        <div className="rounded-2xl border border-slate-200 bg-white p-4">
          <p className="text-[10px] font-black uppercase tracking-widest text-slate-400">Créditos</p>
          <p className="mt-1 text-2xl font-black text-slate-900">{summary.credits}</p>
        </div>
        <div className="rounded-2xl border border-slate-200 bg-white p-4">
          <p className="text-[10px] font-black uppercase tracking-widest text-slate-400">Hitos</p>
          <p className="mt-1 text-2xl font-black text-slate-900">{summary.events}</p>
        </div>
        <div className="rounded-2xl border border-amber-200 bg-white p-4">
          <p className="flex items-center gap-1 text-[10px] font-black uppercase tracking-widest text-amber-600">
            <AlertTriangle className="h-3.5 w-3.5" />
            Alertas
          </p>
          <p className="mt-1 text-2xl font-black text-amber-700">{summary.riskEvents}</p>
        </div>
        <div className="rounded-2xl border border-indigo-200 bg-white p-4">
          <p className="text-[10px] font-black uppercase tracking-widest text-indigo-600">{selectedTransactionId === ALL_FACILITIES ? 'Saldo base' : 'Monto autorizado'}</p>
          <p className="mt-1 text-lg font-black text-indigo-800">{fmtCurrency(summary.balance, selectedRow.client.currency)}</p>
        </div>
      </div>

      <section className="mb-8 rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
        <div className="mb-5 flex flex-col gap-2 md:flex-row md:items-center md:justify-between">
          <div>
            <h2 className="text-sm font-black uppercase tracking-widest text-slate-900">Facilities</h2>
            <p className="mt-1 text-xs font-semibold text-slate-500">Fechas de inicio y fin por cada crédito/facility del cliente.</p>
          </div>
          <button
            onClick={() => setSelectedTransactionId(ALL_FACILITIES)}
            className={`inline-flex items-center justify-center rounded-xl px-3 py-2 text-xs font-black transition-all ${
              selectedTransactionId === ALL_FACILITIES
                ? 'bg-indigo-600 text-white shadow-md shadow-indigo-100'
                : 'border border-slate-200 bg-white text-slate-600 hover:bg-slate-50'
            }`}
          >
            Ver todas
          </button>
        </div>

        {facilities.length === 0 ? (
          <div className="rounded-xl border border-dashed border-slate-300 bg-slate-50 p-6 text-center">
            <p className="text-sm font-black text-slate-700">Sin facilities capturadas</p>
            <p className="mt-1 text-xs font-semibold text-slate-500">Agrega transacciones/créditos para ver fecha inicio y fecha fin.</p>
          </div>
        ) : (
          <div className="grid gap-3 xl:grid-cols-2">
            {facilities.map(facility => {
              const active = selectedTransactionId === facility.id;
              return (
                <button
                  key={facility.id}
                  onClick={() => setSelectedTransactionId(facility.id)}
                  className={`text-left rounded-2xl border p-4 transition-all ${
                    active
                      ? 'border-indigo-300 bg-indigo-50 shadow-md shadow-indigo-100'
                      : 'border-slate-200 bg-white hover:border-indigo-200 hover:bg-slate-50'
                  }`}
                >
                  <div className="flex flex-col gap-3 md:flex-row md:items-start md:justify-between">
                    <div className="min-w-0">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="truncate text-sm font-black text-slate-900">{facility.name}</span>
                        <span className={`rounded-full px-2 py-0.5 text-[10px] font-black uppercase ${
                          facility.status === 'vigente'
                            ? 'bg-emerald-100 text-emerald-700'
                            : facility.status === 'vencida' || facility.status === 'terminada'
                              ? 'bg-amber-100 text-amber-700'
                              : 'bg-slate-100 text-slate-600'
                        }`}>
                          {facility.status === 'pausado' ? 'Sin monitoreo' : facility.status === 'vigente' ? 'Vigente' : facility.status === 'vencida' ? 'Vencida' : facility.status === 'terminada' ? 'Terminada' : 'Sin fecha fin'}
                        </span>
                      </div>
                      <p className="mt-1 text-xs font-semibold text-slate-500">{facility.type}</p>
                    </div>
                    <p className="text-sm font-black text-slate-900">{fmtCurrency(facility.amount, facility.currency) || 'Sin monto'}</p>
                  </div>
                  <div className="mt-4 grid grid-cols-2 gap-3">
                    <div className="rounded-xl border border-slate-200 bg-white px-3 py-2">
                      <p className="text-[10px] font-black uppercase tracking-widest text-slate-400">Fecha inicio</p>
                      <p className="mt-1 text-sm font-black text-slate-900">{fmtFullDate(facility.startDate)}</p>
                    </div>
                    <div className="rounded-xl border border-slate-200 bg-white px-3 py-2">
                      <p className="text-[10px] font-black uppercase tracking-widest text-slate-400">Fecha fin</p>
                      <p className="mt-1 text-sm font-black text-slate-900">{fmtFullDate(facility.endDate)}</p>
                    </div>
                  </div>
                </button>
              );
            })}
          </div>
        )}
      </section>

      {selectedRow?.loanTapeError && <p role="alert" className="rounded-xl border border-amber-200 bg-amber-50 p-4 text-sm text-amber-900">No se cargaron los loan tapes de este cliente. Sus eventos de cartera están incompletos; puedes reintentar desde su pestaña Loan Tape. Los covenants y transacciones siguen disponibles.</p>}
      {selectedRow.annotationError && <p role="status" className="mb-4 rounded-lg bg-amber-50 p-3 text-sm text-amber-800">No se pudieron cargar los comentarios de covenants. Los demás eventos están disponibles.</p>}
      {selectedRow.complianceError && <p role="status" className="mb-4 rounded-lg bg-amber-50 p-3 text-sm text-amber-800">No se pudo cargar la bitácora de obligaciones. Los demás eventos están disponibles.</p>}
      {covenantMatrix && <CovenantLifeMatrix matrix={covenantMatrix} />}

      <div className="grid gap-8 xl:grid-cols-[minmax(0,1fr)_320px]">
        <section className="relative">
          <div className="absolute bottom-8 left-[27px] top-8 hidden w-1 rounded-full bg-slate-200 md:block" />
          {filteredEvents.length === 0 ? (
            <div className="rounded-2xl border border-dashed border-slate-300 bg-white p-12 text-center">
              <Filter className="mx-auto mb-3 h-10 w-10 text-slate-300" />
              <p className="font-black text-slate-700">No hay hitos para estos filtros</p>
              <p className="mt-1 text-sm font-semibold text-slate-500">Prueba con otro crédito o limpia la búsqueda.</p>
            </div>
          ) : (
            <div className="space-y-5">
              {filteredEvents.map(event => {
                const Icon = eventIcon[event.type];
                return (
                  <article key={event.id} className="relative md:pl-20">
                    <div className={`mb-3 flex h-14 w-14 items-center justify-center rounded-2xl border-4 border-white text-white shadow-sm md:absolute md:left-0 md:top-1 ${dotClass[event.severity]}`}>
                      <Icon className="h-6 w-6" />
                    </div>
                    <div className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
                      <div className="flex flex-col gap-3 md:flex-row md:items-start md:justify-between">
                        <div className="min-w-0">
                          <div className="mb-2 flex flex-wrap items-center gap-2">
                            <span className={`rounded-full border px-2.5 py-1 text-[10px] font-black uppercase tracking-widest ${severityClass[event.severity]}`}>
                              {{ contract: 'Contrato', disposition: 'Desembolso', payment: 'Pago o estado', aforo: 'Aforo', statement: 'Estado financiero', loantape: 'Loan tape', covenant: 'Covenant', maturity: 'Vencimiento', comment: 'Comentario', default: 'Default' }[event.type]}
                            </span>
                            <span className="text-[11px] font-black uppercase tracking-widest text-slate-400">{event.periodLabel}</span>
                            {event.meta && <span className="truncate text-[11px] font-bold text-slate-400">{event.meta}</span>}
                          </div>
                          <h3 className="text-base font-black text-slate-900">{event.title}</h3>
                          <p className="mt-1 text-sm font-semibold leading-6 text-slate-600">{event.detail}</p>
                        </div>
                        {event.amount !== undefined ? (
                          <div className="rounded-xl bg-slate-50 px-3 py-2 text-right">
                            <p className="text-[10px] font-black uppercase tracking-widest text-slate-400">Monto</p>
                            <p className="text-sm font-black text-slate-900">{fmtCurrency(event.amount, event.currency || selectedRow.client.currency)}</p>
                          </div>
                        ) : null}
                      </div>
                    </div>
                  </article>
                );
              })}
            </div>
          )}
        </section>

        <aside className="space-y-4">
          <div className="rounded-2xl border border-slate-200 bg-white p-5">
            <h2 className="text-sm font-black uppercase tracking-widest text-slate-900">Pulso del crédito</h2>
            <div className="mt-5 space-y-4">
              <div className="flex items-center justify-between">
                <span className="text-sm font-bold text-slate-500">Salud neta</span>
                <span className={`inline-flex items-center gap-1 rounded-full px-2.5 py-1 text-xs font-black ${summary.health >= 0 ? 'bg-emerald-50 text-emerald-700' : 'bg-rose-50 text-rose-700'}`}>
                  {summary.health >= 0 ? <TrendingUp className="h-3.5 w-3.5" /> : <TrendingDown className="h-3.5 w-3.5" />}
                  {summary.health}
                </span>
              </div>
              <div className="flex items-center justify-between">
                <span className="text-sm font-bold text-slate-500">Último hito</span>
                <span className="text-right text-sm font-black text-slate-900">{filteredEvents[0]?.periodLabel || 'N/D'}</span>
              </div>
              <div className="flex items-center justify-between">
                <span className="text-sm font-bold text-slate-500">Loan tapes</span>
                <span className="text-sm font-black text-slate-900">{selectedTransactionId !== ALL_FACILITIES ? 'Solo en vista general' : selectedRow.loanTapeError ? 'N/D' : selectedRow.loanTapes.length}</span>
              </div>
              <div className="flex items-center justify-between">
                <span className="text-sm font-bold text-slate-500">Estados financieros</span>
                <span className="text-sm font-black text-slate-900">{covenantMatrix?.statementCount ?? selectedRow.statements.length}</span>
              </div>
            </div>
          </div>

          <div className="rounded-2xl border border-slate-200 bg-white p-5">
            <h2 className="text-sm font-black uppercase tracking-widest text-slate-900">Leyenda</h2>
            <div className="mt-4 space-y-3">
              <div className="flex items-center gap-2 text-sm font-bold text-slate-600"><CheckCircle2 className="h-4 w-4 text-emerald-500" /> Cumplimiento o actualización sana</div>
              <div className="flex items-center gap-2 text-sm font-bold text-slate-600"><AlertTriangle className="h-4 w-4 text-amber-500" /> Alerta o deterioro moderado</div>
              <div className="flex items-center gap-2 text-sm font-bold text-slate-600"><AlertTriangle className="h-4 w-4 text-rose-500" /> Incumplimiento o mora severa</div>
            </div>
          </div>
        </aside>
      </div>
    </div>
  );
};

export default LifecyclePage;
