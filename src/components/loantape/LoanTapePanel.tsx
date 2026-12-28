import { decodeLoanTapeCsv } from '../../lib/loanTapeCsv';
import React, { Suspense, useState, useEffect, useRef } from 'react';
import { db, LoanTape_DB } from '../../db/index';
import { Session } from '../../services/auth';
import { AISettings, extractLoanTapeSheetsFromDocument, StructuredLoanTapeAnalysis } from '../../services/ai';
import {
  Upload, Trash2, TrendingUp, TrendingDown, Minus,
  BarChart3, FileSpreadsheet, ChevronDown, ChevronRight,
  ShieldCheck, ShieldAlert, ShieldX, AlertTriangle, CheckCircle, XCircle,
  FileText, Bot, Plus, LayoutDashboard,
} from 'lucide-react';
import { assessLoanTapeImport, formatDuration } from '../../lib/statementQuality';
import { activeRows, analyzeLoanTapesLocally, answerLoanTapeQuestion, buildLoanTapeDataProfile, loanTapePeriodDate, standardizeLoanTape, storedAnalysisFor, MAPPING_OVERRIDES_KEY, STANDARD_FIELD_LABELS, mappingHeaderKey, validateMappingOverrides, type MappingOverrides, type StandardLoanField } from '../../lib/loanTapeAnalytics';
import {
  createLoanTapeWorkspaceBlock,
  refreshLoanTapeWorkspaceBlock,
  LoanTapeAnalystState,
  LoanTapeBlockType,
  normalizeLoanTapeAnalystState,
} from '../../lib/loanTapeWorkspace';
import WorkingOverlay from '../common/WorkingOverlay';
import { lazyWithChunkRetry } from '../../lib/lazyWithChunkRetry';
import { loadExportModule } from '../../lib/exportLoader';
import LoanTapeCockpit from './LoanTapeCockpit';
import { importLoanTapeSheets, reimportFromSource, type ImportResult } from '../../lib/loanTapeImport';
import type { SourceTable } from '../../lib/sourceColumns';
import { tapeCuts, type TapeCut } from '../../lib/previousCut';
import { extractPdfText, isUsefulExtractedText } from '../../lib/documentParsing';
import { readTabularWorkbook, sheetToRows } from '../../lib/sheetRows';
import { syncTapePortfolio } from '../../lib/tapePortfolio';
import { readLoanTapeOriginal, withRecoveredLoanTape, restoreLoanTapeReading, canAssessLoanTapeRisk } from '../../lib/loanTapeRecovery';

const WorkspaceBlock = lazyWithChunkRetry(() => import('./LoanTapeWorkspaceBlock'), 'loan-tape-workspace-block');

interface Props {
  clientId: string;
  clientName?: string;
  session: Session;
  aiSettings: AISettings;
  onTapesChange: (tapes: LoanTape_DB[]) => void;
}

const TABULAR_LOAN_TAPE_EXTENSIONS = ['.xlsx', '.xls', '.csv'];
const VISUAL_LOAN_TAPE_EXTENSIONS = ['.pdf', '.png', '.jpg', '.jpeg', '.webp'];

function isTabularLoanTapeFile(file: File): boolean {
  const name = file.name.toLowerCase();
  return TABULAR_LOAN_TAPE_EXTENSIONS.some(ext => name.endsWith(ext));
}

function isVisualLoanTapeFile(file: File): boolean {
  const name = file.name.toLowerCase();
  return file.type === 'application/pdf'
    || file.type.startsWith('image/')
    || VISUAL_LOAN_TAPE_EXTENSIONS.some(ext => name.endsWith(ext));
}

function toBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve((reader.result as string).split(',')[1] || '');
    reader.onerror = reject;
    reader.readAsDataURL(file);
  });
}

function StatusBadge({ status }: { status?: string }) {
  if (status === 'good') return (
    <span className="flex items-center gap-1 text-xs font-black text-emerald-700 bg-emerald-50 border border-emerald-200 px-2.5 py-1 rounded-full">
      <ShieldCheck className="w-3 h-3" /> BUENO
    </span>
  );
  if (status === 'warning') return (
    <span className="flex items-center gap-1 text-xs font-black text-amber-700 bg-amber-50 border border-amber-200 px-2.5 py-1 rounded-full">
      <ShieldAlert className="w-3 h-3" /> ALERTA
    </span>
  );
  return (
    <span className="flex items-center gap-1 text-xs font-black text-rose-700 bg-rose-50 border border-rose-200 px-2.5 py-1 rounded-full">
      <ShieldX className="w-3 h-3" /> CRÍTICO
    </span>
  );
}

function RiskGauge({ score }: { score: number }) {
  const clamped = Math.max(0, Math.min(100, score));
  const color = clamped < 35 ? '#10b981' : clamped < 65 ? '#f59e0b' : '#f43f5e';
  const rotation = -135 + (clamped / 100) * 270;
  return (
    <div className="relative w-28 h-16 mx-auto">
      <svg viewBox="0 0 120 70" className="w-full h-full">
        <path d="M 10 65 A 50 50 0 0 1 110 65" fill="none" stroke="#F1F5F9" strokeWidth="10" strokeLinecap="round" />
        <g transform={`translate(60 65) rotate(${rotation})`}>
          <line x1="0" y1="0" x2="0" y2="-38" stroke={color} strokeWidth="2.5" strokeLinecap="round" />
          <circle cx="0" cy="0" r="4" fill={color} />
        </g>
        <text x="60" y="58" textAnchor="middle" fontSize="13" fontWeight="900" fill="#1E293B">{clamped}</text>
      </svg>
    </div>
  );
}

// Flecha = hacia dónde se movió el número (según el signo del cambio); color = si eso es bueno (verde) o malo (rojo).
// `trend` viene como mejora ('up') / deterioro ('down'): una vencida que BAJA es 'up' pero la flecha debe ir abajo.
function TrendIcon({ trend, change }: { trend?: string; change?: string }) {
  const dir = change?.trim().startsWith('-') ? 'down' : change?.trim().startsWith('+') ? 'up' : null;
  if (!dir || trend === 'stable' || !trend) return <Minus className="w-3.5 h-3.5 text-slate-400" />;
  const color = trend === 'up' ? 'text-emerald-500' : 'text-rose-500';
  const label = `${dir === 'up' ? 'Subió' : 'Bajó'} · ${trend === 'up' ? 'mejora' : 'empeora'}`;
  return dir === 'up' ? <span title={label}><TrendingUp className={`w-3.5 h-3.5 ${color}`} /></span> : <span title={label}><TrendingDown className={`w-3.5 h-3.5 ${color}`} /></span>;
}

// Retroalimentación al mapeo: el analista corrige a qué campo va cada columna; se guarda por cliente y el tape se
// re-procesa desde sus columnas originales (mismas validaciones que una carga nueva).
function MappingEditor({ tape, mappingRows, clientId, onSaved }: { tape: LoanTape_DB; mappingRows: any[]; clientId: string; onSaved: () => Promise<void> | void }) {
  const sources: SourceTable[] = Array.isArray(tape.extractedData?._source) ? tape.extractedData._source : [];
  const headers = Array.from(new Set(sources.flatMap(t => t.headers)));
  const auto = (h: string) => mappingRows.find((m: any) => String(m.source_header).split(' + ').map((x: string) => x.trim()).includes(h));
  const [draft, setDraft] = useState<Record<string, string>>({});
  const [saving, setSaving] = useState(false);
  const fields = Object.keys(STANDARD_FIELD_LABELS) as StandardLoanField[];
  const pending = Object.keys(draft).length;
  const [preview, setPreview] = useState<{ result: ImportResult; overrides: MappingOverrides } | null>(null);
  const [mappingError, setMappingError] = useState('');

  const apply = async () => {
    setSaving(true);
    setMappingError('');
    try {
      const saved = await db.getClientSetting<MappingOverrides>(clientId, MAPPING_OVERRIDES_KEY, {});
      const next: MappingOverrides = { ...saved };
      Object.entries(draft).forEach(([h, v]) => {
        const key = mappingHeaderKey(h);
        if (!v || v === 'auto') delete next[key];
        else next[key] = v as StandardLoanField | 'ignore';
      });
      const conflicts = sources.flatMap(t => validateMappingOverrides(t.headers, next, true));
      if (conflicts.length) throw new Error(conflicts.join('\n'));
      const res = reimportFromSource({ fileName: tape.fileName, extractedData: tape.extractedData }, next);
      if (!res) throw new Error('Este tape no tiene las columnas originales guardadas: vuelve a subir el archivo.');
      if (!res.standardized.length || !res.standardized.some(r => r.outstanding_balance !== null)) throw new Error('El mapeo no produce créditos con saldo. Corrige las columnas antes de guardar.');
      setPreview({ result: res, overrides: next });
    } catch (e: any) {
      setMappingError(e?.message || String(e));
    } finally { setSaving(false); }
  };

  const saveMapping = async () => {
    if (!preview || preview.result.reconciliation.severity === 'blocker') return;
    setSaving(true);
    setMappingError('');
    try {
      const res = preview.result;
      const profile = buildLoanTapeDataProfile(res.standardized, res.mappingReport);
      await db.updateLoanTape(tape.id, {
        extractedData: {
          ...tape.extractedData,
          _standardized: res.standardized, _mappingReport: res.mappingReport, _import: res.reconciliation, _summary: res.summary,
          _source: res.sourceTables?.length ? res.sourceTables : tape.extractedData?._source,
          _quality: assessLoanTapeImport({ mappingReport: res.mappingReport, readinessScore: profile.readinessScore, rows: res.standardized.length, missingCritical: (res.reconciliation.unmappedCriticalFields || []) as string[], blocker: res.reconciliation.severity === 'blocker' }),
        },
      });
      await db.setClientSetting(clientId, MAPPING_OVERRIDES_KEY, preview.overrides);
      setDraft({});
      setPreview(null);
      await onSaved();
      const warn = res.reconciliation.messages.filter(m => /^(⛔|⚠)/.test(m));
      alert(warn.length ? `Re-procesado con tu mapeo. Revisa:\n\n${warn.join('\n')}` : 'Re-procesado con tu mapeo. El cambio queda guardado para los siguientes archivos de este cliente.');
    } catch (e: any) {
      setMappingError(`No se pudo completar el guardado del mapeo: ${e?.message || e}`);
    } finally {
      setSaving(false);
    }
  };

  if (!headers.length) {
    return (
      <div className="bg-white rounded-xl border border-slate-200 p-4">
        <p className="text-xs font-black text-slate-700 uppercase tracking-widest mb-2">Mapeo de columnas</p>
        <div className="max-h-72 overflow-auto">
          {mappingRows.map((m: any, i: number) => (
            <p key={i} className="text-xs text-slate-600 py-0.5"><span className="font-bold">{m.source_header}</span> → {STANDARD_FIELD_LABELS[m.target_term as StandardLoanField] || m.target_term}</p>
          ))}
        </div>
        <p className="text-[11px] text-amber-700 font-semibold mt-2">Para corregir el mapeo, vuelve a subir este archivo: se cargó antes de que la app guardara las columnas originales.</p>
      </div>
    );
  }

  return (
    <div className="bg-white rounded-xl border border-slate-200 p-4">
      <div className="flex items-start justify-between gap-3 mb-2">
        <div>
          <p className="text-xs font-black text-slate-700 uppercase tracking-widest">Mapeo de columnas</p>
          <p className="text-[11px] text-slate-500 mt-0.5">Corrige a qué campo va cada columna. Revisa ejemplos y confianza; compara el resultado antes de guardar en este archivo y en futuras cargas del cliente.</p>
        </div>
        <button onClick={apply} disabled={saving || !pending} className="flex-shrink-0 text-xs font-black text-white bg-indigo-600 hover:bg-indigo-700 disabled:opacity-40 px-3 py-1.5 rounded-lg">
          {saving ? 'Procesando…' : `Vista previa${pending ? ` (${pending})` : ''}`}
        </button>
      </div>
      {mappingError && <p role="alert" className="my-3 text-xs text-rose-700 whitespace-pre-line">{mappingError}</p>}
      {preview && <div className="my-3 rounded-xl border border-indigo-200 bg-indigo-50 p-3 space-y-2">
        <p className="text-xs font-black text-indigo-900">Resultado de la corrección · todavía sin guardar</p>
        <div className="grid grid-cols-2 gap-3 text-xs">
          <p>Créditos: <b>{tape.extractedData?._standardized?.length ?? 0} → {preview.result.standardized.length}</b></p>
          <p>Saldo: <b>{(tape.extractedData?._standardized || []).reduce((n: number, r: any) => n + (r.outstanding_balance || 0), 0).toLocaleString('es-MX')} → {preview.result.reconciliation.totalBalance.toLocaleString('es-MX')}</b></p>
        </div>
        {preview.result.reconciliation.messages.map((message, i) => <p key={i} className="text-xs text-slate-600">{message}</p>)}
        {preview.result.reconciliation.severity === 'blocker' && <p className="text-xs font-bold text-rose-700">Resuelve las alertas bloqueantes antes de guardar.</p>}
        <button onClick={saveMapping} disabled={saving || preview.result.reconciliation.severity === 'blocker'} className="rounded-lg bg-indigo-600 px-3 py-2 text-xs font-bold text-white disabled:opacity-40">Guardar mapeo y reprocesar</button>
        <button onClick={() => setPreview(null)} disabled={saving} className="ml-3 text-xs font-bold text-slate-600">Seguir corrigiendo</button>
      </div>}
      <div className="max-h-80 overflow-auto">
        <table className="w-full text-xs">
          <thead className="sticky top-0 bg-white">
            <tr className="text-left text-slate-500"><th className="py-1 pr-2 font-black">Columna del archivo</th><th className="py-1 pr-2 font-black">Ejemplos / confianza</th><th className="py-1 font-black">Se usa como</th></tr>
          </thead>
          <tbody>
            {headers.map(h => {
              const m = auto(h);
              const manual = m?.reasoning === 'Mapeo corregido por el analista';
              const examples = sources.flatMap(t => { const i = t.headers.indexOf(h); return i < 0 ? [] : t.rows.slice(0, 5).map(r => r[i]); }).filter(v => v !== null && v !== '').slice(0, 3).map(String);
              return (
                <tr key={h} className="border-t border-slate-100">
                  <td className="py-1 pr-2 font-semibold text-slate-700">{h}{manual && <span className="ml-1 text-[9px] font-black text-indigo-600 uppercase">corregido</span>}</td>
                  <td className="py-1 pr-3 text-slate-500 max-w-52"><p className="truncate" title={examples.join(' · ')}>{examples.join(' · ') || 'Sin datos de muestra'}</p><p title={m?.reasoning} className={m?.confidence === 'high' ? 'text-emerald-700' : 'text-amber-700'}>{m ? `Confianza ${m.confidence === 'high' ? 'alta' : m.confidence === 'medium' ? 'media' : 'baja'}` : 'Sin asignar'}</p></td>
                  <td className="py-1">
                    <select disabled={saving} aria-label={`Campo para ${h}`} value={draft[h] ?? ''} onChange={e => { const value = e.target.value; setDraft(d => { const next = { ...d }; if (value) next[h] = value; else delete next[h]; return next; }); setPreview(null); }} className={`w-full border rounded-md px-1.5 py-1 ${draft[h] !== undefined ? 'border-indigo-400 bg-indigo-50' : 'border-slate-200'}`}>
                      <option value="">{m ? `${STANDARD_FIELD_LABELS[m.target_term as StandardLoanField] || m.target_term} (actual)` : 'No se usa (actual)'}</option>
                      <option value="auto">Volver a detección automática</option>
                      {fields.map(f => <option key={f} value={f}>{STANDARD_FIELD_LABELS[f]}</option>)}
                      <option value="ignore">— No usar esta columna —</option>
                    </select>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </div>
  );
}

function MetricStatus({ status }: { status?: string }) {
  if (status === 'neutral') return <Minus className="w-3.5 h-3.5 text-slate-300" />;
  if (status === 'good') return <CheckCircle className="w-3.5 h-3.5 text-emerald-500" />;
  if (status === 'warning') return <AlertTriangle className="w-3.5 h-3.5 text-amber-500" />;
  return <XCircle className="w-3.5 h-3.5 text-rose-500" />;
}

const SEVERITY_COLORS: Record<string, string> = {
  high: 'bg-rose-50 border-rose-200 text-rose-800',
  medium: 'bg-amber-50 border-amber-200 text-amber-800',
  low: 'bg-slate-50 border-slate-200 text-slate-700',
};

const fmtMoney = (value: number) => new Intl.NumberFormat('es-MX', { style: 'currency', currency: 'MXN', maximumFractionDigits: 0 }).format(value || 0);
const fmtPct = (value: number) => `${((value || 0) * 100).toFixed(2)}%`;
const fmtNum = (value: number) => Number.isFinite(Number(value)) ? Number(value).toFixed(2) : '—';
const fmtSignal = (value: string) => value === 'high' ? 'Alta' : value === 'medium' ? 'Media' : value === 'low' ? 'Baja' : '—';
const fmtDate = (value?: string) => {
  if (!value) return 'sin fecha';
  const date = new Date(value.length === 10 ? `${value}T00:00:00` : value);
  return Number.isNaN(date.getTime())
    ? value
    : new Intl.DateTimeFormat('es-MX', { day: '2-digit', month: 'short', year: 'numeric' }).format(date).replace('.', '');
};
const QUICK_QUESTIONS = ['qué falta', 'mora', 'top concentración', 'por producto', 'cambios vs mes anterior'];
const BLOCK_PROMPTS = ['Resumen ejecutivo', 'Gráfica de mora por DPD', 'Top clientes por saldo', 'Cartera por producto', 'Evolución vs mes anterior'];
function SmallDataTable({ title, rows, columns }: { title: string; rows?: any[]; columns: Array<{ key: string; label: string; format?: (value: any) => string }> }) {
  if (!rows?.length) return null;
  return (
    <div className="bg-white rounded-xl border border-slate-300 overflow-hidden shadow-sm">
      <div className="px-5 py-3 border-b border-slate-200 bg-slate-50">
        <p className="text-xs font-black text-slate-900 uppercase tracking-widest">{title}</p>
      </div>
      <div className="overflow-x-auto">
        <table className="w-full text-xs">
          <thead>
            <tr className="bg-slate-100">
              {columns.map(c => <th key={c.key} className="text-left px-4 py-2 font-black text-slate-800 uppercase tracking-wider">{c.label}</th>)}
            </tr>
          </thead>
          <tbody>
            {rows.slice(0, 20).map((row, i) => (
              <tr key={i} className={i % 2 === 0 ? 'bg-white' : 'bg-slate-50'}>
                {columns.map(c => (
                  <td key={c.key} className="border-t border-slate-100 px-4 py-2.5 font-semibold text-slate-900">
                    {c.format ? c.format(row[c.key]) : String(row[c.key] ?? '—')}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}

function ConcentrationStrip({ rows }: { rows?: any[] }) {
  if (!rows?.length) return null;
  const top = rows[0];
  const top3 = rows.slice(0, 3).reduce((acc, row) => acc + (Number(row.pct) || 0), 0);
  const top10 = rows.slice(0, 10).reduce((acc, row) => acc + (Number(row.pct) || 0), 0);
  const metrics = [
    { label: 'Top cliente', value: top.name || '—', sub: `${fmtPct(top.pct)} del saldo`, tone: top.pct > 0.2 ? 'text-rose-700 bg-rose-50 border-rose-200' : top.pct > 0.1 ? 'text-amber-700 bg-amber-50 border-amber-200' : 'text-slate-800 bg-white border-slate-300' },
    { label: 'Top 3', value: fmtPct(top3), sub: 'concentración acumulada', tone: top3 > 0.5 ? 'text-rose-700 bg-rose-50 border-rose-200' : 'text-slate-800 bg-white border-slate-300' },
    { label: 'Top 10', value: fmtPct(top10), sub: `${Math.min(rows.length, 10)} clientes medidos`, tone: 'text-slate-800 bg-white border-slate-300' },
  ];
  return (
    <div className="grid grid-cols-1 gap-3 md:grid-cols-3">
      {metrics.map(item => (
        <div key={item.label} className={`rounded-xl border p-4 ${item.tone}`}>
          <p className="text-[10px] font-black uppercase tracking-widest opacity-80">{item.label}</p>
          <p className="mt-1 truncate text-lg font-black">{item.value}</p>
          <p className="mt-0.5 text-xs font-bold opacity-80">{item.sub}</p>
        </div>
      ))}
    </div>
  );
}

const LoanTapePanel: React.FC<Props> = ({ clientId, clientName = '', session, aiSettings, onTapesChange }) => {
  const [tapes, setTapes] = useState<LoanTape_DB[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState('');
  const [loadProgress, setLoadProgress] = useState({ completed: 0, total: 0 });
  const loadController = useRef<AbortController | null>(null);
  const [uploading, setUploading] = useState(false);
  const [analyzing, setAnalyzing] = useState<string | null>(null);
  const [downloadingOriginal, setDownloadingOriginal] = useState<string | null>(null);
  const [recoveringOriginal, setRecoveringOriginal] = useState<string | null>(null);
  const [originalPreview, setOriginalPreview] = useState<{ tapeId: string; result: ImportResult } | null>(null);
  const [recoveryError, setRecoveryError] = useState('');
  const [expanded, setExpanded] = useState<string | null>(null);
  const [mappingOpen, setMappingOpen] = useState<string | null>(null);
  const [exporting, setExporting] = useState<'excel' | 'pdf' | null>(null);
  const [view, setView] = useState<'archivos' | 'dashboard'>('archivos');
  const [analystStates, setAnalystStates] = useState<Record<string, LoanTapeAnalystState>>({});
  const analystStatesRef = useRef<Record<string, LoanTapeAnalystState>>({});
  const analystSaveTimers = useRef<Record<string, ReturnType<typeof setTimeout>>>({});
  const fileInputRef = useRef<HTMLInputElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    return () => {
      Object.keys(analystSaveTimers.current).forEach(tapeId => {
        clearTimeout(analystSaveTimers.current[tapeId]);
        void db.updateLoanTape(tapeId, { analystState: analystStatesRef.current[tapeId] });
      });
    };
  }, []);

  const saveAnalystState = (tapeId: string, next: LoanTapeAnalystState, debounce = false) => {
    const normalized = { ...next, updatedAt: new Date().toISOString() };
    analystStatesRef.current = { ...analystStatesRef.current, [tapeId]: normalized };
    setAnalystStates(analystStatesRef.current);
    setTapes(current => current.map(tape => tape.id === tapeId ? { ...tape, analystState: normalized } : tape));

    if (analystSaveTimers.current[tapeId]) clearTimeout(analystSaveTimers.current[tapeId]);
    const persist = () => {
      delete analystSaveTimers.current[tapeId];
      db.updateLoanTape(tapeId, { analystState: analystStatesRef.current[tapeId] })
        .catch(error => console.error('Unable to persist loan tape analyst state.', error));
    };
    if (debounce) analystSaveTimers.current[tapeId] = setTimeout(persist, 500);
    else persist();
  };

  const updateAnalystState = (
    tapeId: string,
    updater: (current: LoanTapeAnalystState) => LoanTapeAnalystState,
    debounce = false,
  ) => {
    const current = analystStatesRef.current[tapeId] || normalizeLoanTapeAnalystState(undefined);
    saveAnalystState(tapeId, updater(current), debounce);
  };

  const handleExport = async (format: 'excel' | 'pdf') => {
    setExporting(format);
    try {
      const { exportLoanTape } = await loadExportModule();
      await exportLoanTape(tapes, clientName, format, format === 'pdf' ? panelRef.current ?? undefined : undefined);
    } finally {
      setExporting(null);
    }
  };

  const loadTapes = async () => {
    loadController.current?.abort();
    const controller = new AbortController();
    loadController.current = controller;
    setLoading(true); setLoadError('');
    setLoadProgress({ completed: 0, total: 0 });
    try {
    const list = await db.getLoanTapes(clientId, {
      signal: controller.signal,
      onProgress: (completed, total) => {
        if (!controller.signal.aborted) setLoadProgress({ completed, total });
      },
    });
    if (controller.signal.aborted) return;
    let legacyBlocks: Record<string, any[]> = {};
    try {
      legacyBlocks = JSON.parse(localStorage.getItem('finmonitor_loan_tape_workspace') || '{}');
    } catch {}
    const migrations: Promise<void>[] = [];
    const hydratedList = list.map(tape => {
      const persisted = normalizeLoanTapeAnalystState(tape.analystState);
      if (persisted.workspaceBlocks.length || !Array.isArray(legacyBlocks[tape.id]) || !legacyBlocks[tape.id].length) return tape;
      const analystState = {
        ...persisted,
        workspaceBlocks: legacyBlocks[tape.id],
        updatedAt: new Date().toISOString(),
      };
      migrations.push(db.updateLoanTape(tape.id, { analystState }));
      return { ...tape, analystState };
    });
    if (migrations.length) {
      const results = await Promise.allSettled(migrations);
      if (results.every(result => result.status === 'fulfilled')) {
        localStorage.removeItem('finmonitor_loan_tape_workspace');
      }
    }
    if (controller.signal.aborted) return;
    const loadedStates = Object.fromEntries(hydratedList.map(tape => {
      const state = normalizeLoanTapeAnalystState(tape.analystState);
      const data = tape.extractedData;
      const rows = Array.isArray(data?._standardized) ? data._standardized : [];
      return [tape.id, { ...state, workspaceBlocks: state.workspaceBlocks.map(item => refreshLoanTapeWorkspaceBlock(item, rows, storedAnalysisFor(tape), data?._mappingReport || [])) }];
    }));
    analystStatesRef.current = loadedStates;
    setAnalystStates(loadedStates);
    setTapes(hydratedList);
    onTapesChange(hydratedList);
    setLoading(false);
    // Resumen de cartera por corte para los indicadores financieros (cartera vencida directo del loan tape).
    void syncTapePortfolio(clientId, hydratedList);
    } catch {
      if (!controller.signal.aborted) setLoadError('No se pudieron cargar los archivos de cartera. Tus archivos no se borraron; vuelve a intentar la carga.');
    } finally {
      if (!controller.signal.aborted) setLoading(false);
    }
  };

  useEffect(() => { void loadTapes(); return () => loadController.current?.abort(); }, [clientId]);

  // `batch`: cortes ya leídos en esta misma carga; todavía no están en `tapes`.
  const saveLoanTapeFile = async (file: File, batch: TapeCut[]) => {
    const startedAt = performance.now();
    const isTabular = isTabularLoanTapeFile(file);
    const isVisual = isVisualLoanTapeFile(file);
    const previousCuts = [...batch, ...tapes.flatMap(t => tapeCuts(t.fileName || t.name, Array.isArray(t.extractedData?._standardized) ? t.extractedData._standardized : []))];

    if (!isTabular && !isVisual) {
      const sourceDocument = await db.uploadClientDocument(clientId, file, 'loan_tape', {
        clientName,
        uploadSurface: 'loan_tape_panel',
        originalMimeType: file.type || 'application/octet-stream',
        parseMode: 'raw_file',
      });

      return db.createLoanTape({
        clientId,
        sourceDocumentId: sourceDocument.id,
        name: file.name.replace(/\.[^.]+$/, ''),
        fileName: file.name,
        tapeType: 'otro',
        extractedData: {
          rows: [],
          _standardized: [],
          _mappingReport: [],
          _unsupportedImport: true,
          _import: {
            severity: 'warning',
            messages: [`${file.name}: archivo guardado, sin filas analíticas automáticas. Sube Excel/CSV o imagen/PDF legible para estandarizar cartera.`],
            sheets: [],
            totalBalance: 0,
            unmappedSheetsWithData: [],
            validationCount: 0,
          },
          _sourceFile: {
            name: file.name,
            mimeType: file.type || 'application/octet-stream',
            sizeBytes: file.size,
          },
        },
      });
    }

    if (!isTabular && isVisual) {
      try {
        const mimeType = file.type || (file.name.toLowerCase().endsWith('.pdf') ? 'application/pdf' : 'application/octet-stream');
        const text = mimeType === 'application/pdf' ? await extractPdfText(file) : '';
        const base64 = await toBase64(file);
        const sheets = await extractLoanTapeSheetsFromDocument(aiSettings, {
          text: isUsefulExtractedText(text) ? text : '',
          media: { base64, mimeType, fileName: file.name },
        }, clientName || clientId, file.name);
        // Correcciones de mapeo que el analista ya hizo para este cliente: se aplican solas a cada archivo nuevo.
    const mappingOverrides = await db.getClientSetting<MappingOverrides>(clientId, MAPPING_OVERRIDES_KEY, {}).catch(() => ({} as MappingOverrides));
    const result = importLoanTapeSheets(sheets, file.name, { previousCuts, mappingOverrides });
    batch.push(...tapeCuts(file.name, result.standardized));
        const rec = {
          ...result.reconciliation,
          messages: [`${file.name}: imagen/PDF leído con IA visual y estandarizado.`, ...result.reconciliation.messages],
        };

        if (rec.severity === 'blocker') {
          const proceed = window.confirm(`${rec.messages.join('\n')}\n\n¿Cargar de todos modos?`);
          if (!proceed) return null;
        }

        const lt0 = (result.standardized.find(s => s.loan_type)?.loan_type || '').toLowerCase();
        const tapeType: 'credito' | 'factoraje' | 'otro' = /factoraje|factor|cedente/.test(lt0) ? 'factoraje' : (result.standardized.length ? 'credito' : 'otro');
        const sourceDocument = await db.uploadClientDocument(clientId, file, 'loan_tape', {
          clientName,
          uploadSurface: 'loan_tape_panel',
          rows: result.standardized.length,
          tapeType,
          originalMimeType: mimeType,
          parseMode: 'visual_ai',
        });

        return db.createLoanTape({
          clientId,
          sourceDocumentId: sourceDocument.id,
          name: file.name.replace(/\.[^.]+$/, ''),
          fileName: file.name,
          tapeType,
          extractedData: {
            _standardized: result.standardized,
            _mappingReport: result.mappingReport,
            _import: rec,
            _summary: result.summary,
            _sourceFile: { name: file.name, mimeType, sizeBytes: file.size, parseMode: 'visual_ai' },
          },
        });
      } catch (error: any) {
        const sourceDocument = await db.uploadClientDocument(clientId, file, 'loan_tape', {
          clientName,
          uploadSurface: 'loan_tape_panel',
          originalMimeType: file.type || 'application/octet-stream',
          parseMode: 'raw_file',
          visualExtractionError: error?.message || String(error),
        });

        return db.createLoanTape({
          clientId,
          sourceDocumentId: sourceDocument.id,
          name: file.name.replace(/\.[^.]+$/, ''),
          fileName: file.name,
          tapeType: 'otro',
          extractedData: {
            rows: [],
            _standardized: [],
            _mappingReport: [],
            _unsupportedImport: true,
            _import: {
              severity: 'warning',
              messages: [`${file.name}: no pude extraer tabla desde imagen/PDF. ${error?.message || String(error)}`],
              sheets: [],
              totalBalance: 0,
              unmappedSheetsWithData: [],
              validationCount: 0,
            },
            _sourceFile: {
              name: file.name,
              mimeType: file.type || 'application/octet-stream',
              sizeBytes: file.size,
              parseMode: 'raw_file',
            },
          },
        });
      }
    }

    const buffer = await file.arrayBuffer();
    const XLSX = await import('xlsx');
    const bytes = new Uint8Array(buffer);
    const isCsv = /\.csv$/i.test(file.name);
    const workbook = readTabularWorkbook(XLSX, isCsv ? decodeLoanTapeCsv(bytes) : bytes, isCsv);
    // Read EVERY sheet as array-of-arrays so the importer can detect the header row and
    // map each sheet by format profile (SIAC/CAUDEX/generic).
    const sheets = workbook.SheetNames.map((name, i) => ({
      name,
      rows: sheetToRows<any[]>(XLSX, workbook.Sheets[name], { header: 1, blankrows: false, defval: null }),
      hidden: Boolean(workbook.Workbook?.Sheets?.[i]?.Hidden),
    }));

    // Correcciones de mapeo que el analista ya hizo para este cliente: se aplican solas a cada archivo nuevo.
    const mappingOverrides = await db.getClientSetting<MappingOverrides>(clientId, MAPPING_OVERRIDES_KEY, {}).catch(() => ({} as MappingOverrides));
    const result = importLoanTapeSheets(sheets, file.name, { previousCuts, mappingOverrides });
    batch.push(...tapeCuts(file.name, result.standardized));
    const rec = result.reconciliation;

    if (rec.severity === 'blocker') {
      const proceed = window.confirm(`${rec.messages.join('\n')}\n\n¿Cargar de todos modos?`);
      if (!proceed) return null;
    }

    const lt0 = (result.standardized.find(s => s.loan_type)?.loan_type || '').toLowerCase();
    const tapeType: 'credito' | 'factoraje' | 'otro' = /factoraje|factor|cedente/.test(lt0) ? 'factoraje' : (result.standardized.length ? 'credito' : 'otro');

    const sourceDocument = await db.uploadClientDocument(clientId, file, 'loan_tape', {
      clientName,
      uploadSurface: 'loan_tape_panel',
      rows: result.standardized.length,
      tapeType,
      originalMimeType: file.type || 'application/octet-stream',
      parseMode: 'tabular',
    });

    return db.createLoanTape({
      clientId,
      sourceDocumentId: sourceDocument.id,
      name: file.name.replace(/\.[^.]+$/, ''),
      fileName: file.name,
      tapeType,
      // Store _standardized as the single source of truth; `rows` (raw preview) falls
      // back to it at read time — no duplicated payload.
      extractedData: {
        _standardized: result.standardized, _mappingReport: result.mappingReport, _import: rec, _summary: result.summary,
        // Columnas tal como las reporta el cliente (incluidas las que vienen en 0): se exportan y se marcan, no se pierden.
        _source: result.sourceTables?.length ? result.sourceTables : undefined,
        _quality: (() => {
          const profile = buildLoanTapeDataProfile(result.standardized, result.mappingReport);
          return assessLoanTapeImport({
            mappingReport: result.mappingReport, readinessScore: profile.readinessScore, rows: result.standardized.length,
            missingCritical: (rec.unmappedCriticalFields || []) as string[], blocker: rec.severity === 'blocker', extractionMs: performance.now() - startedAt,
          });
        })(),
      },
    });
  };

  const handleFilesSelect = async (files: FileList | File[]) => {
    const selected = Array.from(files);
    if (selected.length === 0) return;
    setUploading(true);
    try {
      let lastId: string | null = null;
      const batch: TapeCut[] = [];
      for (const file of selected) {
        const tape = await saveLoanTapeFile(file, batch);
        if (tape) lastId = tape.id;
      }
      if (lastId) setExpanded(lastId);
      await loadTapes();
    } catch (err: any) {
      alert(`Error al procesar archivo: ${err.message}`);
    } finally {
      setUploading(false);
    }
  };

  const downloadOriginal = async (tape: LoanTape_DB) => {
    if (!tape.sourceDocumentId) return;
    setDownloadingOriginal(tape.id);
    try {
      const blob = await db.downloadSourceDocument(tape.sourceDocumentId);
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;
      link.download = tape.fileName;
      link.click();
      window.setTimeout(() => URL.revokeObjectURL(url), 60_000);
    } catch (error: any) {
      alert(error?.message || 'No se pudo descargar el archivo original.');
    } finally { setDownloadingOriginal(null); }
  };

  const previewOriginal = async (tape: LoanTape_DB) => {
    if (!tape.sourceDocumentId) return;
    setRecoveringOriginal(tape.id);
    setRecoveryError('');
    setOriginalPreview(null);
    try {
      const [blob, overrides] = await Promise.all([
        db.downloadSourceDocument(tape.sourceDocumentId),
        db.getClientSetting<MappingOverrides>(clientId, MAPPING_OVERRIDES_KEY, {}),
      ]);
      const result = await readLoanTapeOriginal(await blob.arrayBuffer(), tape.fileName, overrides);
      setOriginalPreview({ tapeId: tape.id, result });
    } catch (error: any) { setRecoveryError(error?.message || 'No se pudo releer el archivo original.'); }
    finally { setRecoveringOriginal(null); }
  };

  const saveRecoveredReading = async (tape: LoanTape_DB, restore = false) => {
    if (!restore && (!originalPreview || originalPreview.tapeId !== tape.id || originalPreview.result.reconciliation.severity === 'blocker')) return;
    if (restore && !window.confirm('¿Restaurar la lectura anterior? La lectura actual también se conservará como antecedente.')) return;
    setRecoveringOriginal(tape.id);
    setRecoveryError('');
    try {
      const data = restore ? restoreLoanTapeReading(tape.extractedData, new Date().toISOString())
        : withRecoveredLoanTape(tape.extractedData, originalPreview!.result, new Date().toISOString());
      const rows = data._standardized || [];
      const profile = buildLoanTapeDataProfile(rows, data._mappingReport || []);
      data._quality = assessLoanTapeImport({ mappingReport: data._mappingReport || [], readinessScore: profile.readinessScore,
        rows: rows.length, missingCritical: profile.unmappedCriticalFields, blocker: data._import?.severity === 'blocker' });
      data._analysis = analyzeLoanTapesLocally(tapes.map(item => item.id === tape.id ? { ...item, extractedData: data } : item), tape.id);
      await db.updateLoanTape(tape.id, { extractedData: data });
      setOriginalPreview(null);
      await loadTapes();
      setExpanded(tape.id);
    } catch (error: any) { setRecoveryError(error?.message || 'No se pudo guardar la lectura corregida.'); }
    finally { setRecoveringOriginal(null); }
  };

  const handleAnalyze = async (tape: LoanTape_DB) => {
    setAnalyzing(tape.id);
    try {
      const rows: any[] = Array.isArray(tape.extractedData) ? tape.extractedData : (tape.extractedData?.rows || tape.extractedData?._standardized || []);
      const standardized = tape.extractedData?._standardized || standardizeLoanTape(rows, tape.fileName).standardized;
      const baseData = Array.isArray(tape.extractedData)
        ? { rows: tape.extractedData, _standardized: standardized }
        : { ...tape.extractedData, rows, _standardized: standardized };
      const localTapes = tapes.map(t => t.id === tape.id ? { ...t, extractedData: baseData } : t);
      const localAnalysis = analyzeLoanTapesLocally(localTapes, tape.id);
      // Análisis 100% local/determinístico (sin narrativa de IA).
      const analysis = localAnalysis;
      const updatedData = Array.isArray(tape.extractedData)
        ? { rows: tape.extractedData, _standardized: standardized, _analysis: analysis }
        : { ...baseData, _analysis: analysis };
      await db.updateLoanTape(tape.id, { extractedData: updatedData });
      await loadTapes();
    } catch (err: any) {
      alert(`Error al analizar: ${err.message}`);
    } finally {
      setAnalyzing(null);
    }
  };

  const handleDelete = async (id: string) => {
    if (!confirm('¿Eliminar este loan tape?')) return;
    await db.deleteLoanTape(id);
    await loadTapes();
  };

  const askQuickQuestion = (tapeId: string, question: string, standardizedRows: any[], analysis: StructuredLoanTapeAnalysis | null, mappingRows: any[]) => {
    const answer = answerLoanTapeQuestion(question, standardizedRows, analysis, mappingRows);
    updateAnalystState(tapeId, current => ({
      ...current,
      qa: {
        draft: question,
        question,
        answer,
        updatedAt: new Date().toISOString(),
      },
    }));
  };

  const createWorkspaceBlock = (
    tapeId: string,
    prompt: string,
    standardizedRows: any[],
    analysis: StructuredLoanTapeAnalysis | null,
    mappingRows: any[],
  ) => {
    const cleanPrompt = prompt.trim();
    if (!cleanPrompt) return;
    const item = createLoanTapeWorkspaceBlock(cleanPrompt, standardizedRows, analysis, mappingRows);
    updateAnalystState(tapeId, current => ({
      ...current,
      workspaceBlocks: [...current.workspaceBlocks, item],
      qa: { ...current.qa, draft: '' },
    }));
  };

  const updateWorkspaceBlockType = (tapeId: string, blockId: string, type: LoanTapeBlockType) => {
    updateAnalystState(tapeId, current => ({
      ...current,
      workspaceBlocks: current.workspaceBlocks.map(item => item.id === blockId ? { ...item, type } : item),
    }));
  };

  const deleteWorkspaceBlock = (tapeId: string, blockId: string) => {
    updateAnalystState(tapeId, current => ({
      ...current,
      workspaceBlocks: current.workspaceBlocks.filter(item => item.id !== blockId),
    }));
  };

  // Memoize the data-readiness profile per tape (only recompute when tapes change) —
  // otherwise buildLoanTapeDataProfile re-runs over every tape's rows on every render.
  const profilesByTape = React.useMemo(() => {
    const m: Record<string, ReturnType<typeof buildLoanTapeDataProfile>> = {};
    for (const tape of tapes) {
      const d: any = tape.extractedData;
      const std = Array.isArray(d?._standardized) ? d._standardized : [];
      const mr = Array.isArray(d?._mappingReport) ? d._mappingReport : [];
      m[tape.id] = buildLoanTapeDataProfile(std, mr);
    }
    return m;
  }, [tapes]);

  if (loading) {
    return (
      <div className="flex items-center justify-center gap-3 py-12">
        <svg className="animate-spin h-6 w-6 text-indigo-500" viewBox="0 0 24 24" fill="none">
          <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4" />
          <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8v8H4z" />
        </svg>
        <span role="status" className="text-sm font-semibold text-slate-600">Cargando cartera{loadProgress.total ? `: ${loadProgress.completed} de ${loadProgress.total} archivos` : '…'}</span>
      </div>
    );
  }

  return (
    <div ref={panelRef} className="space-y-6">
      {loadError && <div role="alert" className="rounded-xl border border-amber-200 bg-amber-50 p-4 text-sm text-amber-900">
        <p>{loadError}</p><button onClick={() => void loadTapes()} className="mt-2 font-bold underline">Reintentar carga</button>
      </div>}
      <WorkingOverlay
        show={uploading || !!analyzing || !!exporting}
        title={exporting ? 'Exportando' : analyzing ? 'Analizando Loan Tape' : 'Procesando Loan Tape'}
        messages={[
          'Almost there...',
          'Working on it...',
          'Still moving...',
          'One more pass...',
          exporting ? 'Construyendo archivo...' : 'Leyendo columnas y saldos...',
          exporting ? 'Aplicando formato...' : 'Normalizando cartera...',
          exporting ? 'Preparando descarga...' : 'Construyendo dashboard...',
          exporting ? 'Acomodando hojas...' : 'Revisando concentraciones...',
          exporting ? 'Casi queda...' : 'Detectando alertas...',
          exporting ? 'Listo en un momento...' : 'Preparando métricas...',
        ]}
      />
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-lg font-black text-slate-900">Loan Tape</h2>
          <p className="text-slate-500 text-sm mt-0.5">{loadError ? 'Carga de archivos pendiente' : `${tapes.length} archivo${tapes.length !== 1 ? 's' : ''} cargado${tapes.length !== 1 ? 's' : ''}`}</p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {tapes.length > 0 && view === 'archivos' && (
            <>
              <button onClick={() => handleExport('excel')} disabled={!!exporting} className="flex items-center gap-1.5 bg-white border border-slate-200 text-slate-600 font-bold px-3 py-2 rounded-xl text-xs hover:bg-slate-50 disabled:opacity-50 transition-all">
                {exporting === 'excel' ? <svg className="animate-spin h-3.5 w-3.5" viewBox="0 0 24 24" fill="none"><circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4"/><path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8v8H4z"/></svg> : <FileSpreadsheet className="w-3.5 h-3.5" />}
                Excel
              </button>
              <button onClick={() => handleExport('pdf')} disabled={!!exporting} className="flex items-center gap-1.5 bg-white border border-slate-200 text-slate-600 font-bold px-3 py-2 rounded-xl text-xs hover:bg-slate-50 disabled:opacity-50 transition-all">
                {exporting === 'pdf' ? <svg className="animate-spin h-3.5 w-3.5" viewBox="0 0 24 24" fill="none"><circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4"/><path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8v8H4z"/></svg> : <FileText className="w-3.5 h-3.5" />}
                PDF
              </button>
            </>
          )}
          <input ref={fileInputRef} type="file" multiple className="hidden"
            onChange={e => {
              if (e.target.files?.length) handleFilesSelect(e.target.files);
              e.currentTarget.value = '';
            }} />
          <button
            onClick={() => fileInputRef.current?.click()}
            disabled={uploading}
            className="flex items-center gap-2 bg-indigo-600 hover:bg-indigo-500 disabled:bg-indigo-400 text-white font-bold px-4 py-2.5 rounded-xl text-sm transition-all"
          >
            <Upload className="w-4 h-4" />
            {uploading ? 'Procesando...' : 'Subir archivo(s)'}
          </button>
        </div>
      </div>

      {tapes.length > 0 && (
        <div className="flex items-center gap-1 rounded-xl border border-slate-200 bg-white p-1 w-fit">
          {([['archivos', 'Archivos'], ['dashboard', 'Dashboard']] as const).map(([k, lbl]) => (
            <button key={k} onClick={() => setView(k)} className={`px-4 py-1.5 text-xs font-black rounded-lg transition-colors ${view === k ? 'bg-indigo-600 text-white' : 'text-slate-500 hover:bg-slate-100'}`}>{lbl}</button>
          ))}
        </div>
      )}

      {view === 'dashboard' && tapes.length > 0 && (
        <LoanTapeCockpit tapes={tapes} clientName={clientName} />
      )}

      {!loadError && tapes.length === 0 && (
        <div className="bg-white border border-slate-200 rounded-2xl p-12 text-center">
          <BarChart3 className="w-10 h-10 text-slate-300 mx-auto mb-3" />
          <p className="text-slate-500 font-semibold">Sin loan tapes cargados</p>
          <p className="text-slate-400 text-sm mt-1">Sube cualquier archivo; Excel y CSV se estandarizan automáticamente</p>
        </div>
      )}

      {view === 'archivos' && (
      <div className="space-y-4">
        {tapes.map(tape => {
          const isExpanded = expanded === tape.id;
          const data = tape.extractedData;
          const rows: any[] = Array.isArray(data) ? data : (data?.rows || data?._standardized || []);
          const mappingRows: any[] = Array.isArray(data?._mappingReport) ? data._mappingReport : [];
          const standardizedRows: any[] = Array.isArray(data?._standardized) ? data._standardized : [];
          const riskAvailable = canAssessLoanTapeRisk(standardizedRows);
          const analysis: StructuredLoanTapeAnalysis | null = storedAnalysisFor(tape, tapes);
          const hardValidationRows = (analysis?.validation || []).filter((item: any) => item.severity === 'high');
          const imp: any = (data && !Array.isArray(data)) ? data._import : null;
          const rawFileOnly = !!(data && !Array.isArray(data) && data._unsupportedImport);
          const profile = profilesByTape[tape.id] || buildLoanTapeDataProfile(standardizedRows, mappingRows);
          const periodDate = loanTapePeriodDate(tape);
          const analystState = analystStates[tape.id] || normalizeLoanTapeAnalystState(tape.analystState);

          return (
            <div key={tape.id} className="bg-white border border-slate-200 rounded-2xl overflow-hidden">
              {/* Archivo y acciones en filas separadas para conservar el ancho del nombre. */}
              <div className="flex flex-wrap items-start gap-3 px-4 py-4 sm:px-6">
                <button aria-label={`${isExpanded ? 'Ocultar' : 'Ver'} detalle de ${tape.name}`} onClick={() => setExpanded(isExpanded ? null : tape.id)} className="mt-2 shrink-0 text-slate-400 hover:text-slate-700 transition-colors">
                  {isExpanded ? <ChevronDown className="w-5 h-5" /> : <ChevronRight className="w-5 h-5" />}
                </button>
                <div className={`w-10 h-10 rounded-xl flex items-center justify-center flex-shrink-0 ${rawFileOnly ? 'bg-slate-100' : 'bg-emerald-100'}`}>
                  {rawFileOnly ? <FileText className="w-5 h-5 text-slate-500" /> : <FileSpreadsheet className="w-5 h-5 text-emerald-600" />}
                </div>
                <div className="flex-1 min-w-0">
                  <div className="flex flex-wrap items-center gap-2">
                    <h3 className="break-words font-black text-slate-900 text-sm">{tape.name}</h3>
                    <span className={`text-[10px] font-black px-2 py-0.5 rounded-md flex-shrink-0 ${
                      tape.tapeType === 'credito' ? 'bg-blue-100 text-blue-700' :
                      tape.tapeType === 'factoraje' ? 'bg-purple-100 text-purple-700' :
                      'bg-slate-100 text-slate-600'
                    }`}>{tape.tapeType.toUpperCase()}</span>
                  </div>
                  <p className="text-xs text-slate-500 mt-0.5">
                    Corte {fmtDate(periodDate)} · subido {fmtDate(tape.uploadDate)} · {rawFileOnly ? 'archivo guardado sin filas analíticas' : (() => { const std = Array.isArray(data?._standardized) ? data._standardized : []; const live = std.length ? activeRows(std).length : rows.length; return live < std.length ? `${std.length} registros · ${live} créditos vivos · ${std.length - live} liquidados` : `${rows.length} registros`; })()}
                  </p>
	                  {imp && (
	                    <p className={`text-[11px] font-bold mt-0.5 break-words ${imp.severity === 'blocker' && rows.length === 0 ? 'text-rose-600' : imp.severity === 'blocker' || imp.severity === 'warning' ? 'text-amber-600' : 'text-emerald-600'}`}
	                       title={(imp.messages || []).join('\n')}>
	                      {imp.severity === 'blocker' && rows.length > 0 ? 'Análisis parcial disponible · ' : ''}{(imp.messages || []).find((m: string) => /^(⛔|⚠)/.test(m)) || (imp.messages || [])[0]}
	                    </p>
	                  )}
                  {(() => {
                    const q = data?._quality || (mappingRows.length ? assessLoanTapeImport({ mappingReport: mappingRows, readinessScore: profile.readinessScore, rows: rows.length, missingCritical: (imp?.unmappedCriticalFields || []) as string[], blocker: imp?.severity === 'blocker' }) : null);
                    if (!q) return null;
                    const tone = q.level === 'alta' ? 'text-emerald-700' : q.level === 'media' ? 'text-amber-700' : 'text-rose-700';
                    return (
                      <p className={`text-[11px] font-bold mt-0.5 ${tone}`} title={q.notes.join('\n') || 'Columnas mapeadas con buena confianza'}>
                        Confianza de lectura {q.score}/100 ({q.level}){q.extractionMs !== undefined ? ` · importado en ${formatDuration(q.extractionMs)}` : ''}{q.notes.length ? ` · ${q.notes[0]}` : ''}
                      </p>
                    );
                  })()}
                </div>
                <div role="group" aria-label={`Acciones de ${tape.name}`} className="flex w-full flex-wrap items-center gap-2 border-t border-slate-100 pt-3 [&>button]:shrink-0">
                  {analysis && (riskAvailable ? <StatusBadge status={analysis.overallStatus} /> : <span className="text-xs font-bold text-slate-500">Riesgo no evaluable</span>)}
                  {tape.sourceDocumentId && <button type="button" onClick={() => void downloadOriginal(tape)} disabled={downloadingOriginal === tape.id} className="text-xs border border-slate-200 rounded-lg px-3 py-1.5 font-bold text-slate-600 disabled:opacity-50">
                    {downloadingOriginal === tape.id ? 'Descargando…' : 'Descargar original'}
                  </button>}
                  {tape.sourceDocumentId && /\.(xlsx?|csv)$/i.test(tape.fileName) && <button type="button" onClick={() => void previewOriginal(tape)} disabled={recoveringOriginal !== null} className="text-xs border border-indigo-200 rounded-lg px-3 py-1.5 font-bold text-indigo-700 disabled:opacity-50">
                    {recoveringOriginal === tape.id ? 'Releyendo…' : 'Releer original'}
                  </button>}
                  {!!data?._readingHistory?.length && <button type="button" onClick={() => void saveRecoveredReading(tape, true)} disabled={recoveringOriginal !== null} className="text-xs font-bold text-slate-600">Restaurar lectura anterior</button>}
                  <button
                    onClick={() => setMappingOpen(mappingOpen === tape.id ? null : tape.id)}
                    title="Corregir a qué campo va cada columna del archivo"
                    className={`flex items-center gap-1.5 text-xs border font-bold px-3 py-1.5 rounded-lg transition-all ${mappingOpen === tape.id ? 'bg-slate-900 text-white border-slate-900' : 'bg-white border-slate-200 text-slate-700 hover:border-indigo-300'}`}
                  >
                    <FileSpreadsheet className="w-3.5 h-3.5" />Corregir mapeo
                  </button>
                  <button
                    onClick={() => handleAnalyze(tape)}
                    disabled={analyzing === tape.id || rows.length === 0}
                    title={rows.length === 0 ? 'Este archivo se guardó, pero no tiene filas tabulares para analizar.' : undefined}
                    className="flex items-center gap-1.5 text-xs bg-indigo-50 border border-indigo-200 text-indigo-700 font-bold px-3 py-1.5 rounded-lg hover:bg-indigo-100 transition-all disabled:opacity-60"
                  >
                    {analyzing === tape.id ? (
                      <svg className="animate-spin h-3.5 w-3.5" viewBox="0 0 24 24" fill="none">
                        <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4" />
                        <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8v8H4z" />
                      </svg>
                    ) : <BarChart3 className="w-3.5 h-3.5" />}
                    {analyzing === tape.id ? 'Analizando...' : analysis ? 'Actualizar análisis' : 'Analizar'}
                  </button>
                  <button aria-label={`Eliminar archivo ${tape.name}`} onClick={() => handleDelete(tape.id)} className="p-2 text-slate-400 hover:text-rose-500 transition-colors">
                    <Trash2 className="w-4 h-4" />
                  </button>
                </div>
              </div>

              {originalPreview?.tapeId === tape.id && <div className="border-t border-indigo-100 bg-indigo-50 p-5 space-y-3">
                <p className="font-black text-sm text-slate-800">Vista previa de relectura del original</p>
                <p className="text-sm">{originalPreview.result.standardized.length} registros · saldo {new Intl.NumberFormat('es-MX', { style: 'currency', currency: 'MXN' }).format(originalPreview.result.reconciliation.totalBalance)}</p>
                <ul className="text-xs text-slate-600 space-y-1">{originalPreview.result.reconciliation.messages.map((message, index) => <li key={index}>{message}</li>)}</ul>
                <p className="text-xs text-slate-500">Al guardar se conserva la lectura anterior y se actualiza este mismo loan tape. El original queda intacto.</p>
                <button type="button" onClick={() => void saveRecoveredReading(tape)} disabled={recoveringOriginal !== null || originalPreview.result.reconciliation.severity === 'blocker'} className="rounded-lg bg-indigo-600 px-3 py-2 text-xs font-bold text-white disabled:opacity-50">Guardar lectura corregida</button>
                <button type="button" onClick={() => setOriginalPreview(null)} className="ml-3 text-xs font-bold text-slate-600">Cancelar relectura</button>
              </div>}
              {recoveryError && <p role="alert" className="p-4 text-sm text-rose-700">{recoveryError}</p>}
              {mappingOpen === tape.id && (
                <div className="border-t border-slate-100 bg-slate-50 px-6 py-5">
                  <MappingEditor tape={tape} mappingRows={mappingRows} clientId={clientId} onSaved={async () => { await loadTapes(); }} />
                </div>
              )}

              {isExpanded && !analysis && rawFileOnly && (
                <div className="border-t border-slate-100 bg-slate-50 px-6 py-5">
                  <div className="rounded-xl border border-slate-200 bg-white p-4">
                    <p className="text-sm font-black text-slate-900">Archivo guardado</p>
                    <p className="mt-1 text-sm leading-6 text-slate-500">
                      Este archivo queda asociado al cliente como documento de loan tape, pero no dejó una tabla analítica legible. Usa Excel/CSV o una imagen/PDF nítida con proveedor visual activo.
                    </p>
                  </div>
                </div>
              )}

              {/* Expanded: analysis */}
              {isExpanded && analysis && (
                <div className="border-t border-slate-100 p-6 bg-slate-50 space-y-6">
                  <div className="bg-slate-900 text-white rounded-2xl border border-slate-800 overflow-hidden">
                    <div className="grid grid-cols-1 xl:grid-cols-3">
                      <div className="p-5 border-b xl:border-b-0 xl:border-r border-white/10">
                        <div className="flex items-center gap-2 mb-3">
                          <Bot className="w-4 h-4 text-indigo-300" />
                          <p className="text-xs font-black uppercase tracking-widest text-indigo-200">Julius-style Data Check</p>
                        </div>
                        <div className="flex items-end gap-3">
                          <p className="text-4xl font-black">{profile.readinessScore}</p>
                          <p className="text-xs font-bold text-slate-300 mb-1">/100 preparación</p>
                        </div>
                        <p className="text-xs text-slate-300 mt-3 leading-relaxed">
                          {profile.canAnalyze
                            ? `${profile.availableAnalyses.length} análisis disponible${profile.availableAnalyses.length !== 1 ? 's' : ''}; los faltantes solo bloquean módulos puntuales.`
                            : 'Falta saldo u otra base mínima; todavía no hay análisis confiable.'}
                        </p>
                        {profile.availableAnalyses.length > 0 && (
                          <div className="mt-3 flex flex-wrap gap-1.5">
                            {profile.availableAnalyses.slice(0, 4).map(item => (
                              <span key={item.key} className={`rounded-full px-2 py-1 text-[10px] font-black uppercase tracking-wide ${item.status === 'available' ? 'bg-emerald-400/20 text-emerald-100' : 'bg-amber-400/20 text-amber-100'}`}>
                                {item.label}
                              </span>
                            ))}
                          </div>
                        )}
                      </div>
                      <div className="p-5 border-b xl:border-b-0 xl:border-r border-white/10">
                        <p className="text-xs font-black uppercase tracking-widest text-slate-300 mb-3">Qué falta realmente</p>
                        <div className="space-y-2 max-h-44 overflow-y-auto pr-1">
                          {profile.missingFields.filter(f => f.severity !== 'low').slice(0, 6).map(f => (
                            <div key={f.field} className="bg-white/5 border border-white/10 rounded-xl p-3">
                              <div className="flex items-center justify-between gap-3">
                                <p className="text-xs font-black text-white">{f.field}</p>
                                <span className={`text-[10px] font-black px-2 py-0.5 rounded-full ${f.severity === 'high' ? 'bg-rose-400/20 text-rose-100' : 'bg-amber-400/20 text-amber-100'}`}>
                                  {f.mapped ? `${(f.missingPct * 100).toFixed(0)}% vacío` : 'NO MAPEADO'}
                                </span>
                              </div>
                              <p className="text-[11px] text-slate-300 mt-1">{f.impact}</p>
                            </div>
                          ))}
                          {profile.missingFields.every(f => f.severity === 'low') && (
                            <p className="text-sm font-semibold text-emerald-200">No hay campos críticos faltantes relevantes.</p>
                          )}
                        </div>
                      </div>
                      <div className="p-5">
                        <p className="text-xs font-black uppercase tracking-widest text-slate-300 mb-1">Construye con el chat</p>
                        <p className="text-[11px] text-slate-400 mb-3">Pide una tabla, KPI o gráfica y se añadirá al workspace.</p>
                        <div className="flex gap-2">
                          <input
                            value={analystState.qa.draft}
                            onChange={e => updateAnalystState(tape.id, current => ({
                              ...current,
                              qa: { ...current.qa, draft: e.target.value },
                            }), true)}
                            onKeyDown={e => {
                              if (e.key === 'Enter') createWorkspaceBlock(tape.id, analystState.qa.draft, standardizedRows, analysis, mappingRows);
                            }}
                            placeholder='Ej. "gráfica de mora por DPD"'
                            className="min-w-0 flex-1 bg-white/10 border border-white/10 rounded-xl px-3 py-2 text-xs text-white placeholder:text-slate-400 outline-none focus:border-indigo-300"
                          />
                          <button
                            onClick={() => createWorkspaceBlock(tape.id, analystState.qa.draft, standardizedRows, analysis, mappingRows)}
                            className="bg-indigo-500 hover:bg-indigo-400 text-white rounded-xl px-3 flex items-center justify-center transition-all"
                          >
                            <Plus className="w-3.5 h-3.5" />
                          </button>
                        </div>
                        <div className="flex flex-wrap gap-1.5 mt-2">
                          {BLOCK_PROMPTS.map(question => (
                            <button
                              key={question}
                              onClick={() => createWorkspaceBlock(tape.id, question, standardizedRows, analysis, mappingRows)}
                              className="text-[10px] font-black uppercase tracking-wide text-slate-200 bg-white/10 hover:bg-white/15 border border-white/10 rounded-full px-2.5 py-1 transition-all"
                            >
                              {question}
                            </button>
                          ))}
                        </div>
                        <div className="mt-3 bg-black/20 border border-white/10 rounded-xl p-3 flex items-center gap-3">
                          <LayoutDashboard className="w-5 h-5 text-indigo-300" />
                          <div>
                            <p className="text-sm font-black">{analystState.workspaceBlocks.length} bloques</p>
                            <p className="text-[10px] text-slate-400">Guardados con este loan tape</p>
                          </div>
                        </div>
                      </div>
                    </div>
                  </div>

                  <div className="bg-indigo-50 border border-indigo-100 rounded-2xl p-5">
                    <div className="flex items-center justify-between gap-4">
                      <div>
                        <div className="flex items-center gap-2">
                          <Bot className="w-4 h-4 text-indigo-600" />
                          <p className="text-xs font-black uppercase tracking-widest text-indigo-900">Workspace de análisis</p>
                        </div>
                        <p className="text-xs text-indigo-700 mt-1">Cada mensaje crea un bloque nuevo; puedes cambiarlo entre tabla, barras, línea o dona.</p>
                      </div>
                      <button
                        onClick={() => createWorkspaceBlock(tape.id, 'Resumen ejecutivo', standardizedRows, analysis, mappingRows)}
                        className="flex items-center gap-1.5 bg-indigo-600 text-white rounded-xl px-3 py-2 text-xs font-black hover:bg-indigo-500"
                      >
                        <Plus className="w-3.5 h-3.5" /> Nuevo bloque
                      </button>
                    </div>
                  </div>

                  {analystState.workspaceBlocks.length > 0 && (
                    <div className="space-y-4">
                      {analystState.workspaceBlocks.map(item => (
                        <Suspense
                          key={item.id}
                          fallback={<div className="h-48 animate-pulse rounded-2xl border border-slate-200 bg-white" />}
                        >
                          <WorkspaceBlock
                            item={item}
                            onDelete={() => deleteWorkspaceBlock(tape.id, item.id)}
                            onTypeChange={type => updateWorkspaceBlockType(tape.id, item.id, type)}
                          />
                        </Suspense>
                      ))}
                    </div>
                  )}

                  {/* Risk score + summary */}
                  <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
                    <div className="bg-white rounded-xl p-5 border border-slate-200 flex flex-col items-center justify-center">
                      <p className="text-xs font-black text-slate-500 uppercase tracking-widest mb-2">Riesgo</p>
                      <span className="sr-only">Puntaje de riesgo</span>
                      {riskAvailable ? <RiskGauge score={analysis.riskScore} /> : <span className="text-2xl font-black text-slate-500">N/D</span>}
                      <div className="mt-2">{riskAvailable ? <StatusBadge status={analysis.overallStatus} /> : <span className="text-xs font-bold text-slate-500">No evaluable: falta detalle o cobertura de días de atraso</span>}</div>
                    </div>
                    <div className="md:col-span-2 bg-white rounded-xl p-5 border border-slate-200">
                      <div className="flex items-center gap-2 mb-2">
                        <p className="text-xs font-black text-slate-700 uppercase tracking-widest">Resumen Ejecutivo</p>
                        <TrendIcon trend={analysis.trendDirection} />
                      </div>
                      <p className="text-sm text-slate-700 leading-relaxed">{analysis.executiveSummary}</p>
                    </div>
                  </div>

                  {analysis.portfolioQuality && (
                    <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
                      {Object.entries(analysis.portfolioQuality).map(([name, item]) => (
                        <div key={name} className="bg-white border border-slate-200 rounded-xl p-4">
                          <p className="text-[10px] font-black text-slate-500 uppercase tracking-widest">{name}</p>
                          <p className="text-lg font-black text-slate-900 mt-1">{fmtMoney(item.balance)}</p>
                          <p className="text-xs text-slate-500 font-semibold">{item.count} créditos · {fmtPct(item.pct)}</p>
                        </div>
                      ))}
                    </div>
                  )}

                  <SmallDataTable
                    title="Distribución DPD"
                    rows={analysis.dpd_distribution}
                    columns={[
                      { key: 'bucket', label: 'Bucket' },
                      { key: 'count', label: 'Créditos' },
                      { key: 'balance', label: 'Saldo', format: fmtMoney },
                      { key: 'pct', label: '%', format: fmtPct },
                    ]}
                  />

                  <div className="grid grid-cols-1 xl:grid-cols-2 gap-4">
                    <div className="xl:col-span-2">
                      <ConcentrationStrip rows={analysis.concentrations?.by_client} />
                    </div>
                    <SmallDataTable
                      title="Concentración por Cliente"
                      rows={analysis.concentrations?.by_client}
                      columns={[
                        { key: 'name', label: 'Cliente' },
                        { key: 'count', label: 'Créditos' },
                        { key: 'balance', label: 'Saldo', format: fmtMoney },
                        { key: 'pct', label: '%', format: fmtPct },
                        { key: 'severity', label: 'Señal', format: fmtSignal },
                      ]}
                    />
                    <SmallDataTable
                      title="Concentración por Producto"
                      rows={analysis.concentrations?.by_loan_type}
                      columns={[
                        { key: 'name', label: 'Producto' },
                        { key: 'count', label: 'Créditos' },
                        { key: 'balance', label: 'Saldo', format: fmtMoney },
                        { key: 'pct', label: '%', format: fmtPct },
                        { key: 'avg_interest_rate', label: 'Tasa Prom.', format: fmtPct },
                        { key: 'avg_days_overdue', label: 'DPD Prom.', format: fmtNum },
                      ]}
                    />
                    {(analysis.concentrations?.by_entity?.length || 0) > 0 && (
                      <SmallDataTable
                        title="Concentración por Sociedad"
                        rows={analysis.concentrations?.by_entity}
                        columns={[
                          { key: 'name', label: 'Sociedad' },
                          { key: 'count', label: 'Créditos' },
                          { key: 'balance', label: 'Saldo', format: fmtMoney },
                          { key: 'pct', label: '%', format: fmtPct },
                        ]}
                      />
                    )}
                  </div>

                  <div className="grid grid-cols-1 xl:grid-cols-2 gap-4">
                    <SmallDataTable
                      title="Concentración por Estado"
                      rows={analysis.concentrations?.by_state}
                      columns={[
                        { key: 'name', label: 'Estado' },
                        { key: 'count', label: 'Créditos' },
                        { key: 'balance', label: 'Saldo', format: fmtMoney },
                        { key: 'pct', label: '%', format: fmtPct },
                      ]}
                    />
                    <SmallDataTable
                      title="Concentración por Industria"
                      rows={analysis.concentrations?.by_industry}
                      columns={[
                        { key: 'name', label: 'Industria' },
                        { key: 'count', label: 'Créditos' },
                        { key: 'balance', label: 'Saldo', format: fmtMoney },
                        { key: 'pct', label: '%', format: fmtPct },
                      ]}
                    />
                  </div>

                  <div className="grid grid-cols-1 xl:grid-cols-2 gap-4">
                    <SmallDataTable
                      title="Buckets por Saldo"
                      rows={analysis.concentrations?.buckets_outstanding}
                      columns={[
                        { key: 'bucket', label: 'Bucket' },
                        { key: 'count', label: 'Créditos' },
                        { key: 'balance', label: 'Saldo', format: fmtMoney },
                        { key: 'pct', label: '%', format: fmtPct },
                      ]}
                    />
                    <SmallDataTable
                      title="Buckets por Línea"
                      rows={analysis.concentrations?.buckets_amount}
                      columns={[
                        { key: 'bucket', label: 'Bucket' },
                        { key: 'count', label: 'Créditos' },
                        { key: 'balance', label: 'Monto', format: fmtMoney },
                        { key: 'pct', label: '%', format: fmtPct },
                      ]}
                    />
                  </div>

                  <div className="grid grid-cols-1 xl:grid-cols-2 gap-4">
                    <SmallDataTable
                      title="Anomalías: Nuevos Créditos"
                      rows={analysis.anomalies?.new_loans}
                      columns={[
                        { key: 'loan_id', label: 'Crédito' },
                        { key: 'outstanding_balance', label: 'Saldo', format: fmtMoney },
                        { key: 'start_date', label: 'Inicio' },
                        { key: 'category', label: 'Categoría' },
                        { key: 'percentage', label: '%', format: fmtPct },
                      ]}
                    />
                    <SmallDataTable
                      title="Anomalías: Deterioro DPD"
                      rows={analysis.anomalies?.dpd_deterioration}
                      columns={[
                        { key: 'loan_id', label: 'Crédito' },
                        { key: 'days_overdue_prev', label: 'DPD Ant.' },
                        { key: 'days_overdue_latest', label: 'DPD Act.' },
                      ]}
                    />
                  </div>

                  <div className="grid grid-cols-1 xl:grid-cols-2 gap-4">
                    <SmallDataTable
                      title="Anomalías: Créditos que Desaparecen"
                      rows={analysis.anomalies?.disappeared_loans}
                      columns={[
                        { key: 'loan_id', label: 'Crédito' },
                        { key: 'outstanding_balance', label: 'Saldo', format: fmtMoney },
                        { key: 'end_date', label: 'Vencimiento' },
                        { key: 'category', label: 'Categoría' },
                        { key: 'percentage', label: '%', format: fmtPct },
                      ]}
                    />
                    <SmallDataTable
                      title="Anomalías: Vencidos aún Activos"
                      rows={analysis.anomalies?.ended_loans}
                      columns={[
                        { key: 'loan_id', label: 'Crédito' },
                        { key: 'outstanding_balance', label: 'Saldo', format: fmtMoney },
                        { key: 'end_date', label: 'Vencimiento' },
                        { key: 'days_overdue', label: 'DPD' },
                      ]}
                    />
                  </div>

                  <div className="grid grid-cols-1 xl:grid-cols-3 gap-4">
                    <SmallDataTable
                      title="DPD Mejora"
                      rows={analysis.anomalies?.dpd_improvement}
                      columns={[
                        { key: 'loan_id', label: 'Crédito' },
                        { key: 'days_overdue_prev', label: 'DPD Ant.' },
                        { key: 'days_overdue_latest', label: 'DPD Act.' },
                      ]}
                    />
                    <SmallDataTable
                      title="DPD Inconsistente"
                      rows={analysis.anomalies?.dpd_inconsistency}
                      columns={[
                        { key: 'loan_id', label: 'Crédito' },
                        { key: 'delta_days_overdue', label: 'Delta' },
                        { key: 'category', label: 'Categoría' },
                      ]}
                    />
                    <SmallDataTable
                      title="Cambios de Condición"
                      rows={analysis.anomalies?.condition_changes}
                      columns={[
                        { key: 'loan_id', label: 'Crédito' },
                        { key: 'field_changed', label: 'Campo' },
                        { key: 'value_prev', label: 'Anterior' },
                        { key: 'value_latest', label: 'Actual' },
                      ]}
                    />
                  </div>

                  <div className="grid grid-cols-1 xl:grid-cols-2 gap-4">
                    <MappingEditor tape={tape} mappingRows={mappingRows} clientId={clientId} onSaved={loadTapes} />
                    <SmallDataTable
                      title="Datos Estandarizados"
                      rows={standardizedRows}
                      columns={[
                        { key: 'loan_id', label: 'Crédito' },
                        { key: 'client', label: 'Cliente' },
                        { key: 'outstanding_balance', label: 'Saldo', format: fmtMoney },
                        { key: 'days_overdue', label: 'DPD' },
                        { key: 'file_date', label: 'Fecha Corte' },
                      ]}
                    />
                  </div>

                  <SmallDataTable
                    title="Errores Duros de Datos"
                    rows={hardValidationRows}
                    columns={[
                      { key: 'loan_id', label: 'Crédito' },
                      { key: 'rule_id', label: 'Regla' },
                      { key: 'field', label: 'Campo' },
                      { key: 'message', label: 'Detalle' },
                    ]}
                  />

                  {/* Metrics table */}
                  {analysis.metrics?.length > 0 && (
                    <div className="bg-white rounded-xl border border-slate-200 overflow-hidden">
                      <div className="px-5 py-3 border-b border-slate-100">
                        <p className="text-xs font-black text-slate-700 uppercase tracking-widest">Métricas de Cartera</p>
                        <p className="text-[11px] text-slate-500 mt-0.5">"Anterior" = corte inmediato previo cargado. Evolución: la flecha indica si subió o bajó; verde = mejora, rojo = empeora. Estado: ✓ dentro del umbral · ⚠ en atención · ✗ en alerta (umbrales de la regla de negocio de cartera).</p>
                      </div>
                      <div className="overflow-x-auto">
                        <table className="w-full text-xs">
                          <thead>
                            <tr className="bg-slate-50">
                              <th className="text-left px-4 py-2 font-black text-slate-600 uppercase tracking-wider">Métrica</th>
                              <th className="text-right px-4 py-2 font-black text-slate-600 uppercase tracking-wider">Valor Actual</th>
                              <th className="text-right px-4 py-2 font-black text-slate-600 uppercase tracking-wider">Anterior</th>
                              <th className="text-right px-4 py-2 font-black text-slate-600 uppercase tracking-wider">Cambio</th>
                              <th className="text-center px-4 py-2 font-black text-slate-600 uppercase tracking-wider">Evolución</th>
                              <th className="text-right px-4 py-2 font-black text-slate-600 uppercase tracking-wider">Umbral de alerta</th>
                              <th className="text-center px-4 py-2 font-black text-slate-600 uppercase tracking-wider">Estado</th>
                            </tr>
                          </thead>
                          <tbody>
                            {analysis.metrics.map((m, i) => (
                              <tr key={i} className={i % 2 === 0 ? 'bg-white' : 'bg-slate-50/50'}>
                                <td className="px-4 py-2.5 font-semibold text-slate-800">{m.name}</td>
                                <td className="px-4 py-2.5 text-right font-mono font-bold text-slate-900">{m.latestValue}</td>
                                <td className="px-4 py-2.5 text-right font-mono text-slate-500">{m.previousValue || '—'}</td>
                                <td className="px-4 py-2.5 text-right font-mono text-slate-500">{m.change || '—'}</td>
                                <td className="px-4 py-2.5 text-center">
                                  <div className="flex justify-center"><TrendIcon trend={m.trend} change={m.change} /></div>
                                </td>
                                <td className="px-4 py-2.5 text-right font-mono text-slate-500">{m.contractLimit || '—'}</td>
                                <td className="px-4 py-2.5 text-center">
                                  <div className="flex justify-center"><MetricStatus status={m.status} /></div>
                                </td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                    </div>
                  )}

                  {/* Findings */}
                  {analysis.findings?.length > 0 && (
                    <div>
                      <p className="text-xs font-black text-slate-700 uppercase tracking-widest mb-3">Hallazgos</p>
                      <div className="space-y-2">
                        {analysis.findings.map((f, i) => (
                          <div key={i} className={`rounded-xl px-4 py-3 border ${SEVERITY_COLORS[f.severity] || SEVERITY_COLORS.low}`}>
                            <div className="flex items-start gap-3">
                              <div className="flex-1">
                                <div className="flex items-center gap-2 mb-0.5">
                                  <span className="text-[10px] font-black uppercase tracking-wider opacity-60">{f.category}</span>
                                  <span className={`text-[10px] font-black px-1.5 py-0.5 rounded ${
                                    f.severity === 'high' ? 'bg-rose-200 text-rose-900' :
                                    f.severity === 'medium' ? 'bg-amber-200 text-amber-900' :
                                    'bg-slate-200 text-slate-800'
                                  }`}>{f.severity.toUpperCase()}</span>
                                </div>
                                <p className="text-sm font-bold">{f.title}</p>
                                <p className="text-xs mt-0.5 opacity-80">{f.detail}</p>
                                {f.recommendation && (
                                  <p className="text-xs mt-1 font-semibold opacity-70">→ {f.recommendation}</p>
                                )}
                              </div>
                            </div>
                          </div>
                        ))}
                      </div>
                    </div>
                  )}

                  {/* Congruency checks */}
                  {analysis.congruencyChecks?.length > 0 && (
                    <div className="bg-white rounded-xl border border-slate-200 overflow-hidden">
                      <div className="px-5 py-3 border-b border-slate-100">
                        <p className="text-xs font-black text-slate-700 uppercase tracking-widest">Verificación de Congruencia</p>
                      </div>
                      <table className="w-full text-xs">
                        <thead>
                          <tr className="bg-slate-50">
                            <th className="text-left px-4 py-2 font-black text-slate-600 uppercase tracking-wider">Indicador</th>
                            <th className="text-right px-4 py-2 font-black text-slate-600 uppercase tracking-wider">Requerido</th>
                            <th className="text-right px-4 py-2 font-black text-slate-600 uppercase tracking-wider">Real</th>
                            <th className="text-center px-4 py-2 font-black text-slate-600 uppercase tracking-wider">Estado</th>
                          </tr>
                        </thead>
                        <tbody>
                          {analysis.congruencyChecks.map((c, i) => (
                            <tr key={i} className={i % 2 === 0 ? 'bg-white' : 'bg-slate-50/50'}>
                              <td className="px-4 py-2.5 font-semibold text-slate-800">{c.item}</td>
                              <td className="px-4 py-2.5 text-right font-mono text-slate-500">{c.contractRequirement || '—'}</td>
                              <td className="px-4 py-2.5 text-right font-mono font-bold text-slate-900">{c.actualValue}</td>
                              <td className="px-4 py-2.5 text-center">
                                <span className={`text-[10px] font-black px-2 py-0.5 rounded ${
                                  c.status === 'pass' ? 'bg-emerald-100 text-emerald-800' :
                                  c.status === 'fail' ? 'bg-rose-100 text-rose-800' :
                                  'bg-slate-100 text-slate-600'
                                }`}>
                                  {c.status === 'pass' ? 'CUMPLE' : c.status === 'fail' ? 'INCUMPLE' : 'N/A'}
                                </span>
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  )}
                </div>
              )}

              {/* Expanded: no analysis */}
              {isExpanded && !analysis && (
                <div className="border-t border-slate-100 p-6 bg-slate-50 space-y-4">
                  <div className="bg-white rounded-2xl border border-slate-200 p-5">
                    <div className="flex items-center justify-between gap-4 mb-4">
                      <div>
                        <p className="text-xs font-black text-slate-700 uppercase tracking-widest">Diagnóstico antes de analizar</p>
                        <p className="text-sm text-slate-500 mt-1">{rows.length} registros cargados · preparación {profile.readinessScore}/100</p>
                      </div>
                      <StatusBadge status={profile.readinessScore >= 80 ? 'good' : profile.readinessScore >= 55 ? 'warning' : 'critical'} />
                    </div>
	                    <SmallDataTable
	                      title="Campos que limitan análisis específicos"
	                      rows={profile.missingFields.filter(f => f.severity !== 'low')}
                      columns={[
                        { key: 'field', label: 'Campo' },
                        { key: 'mapped', label: 'Mapeado', format: v => v ? 'Sí' : 'No' },
                        { key: 'missingPct', label: '% Vacío', format: v => fmtPct(v || 0) },
                        { key: 'impact', label: 'Impacto' },
                      ]}
	                    />
	                    {profile.availableAnalyses.length > 0 && (
	                      <SmallDataTable
	                        title="Análisis disponibles con este archivo"
	                        rows={profile.analysisCoverage}
	                        columns={[
	                          { key: 'label', label: 'Análisis' },
	                          { key: 'status', label: 'Estado', format: v => v === 'available' ? 'Disponible' : v === 'partial' ? 'Parcial' : 'Bloqueado' },
	                          { key: 'reason', label: 'Lectura' },
	                        ]}
	                      />
	                    )}
                    {profile.nextActions.length > 0 && (
                      <div className="mt-4">
                        <p className="text-xs font-black text-slate-700 uppercase tracking-widest mb-2">Siguiente mejor acción</p>
                        <div className="space-y-2">
                          {profile.nextActions.map((item, index) => (
                            <p key={index} className="text-xs font-semibold text-slate-600 bg-slate-50 border border-slate-100 rounded-xl px-3 py-2">{item}</p>
                          ))}
                        </div>
                      </div>
                    )}
                    <div className="mt-4 flex flex-wrap gap-2">
                      {QUICK_QUESTIONS.slice(0, 3).map(question => (
                        <button
                          key={question}
                          onClick={() => askQuickQuestion(tape.id, question, standardizedRows, analysis, mappingRows)}
                          className="text-[10px] font-black uppercase tracking-wide text-indigo-700 bg-indigo-50 hover:bg-indigo-100 border border-indigo-100 rounded-full px-3 py-1.5 transition-all"
                        >
                          {question}
                        </button>
                      ))}
                    </div>
                  </div>
                  {analystState.qa.answer && (
                    <div className="bg-slate-900 text-white rounded-2xl border border-slate-800 p-4">
                      <div className="flex items-center gap-2 mb-2">
                        <Bot className="w-4 h-4 text-indigo-300" />
                        <p className="text-xs font-black uppercase tracking-widest text-indigo-200">Respuesta rápida</p>
                      </div>
                      {analystState.qa.question && (
                        <p className="text-[10px] font-black uppercase tracking-wide text-slate-400 mb-2">{analystState.qa.question}</p>
                      )}
                      <pre className="text-xs leading-relaxed whitespace-pre-wrap font-sans text-slate-100">{analystState.qa.answer}</pre>
                    </div>
                  )}
                  <div className="text-center py-4">
                    <BarChart3 className="w-8 h-8 text-slate-300 mx-auto mb-2" />
                    <p className="text-slate-500 text-sm font-semibold">Haz clic en "Analizar" para generar métricas, anomalías y chat local</p>
                    <p className="text-slate-400 text-xs mt-1">El diagnóstico ya te dice si el tape trae lo necesario.</p>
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

export default LoanTapePanel;
