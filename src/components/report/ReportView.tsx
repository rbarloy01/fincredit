import { ReportBars, ReportComposition, ReportKpis, ReportNarrativeCards } from './ReportVisuals';
import { loadComplianceLog } from '../../lib/covenantCompliance';
import { withReportRetry } from '../../lib/reportLoadRetry';
import DraftField from '../common/DraftField';
import ClientReportSections from './ClientReportSections';
import { defaultReportBlocks, normalizeReportBlocks, type ReportBlockId, type ReportBlockConfig } from '../../lib/reportSections';
import { resolveCovenantPeriod } from '../../lib/covenantPeriodRules';
import { defaultReportTransactionId, reportMonitoringPeriods, reportCovenantEvaluation, latestDataMonth, latestDataMonthUpTo } from '../../lib/monitoringReport';
import { aforoCovenantForFacility } from '../../lib/aforoFacilities';
import AforoReportPage from './AforoReportPage';
import { aforoObservedRatio, aforoHistoryForMonths, aforoMissingAsBreach, formatAforoX, hasEvaluatedAforo, hasRecordedAforo, investorAforoMark, lastReportedAforo } from '../../lib/aforoMonitoring';
import { formatCovenantValue, formatCovenantRequirementAt } from '../../lib/covenantFormat';
import { addInternalNote, analystCommentFor, loadLineComments, removeLineComment, saveLineComments, sortLineComments, upsertAnalystComment, type LineComment } from '../../lib/lineComments';
import WrappedTick from '../common/WrappedTick';
import { resolveCovenantThreshold } from '../../lib/financialMetrics';
import { financialCovenantsForFacility } from '../../lib/financialCovenantScope';
import React, { useRef, useState, useEffect, useMemo } from 'react';
import { isClientMonitored } from '../../lib/clientStatus';
import { LineChart, Line, XAxis, YAxis, CartesianGrid, Tooltip } from 'recharts';
import { db, Client, FinancialStatement_DB, Covenant_DB, LoanTape_DB, CustomField, Transaction, InstitutionalLiability_DB, type CovenantAnnotation } from '../../db/index';
import { StructuredLoanTapeAnalysis } from '../../services/ai';
import DunReportSummary from '../bureau/DunReportSummary';
import { Download, ChevronDown, ChevronRight, MessageSquare, FileSpreadsheet, Upload, Trash2, ImageDown, ArrowUp, ArrowDown, Save, LayoutGrid } from 'lucide-react';
import {
  evaluateCovenantAuto,
  getMetric,
  prioritizedLatestCovenantPerformance,
} from '../../lib/financialMetrics';
import { canUseLegacyFacilityFallback, facilityDisplayName } from '../../lib/facilityHistory';
import { parseFinancialNumber } from '../../lib/numberParsing';
import {
  buildLiabilitiesInsights,
  buildLiabilitiesSummary,
  buildLenderConcentration,
  buildMaturityLadder,
  formatMoney as formatLiabilityMoney,
  formatPercent as formatLiabilityPercent,
  LIABILITY_TYPE_LABELS,
} from '../../lib/institutionalLiabilitiesAnalytics';
import { loanTapeFileDates, sortLoanTapesByPeriod, storedAnalysisFor } from '../../lib/loanTapeAnalytics';
import { transactionDispositionsKey } from '../../lib/crmTransactionLinks';
import { dispositionBalance, dispositionStatus, facilityUsage, type FacilityDisposition } from '../../lib/facilityLife';
import { AMORTIZATION_STATUS_LABEL, defaultStats, facilityAmortizations, hasCapitalPayments, monthEndDate, principalForMonth, removeAmortization, upsertAmortization, type Amortization } from '../../lib/capitalPayments';

interface Props {
  client: Client;
  statements: FinancialStatement_DB[];
  covenants: Covenant_DB[];
  loanTapes: LoanTape_DB[];
  institutionalLiabilities?: InstitutionalLiability_DB[];
  transactions?: Transaction[];
  customFields?: CustomField[];
  onCustomFieldsChange?: (fields: CustomField[]) => void;
  onClientUpdate: (updates: Partial<Client>) => void;
  onClose: () => void;
}

// ── Inline style helpers (survive html2canvas) ─────────────────────────────────
const vc: React.CSSProperties = { display: 'flex', alignItems: 'center' };
const vcc: React.CSSProperties = { display: 'flex', alignItems: 'center', justifyContent: 'center' };
const vccCol: React.CSSProperties = { display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center' };
const tdV: React.CSSProperties = { verticalAlign: 'middle' };
const tdVC: React.CSSProperties = { verticalAlign: 'middle', textAlign: 'center' };

const sanitizeColors = (clonedDoc: Document) => {
  Array.from(clonedDoc.getElementsByTagName('style')).forEach(tag => {
    try {
      tag.innerHTML = tag.innerHTML
        .replace(/oklch\([^)]+\)/g, '#000000')
        .replace(/oklab\([^)]+\)/g, '#000000')
        .replace(/color-mix\([^)]+\)/g, '#000000');
    } catch (e) {}
  });
  const style = clonedDoc.createElement('style');
  style.innerHTML = `
    * {
      color-scheme: light !important;
      -webkit-print-color-adjust: exact !important;
      print-color-adjust: exact !important;
      box-sizing: border-box !important;
      transform: none !important;
      transition: none !important;
      animation: none !important;
    }
    body { margin: 0 !important; padding: 0 !important; background: #ffffff !important; }
    .pdf-page, .pdf-page * {
      font-family: Arial, Helvetica, sans-serif !important;
      -webkit-font-smoothing: antialiased !important;
    }
    .pdf-page * {
      overflow-wrap: anywhere;
    }
    table td, table th {
      vertical-align: middle !important;

    }
    .shadow-2xl, .shadow-sm, .shadow-lg, .shadow-xl { box-shadow: none !important; }
    .bg-emerald-500 { background-color: #10b981 !important; }
    .bg-rose-500 { background-color: #f43f5e !important; }
  `;
  clonedDoc.head.appendChild(style);
  Array.from(clonedDoc.getElementsByTagName('*')).forEach((el: any) => {
    const s = el.getAttribute?.('style') || '';
    if (s.includes('oklch') || s.includes('oklab') || s.includes('color-mix')) {
      el.setAttribute('style', s
        .replace(/oklch\([^)]+\)/g, '#000000')
        .replace(/oklab\([^)]+\)/g, '#000000')
        .replace(/color-mix\([^)]+\)/g, '#000000'));
    }
  });
};

const TH = (props: React.ThHTMLAttributes<HTMLTableCellElement>) => (
  <th {...props} style={{ ...tdV, backgroundColor: '#0018E6', color: '#ffffff', padding: '9px 9px', fontSize: 9, fontWeight: 900, textTransform: 'uppercase', letterSpacing: '0.03em', overflowWrap: 'normal', wordBreak: 'normal', border: '1px solid #0018E6', ...props.style }} />
);
const TD = (props: React.TdHTMLAttributes<HTMLTableCellElement>) => (
  <td {...props} style={{ ...tdV, padding: '9px 9px', fontSize: 10, borderBottom: '1px solid #e2e8f0', overflowWrap: 'anywhere', lineHeight: 1.45, ...props.style }} />
);

const Check = () => (
  <svg data-pdf-mark="check" width="12" height="12" viewBox="0 0 12 12" fill="none" style={{ display: 'block' }}>
    <path d="M2 6L5 9L10 3" stroke="white" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
  </svg>
);
const Cross = () => (
  <svg data-pdf-mark="cross" width="12" height="12" viewBox="0 0 12 12" fill="none" style={{ display: 'block' }}>
    <path d="M3 3L9 9M9 3L3 9" stroke="white" strokeWidth="2" strokeLinecap="round" />
  </svg>
);

const StatusCircle = ({ status }: { status?: string }) => (
  <div title={status === 'late' ? 'Pagó con atraso' : undefined} style={{ ...vcc, width: 22, height: 22, minWidth: 22, borderRadius: '50%', backgroundColor: status === 'paid' ? '#10b981' : status === 'unpaid' ? '#f43f5e' : status === 'late' ? '#f59e0b' : '#e2e8f0', margin: '0 auto', color: '#ffffff', fontSize: 13, fontWeight: 900, lineHeight: 1 }}>
    {status === 'paid' && <Check />}
    {status === 'unpaid' && <Cross />}
    {status === 'late' && '!'}
  </div>
);

const BoolCircle = ({ val }: { val: boolean }) => (
  <div style={{ ...vcc, width: 20, height: 20, minWidth: 20, borderRadius: '50%', backgroundColor: val ? '#059669' : '#e11d48', margin: '0 auto' }}>
    {val ? <Check /> : <Cross />}
  </div>
);

const AforoCircle = ({ status }: { status: 'good' | 'warning' | 'bad' }) => {
  const color = status === 'good' ? '#059669' : status === 'warning' ? '#d97706' : '#e11d48';
  return (
    <div style={{ ...vcc, width: 20, height: 20, minWidth: 20, borderRadius: '50%', backgroundColor: color, margin: '0 auto', color: 'white', fontSize: 12, fontWeight: 900 }}>
      {status === 'good' ? <Check /> : status === 'warning' ? '!' : <Cross />}
    </div>
  );
};

const fmtMoney = (value: unknown, currency = 'MXN') => {
  const n = parseFinancialNumber(value, Number.NaN);
  if (!Number.isFinite(n)) return typeof value === 'string' && value.trim() ? value : '—';
  const formatted = new Intl.NumberFormat('es-MX', {
    minimumFractionDigits: 0,
    maximumFractionDigits: Math.abs(n) < 1000 && !Number.isInteger(n) ? 2 : 0,
  }).format(Math.abs(n));
  const prefix = currency || 'MXN';
  return n < 0 ? `(${prefix} ${formatted})` : `${prefix} ${formatted}`;
};

const normalizeText = (value: string) =>
  value.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');

const fmtCovenantValue = (cov: Covenant_DB, value: number | null) => formatCovenantValue(value, cov);

// El aforo se muestra siempre en veces con 2 decimales (1.25x), aunque se haya guardado como porcentaje.
const fmtAforoValue = (value?: string) => formatAforoX(value);

const fmtDate = (d?: string) => {
  if (!d) return '—';
  if (/^\d{4}-\d{2}$/.test(d)) {
    const [y, m] = d.split('-');
    const months = ['ENE', 'FEB', 'MAR', 'ABR', 'MAY', 'JUN', 'JUL', 'AGO', 'SEP', 'OCT', 'NOV', 'DIC'];
    return `${months[parseInt(m) - 1]} ${y.substring(2)}`;
  }
  if (!/^\d{4}-\d{2}-\d{2}$/.test(d)) return d.toUpperCase();
  const [y, m] = d.split('-');
  const months = ['ENE', 'FEB', 'MAR', 'ABR', 'MAY', 'JUN', 'JUL', 'AGO', 'SEP', 'OCT', 'NOV', 'DIC'];
  return `${months[parseInt(m) - 1]} ${y.substring(2)}`;
};

const fmtDay = (d?: string | null) => {
  if (!d || !/^\d{4}-\d{2}-\d{2}/.test(d)) return '—';
  const months = ['ene', 'feb', 'mar', 'abr', 'may', 'jun', 'jul', 'ago', 'sep', 'oct', 'nov', 'dic'];
  return `${d.slice(8, 10)}-${months[parseInt(d.slice(5, 7)) - 1]}-${d.slice(2, 4)}`;
};
const fmtCents = (n: number) => n.toLocaleString('es-MX', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

type ReportPaymentRow = Client['paymentHistory'][number] & { principalDaysLate?: number; capitalFromTransaction?: boolean };
type DispositionMap = Record<string, FacilityDisposition[]>;
interface CapitalDraft { month: string; key?: string; dispositionId: string; amount: string; dueDate: string; paidAt: string; notes: string }

const monthKey = (value?: string) => {
  if (!value) return '';
  const match = value.match(/^(\d{4})-(\d{2})/);
  if (match) return `${match[1]}-${match[2]}`;
  return value.trim();
};

const addMonths = (month: string, delta: number) => {
  const key = monthKey(month);
  if (!/^\d{4}-\d{2}$/.test(key)) return month;
  const [year, monthIndex] = key.split('-').map(Number);
  const date = new Date(year, monthIndex - 1 + delta, 1);
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}`;
};

const monitoringWindow = (monitoringPeriod: string) => {
  const key = monthKey(monitoringPeriod);
  if (!/^\d{4}-\d{2}$/.test(key)) return key ? [key] : [];
  return Array.from({ length: 6 }, (_, index) => addMonths(key, -index));
};

const firstValidMonth = (...values: Array<string | undefined>) => {
  for (const value of values) {
    const key = monthKey(value);
    if (/^\d{4}-\d{2}$/.test(key)) return key;
  }
  return '';
};

type CondStatus = 'CUMPLE' | 'INCUMPLE' | 'ALERTA' | 'PAUSADO' | 'SIN_DATO' | 'NO_APLICA';

// Palomita verde = cumple, tache rojo = incumple. Sin captura nunca se muestra como palomita.
const CONDITION_MARK_LABEL: Record<CondStatus, string> = {
  CUMPLE: 'Cumple', INCUMPLE: 'Incumple', ALERTA: 'Alerta', SIN_DATO: 'Sin captura', NO_APLICA: 'No aplica', PAUSADO: 'Sin monitoreo',
};
const MarkIcon = ({ kind }: { kind: 'check' | 'cross' }) => (
  <svg data-pdf-mark={kind} width="14" height="14" viewBox="0 0 12 12" fill="none" style={{ display: 'block' }}>
    <path d={kind === 'check' ? 'M2 6.2L4.9 9L10 3.2' : 'M3.2 3.2L8.8 8.8M8.8 3.2L3.2 8.8'} stroke="#ffffff" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" />
  </svg>
);
const CONDITION_MARK_STYLE: Partial<Record<CondStatus, { solid: string; halo: string; text: string }>> = {
  CUMPLE: { solid: '#16a34a', halo: '#dcfce7', text: '#15803d' },
  INCUMPLE: { solid: '#dc2626', halo: '#fee2e2', text: '#b91c1c' },
  ALERTA: { solid: '#f59e0b', halo: '#fef3c7', text: '#b45309' },
};
// Ícono tipo insignia: círculo sólido con halo suave; sin captura queda en gris claro, nunca como palomita.
const ConditionMark = ({ status }: { status: CondStatus }) => {
  const tone = CONDITION_MARK_STYLE[status];
  return (
    <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 4 }}>
      <div style={{ ...vcc, width: 30, height: 30, minWidth: 30, borderRadius: '50%', backgroundColor: tone ? tone.halo : '#f1f5f9' }}>
        <div style={{ ...vcc, width: 22, height: 22, minWidth: 22, borderRadius: '50%', backgroundColor: tone ? tone.solid : '#ffffff', border: tone ? 'none' : '1.5px solid #cbd5e1', color: tone ? '#ffffff' : '#94a3b8', fontSize: 13, fontWeight: 900, lineHeight: 1 }}>
          {status === 'CUMPLE' ? <MarkIcon kind="check" /> : status === 'INCUMPLE' ? <MarkIcon kind="cross" /> : status === 'ALERTA' ? '!' : '–'}
        </div>
      </div>
      <span style={{ fontSize: 7.5, fontWeight: 900, textTransform: 'uppercase', letterSpacing: '0.04em', color: tone ? tone.text : '#94a3b8', whiteSpace: 'nowrap' }}>{CONDITION_MARK_LABEL[status]}</span>
    </div>
  );
};

const STATUS_STYLE: Record<CondStatus, { bg: string; color: string; label: string }> = {
  PAUSADO: { bg: '#f1f5f9', color: '#64748b', label: 'SIN MONITOREO' },
  NO_APLICA: { bg: '#f1f5f9', color: '#64748b', label: 'NO APLICA' },
  SIN_DATO: { bg: '#f1f5f9', color: '#64748b', label: 'SIN DATO' },
  CUMPLE:   { bg: '#d1fae520', color: '#065f46', label: 'CUMPLE' },
  ALERTA:   { bg: '#fef9c320', color: '#92400e', label: 'ALERTA' },
  INCUMPLE: { bg: '#fee2e220', color: '#991b1b', label: 'INCUMPLE' },
};

function evaluateCovenant(cov: Covenant_DB, statements: FinancialStatement_DB[]): { value: number | null; status: CondStatus } {
  const result = evaluateCovenantAuto(cov, statements);
  return { value: result.value, status: result.status.toUpperCase() as CondStatus };
}

const TAPE_PLACEHOLDER = `Describe el estado de la cartera. Considera incluir:

• Estado general: calidad crediticia y nivel de riesgo respecto al período anterior
• Morosidad: evolución de la cartera vencida (>30, >60, >90 días) vs. límites contractuales
• Concentraciones: sectores, regiones o productos con mayor exposición
• Aforo: cumplimiento del mínimo requerido y tendencia
• Situaciones especiales: créditos en reestructura, litigio o monitoreo especial
• Perspectiva: expectativa para el siguiente período de reporte`;





interface ReportTemplate {
  name: string;
  blocks: ReportBlockConfig[];
}

const DEFAULT_BLOCKS: ReportBlockConfig[] = defaultReportBlocks();

const layoutKey = (clientId: string) => `finmonitor_report_layout_${clientId}`;
const layoutMigrationKey = (clientId: string) => `finmonitor_report_layout_v2_${clientId}`;
const templatesKey = (clientId: string) => `finmonitor_report_templates_${clientId}`;
const contractFooterKey = (clientId: string) => `finmonitor_report_show_contract_${clientId}`;
const selectedReportTransactionKey = (clientId: string) => `finmonitor_report_selected_transaction_${clientId}`;
type CovenantMeasurementFrequency = 'mensual' | 'trimestral' | 'semestral' | 'anual';
interface CovenantMeasurementConfig {
  frequency: CovenantMeasurementFrequency;
  startPeriod: string;
}
type CovenantMeasurementConfigMap = Record<string, CovenantMeasurementConfig>;
const covenantMeasurementKey = (clientId: string) => `finmonitor_covenant_measurement_${clientId}`;
const frequencyLabels: Record<CovenantMeasurementFrequency, string> = {
  mensual: 'Mensual',
  trimestral: 'Trimestral',
  semestral: 'Semestral',
  anual: 'Anual',
};


const normalizeReportTemplates = (saved: unknown): ReportTemplate[] => {
  if (!Array.isArray(saved)) return [];
  return saved
    .filter((template): template is { name: string; blocks: unknown } =>
      !!template && typeof template === 'object' && typeof (template as any).name === 'string')
    .map(template => ({
      name: template.name.trim() || 'Plantilla',
      blocks: normalizeReportBlocks(template.blocks),
    }));
};

const ClientReportView: React.FC<Props> = ({ client, statements, covenants, loanTapes, institutionalLiabilities = [], transactions = [], customFields = [], onCustomFieldsChange, onClientUpdate, onClose }) => {
  const reportRootRef = useRef<HTMLDivElement>(null);
  const [extrasReady, setExtrasReady] = useState(false);
  const [extrasFailed, setExtrasFailed] = useState<string[]>([]);
  const handleExtrasReady = React.useCallback((ready: boolean, failed: string[] = []) => { setExtrasReady(ready); setExtrasFailed(failed); }, []);
  const [includeDetails, setIncludeDetails] = useState(false);
  const page1Ref = useRef<HTMLDivElement>(null);
  const condRef = useRef<HTMLDivElement>(null);
  const elegibilidadRef = useRef<HTMLDivElement>(null);
  const liabilitiesRef = useRef<HTMLDivElement>(null);
  const fiscalBuroRef = useRef<HTMLDivElement>(null);
  const [dunReady, setDunReady] = useState(false);
  const [aforoReady, setAforoReady] = useState(false);
  const [isExporting, setIsExporting] = useState(false);
  const [editOpen, setEditOpen] = useState(true);
  const [reportMode, setReportMode] = useState<'inv' | 'interno'>('inv');
  const [showAforo, setShowAforo] = useState(true);
  const [showCovenants, setShowCovenants] = useState(true);
  const [showDocs, setShowDocs] = useState(true);
  const [showLoanTape, setShowLoanTape] = useState(true);
  const [blocks, setBlocks] = useState<ReportBlockConfig[]>(DEFAULT_BLOCKS);
  const [templateName, setTemplateName] = useState('Mi plantilla');
  const [savedTemplates, setSavedTemplates] = useState<ReportTemplate[]>([]);
  const [showContractFooter, setShowContractFooter] = useState(true);
  // El monto de capital siempre se captura, pero en el reporte solo sale si se activa.
  const [showCapitalAmounts, setShowCapitalAmounts] = useState(false);
  // Estados Financieros: análisis + gráficas, solo gráficas o solo análisis.
  const [financialView, setFinancialView] = useState<'ambos' | 'graficas' | 'analisis'>('ambos');
  const [selectedReportTransactionId, setSelectedReportTransactionId] = useState('');
  const [covenantMeasurementConfig, setCovenantMeasurementConfig] = useState<CovenantMeasurementConfigMap>({});
  const [reportSettingsLoaded, setReportSettingsLoaded] = useState(false);
  const [savedMonitoringPeriod, setSavedMonitoringPeriod] = useState('');
  // Periodo elegido a mano en esta sesión: manda aunque haya datos más nuevos.
  const [pickedMonitoringPeriod, setPickedMonitoringPeriod] = useState('');
  const commercialField = customFields.find(f => f.id === 'commercial_name' || f.label === 'Nombre comercial');
  const commercialName = commercialField?.value || client.name;

  // ── Comment state ────────────────────────────────────────────────────────────
  const [condStatuses, setCondStatuses] = useState<Record<string, CondStatus>>({});
  const [condComments, setCondComments] = useState<Record<string, string>>({});
  // Mes de la bitácora de donde sale cada estatus ('' = sin mes: anotación o estatus general).
  const [condMonths, setCondMonths] = useState<Record<string, string>>({});
  const [tapeComment, setTapeComment] = useState('');
  const [reportCommentsLoaded, setReportCommentsLoaded] = useState(false);
  const [commentError, setCommentError] = useState('');
  // Una lectura fallida o cancelada ya no deja el botón en "Preparando reporte..." para siempre:
  // se reintenta sola un par de veces y después se muestra el error con botón Reintentar.
  const [settingsError, setSettingsError] = useState('');
  const [reportLoadKey, setReportLoadKey] = useState(0);
  const retryReportLoad = () => setReportLoadKey(k => k + 1);
  const [contractCovenantKeys, setContractCovenantKeys] = useState<string[]>([]);
  // Pagos de capital: viven en las disposiciones de la transacción (fuente única; ver capitalPayments.ts).
  const [dispositionsMap, setDispositionsMap] = useState<DispositionMap>({});
  const [capitalDraft, setCapitalDraft] = useState<CapitalDraft | null>(null);
  const [capitalError, setCapitalError] = useState('');
  const [capitalSaving, setCapitalSaving] = useState(false);

  useEffect(() => {
    let alive = true;
    setDispositionsMap({});
    db.getClientSetting<DispositionMap>(client.id, transactionDispositionsKey(client.id), {})
      .then(value => { if (alive) setDispositionsMap(value || {}); })
      .catch(() => {});
    return () => { alive = false; };
  }, [client.id]);

  useEffect(() => {
    db.getClientSetting<boolean>(client.id, `finmonitor_report_show_capital_amounts_${client.id}`, false).then(v => setShowCapitalAmounts(v === true));
    db.getClientSetting<string>(client.id, `finmonitor_report_fin_view_${client.id}`, 'ambos').then(v => setFinancialView(v === 'graficas' || v === 'analisis' ? v : 'ambos'));
    db.getClientSetting<string[]>(client.id, `finmonitor_contract_covs_${client.id}`, []).then(setContractCovenantKeys);
    db.getClientSetting<CovenantMeasurementConfigMap>(client.id, covenantMeasurementKey(client.id), {}).then(setCovenantMeasurementConfig);
  }, [client.id]);

  const sortedStatements = useMemo(
    () => [...statements].sort((a, b) => a.periodDate.localeCompare(b.periodDate)),
    [statements]
  );
  const latest = sortedStatements.length > 0 ? sortedStatements[sortedStatements.length - 1] : null;
  const latestTape = useMemo(() => sortLoanTapesByPeriod<LoanTape_DB>(loanTapes)[0] || null, [loanTapes]);
  const legacyReportComment = sortLoanTapesByPeriod<LoanTape_DB>(loanTapes).find(tape => String(tape.extractedData?._reportComment || '').trim())?.extractedData?._reportComment || '';
  const tapeAnalysis: StructuredLoanTapeAnalysis | null = useMemo(() => storedAnalysisFor(latestTape, loanTapes), [latestTape, loanTapes]);
  const liabilitiesSummary = useMemo(() => buildLiabilitiesSummary(institutionalLiabilities), [institutionalLiabilities]);
  const liabilityInsights = useMemo(() => buildLiabilitiesInsights(institutionalLiabilities), [institutionalLiabilities]);
  const liabilityConcentration = useMemo(() => buildLenderConcentration(institutionalLiabilities), [institutionalLiabilities]);
  const liabilityMaturityLadder = useMemo(() => buildMaturityLadder(institutionalLiabilities), [institutionalLiabilities]);

  const transactionName = (transactionId?: string) => transactions.find(tx => tx.id === transactionId)?.name || '';
  const scopedFacilityName = (record: { transactionId?: string }) => facilityDisplayName(transactionName(record.transactionId), record);
  const activeReportTransactionId = selectedReportTransactionId || defaultReportTransactionId(transactions);
  const selectedReportTransaction = transactions.find(tx => tx.id === activeReportTransactionId);
  const reportMonitored = isClientMonitored(client) && !selectedReportTransaction?.monitoringPaused;
  const selectedContractLabel = selectedReportTransaction?.name || client.contractName || '—';
  const selectedCreditTypeLabel = selectedReportTransaction?.creditType || (client.creditType || []).join(', ') || 'N/A';
  const selectedCreditLineAmount = selectedReportTransaction?.originalAmount || client.totalCreditValue || 0;
  const selectedCurrency = selectedReportTransaction?.currency || client.currency || 'MXN';
  const canUseSelectedLegacyFallback = canUseLegacyFacilityFallback(activeReportTransactionId, transactions.length);
  // Meses con dato: estados financieros y cortes de loan tape (fecha del archivo, nunca la fecha de carga).
  const statementMonths = useMemo(() => sortedStatements.map(st => firstValidMonth(st.periodDate, st.period)), [sortedStatements]);
  const tapeMonths = useMemo(() => loanTapes.flatMap(tape => loanTapeFileDates(tape)), [loanTapes]);
  // Lo más nuevo manda: si llegó un tape de octubre y el último estado es de septiembre, el reporte abre en octubre.
  const latestPeriodKey = latestDataMonth(statementMonths, tapeMonths) || firstValidMonth(client.lastPeriod, client.reportDate);
  const monitoringPeriod = pickedMonitoringPeriod
    || [savedMonitoringPeriod, latestPeriodKey].filter(Boolean).sort().at(-1)
    || monthKey(new Date().toISOString());
  const aforoPeriodKeys = useMemo(() => monitoringWindow(monitoringPeriod), [monitoringPeriod]);
  const periodLabel = (period: string) => fmtDate(period);
  const covenantsForReport = useMemo(() => {
    const financial = financialCovenantsForFacility(covenants.filter(c => c.type === 'financial'), activeReportTransactionId || 'general');
    const scopedTypes = new Set(covenants.filter(c => c.transactionId === activeReportTransactionId).map(c => c.type));
    const obligations = covenants.filter(c => c.type !== 'financial' && (
      !activeReportTransactionId ? !c.transactionId : c.transactionId === activeReportTransactionId ||
      (!c.transactionId && !scopedTypes.has(c.type) && canUseSelectedLegacyFallback)
    ));
    return [...financial, ...obligations].map(c => ({ ...c, monitoringPaused: c.monitoringPaused || !reportMonitored }));
  }, [activeReportTransactionId, covenants, reportMonitored, canUseSelectedLegacyFallback]);
  const todayIso = new Date().toISOString().slice(0, 10);
  const reportDispositions = useMemo(() => (activeReportTransactionId ? dispositionsMap[activeReportTransactionId] || [] : []), [activeReportTransactionId, dispositionsMap]);
  const capitalFromTransaction = hasCapitalPayments(reportDispositions);
  const reportAmortizations = useMemo(() => facilityAmortizations(reportDispositions, todayIso), [reportDispositions, todayIso]);
  const reportDispositionsComplete = reportDispositions.length > 0 && reportDispositions.every(d => Number.isFinite(parseFinancialNumber(d.amount, Number.NaN)));
  const facilityBalance = selectedReportTransaction && reportDispositionsComplete ? facilityUsage(selectedReportTransaction, reportDispositions).outstanding : null;
  const canCaptureCapital = !!activeReportTransactionId && reportDispositions.length > 0;
  const facilityDefaultStats = capitalFromTransaction ? defaultStats(reportAmortizations, monthEndDate(monitoringPeriod)) : null;
  const paymentHistory = useMemo<ReportPaymentRow[]>(() => aforoPeriodKeys.map((month, index) => {
    const byMonth = (client.paymentHistory || []).filter(item => monthKey(item.month) === month);
    const existing = activeReportTransactionId
      ? byMonth.find(item => item.transactionId === activeReportTransactionId) || (canUseSelectedLegacyFallback ? byMonth.find(item => !item.transactionId) : undefined)
      : byMonth[0] || client.paymentHistory?.[index];
    const row: ReportPaymentRow = existing
      ? { ...existing, month }
      : { month, principalStatus: 'none' as const, interestStatus: 'none' as const, transactionId: activeReportTransactionId || undefined };
    // El capital de los meses con amortizaciones registradas en la transacción sale de ahí, no de la captura manual.
    const principal = capitalFromTransaction ? principalForMonth(reportAmortizations, month) : null;
    return principal
      ? { ...row, principalStatus: principal.principalStatus, principalAmount: principal.principalAmount.toFixed(2), principalDaysLate: principal.daysLate, capitalFromTransaction: true }
      : row;
  }), [activeReportTransactionId, aforoPeriodKeys, canUseSelectedLegacyFallback, client.paymentHistory, capitalFromTransaction, reportAmortizations]);
  const registeredAforo = aforoCovenantForFacility(covenants, client.id, activeReportTransactionId);
  const requiredAforo = registeredAforo ? resolveCovenantPeriod(registeredAforo, monitoringPeriod, monitoringPeriod).covenant.threshold : client.aforoRequerido;
  const aforoHistory = useMemo(() => aforoHistoryForMonths(client.aforoHistory || [], aforoPeriodKeys, activeReportTransactionId, canUseSelectedLegacyFallback, !!registeredAforo), [activeReportTransactionId, aforoPeriodKeys, canUseSelectedLegacyFallback, client.aforoHistory, registeredAforo]);
  const lastAforo = useMemo(() => lastReportedAforo((client.aforoHistory || []).filter(item => item.transactionId === activeReportTransactionId || (!item.transactionId && canUseSelectedLegacyFallback)), monitoringPeriod), [client.aforoHistory, activeReportTransactionId, canUseSelectedLegacyFallback, monitoringPeriod]);
  const allScopedAforoHistory = useMemo(() => (client.aforoHistory || []).filter(item => item.transactionId === activeReportTransactionId || (!item.transactionId && canUseSelectedLegacyFallback)), [client.aforoHistory, activeReportTransactionId, canUseSelectedLegacyFallback]);
  const reportPeriods = paymentHistory.map(p => p.month || '').filter(Boolean);
  const reportPeriod = monitoringPeriod || latest?.period || reportPeriods.at(-1) || '—';
  // Corte de los covenants: el último mes con estado financiero o loan tape hasta el periodo elegido.
  const covenantCutPeriod = useMemo(() => latestDataMonthUpTo(statementMonths, tapeMonths, monitoringPeriod), [statementMonths, tapeMonths, monitoringPeriod]);
  // El aforo no es un indicador financiero del reporte: va en su propia sección (cortes de la pestaña Aforo).
  const financialCovenantBase = useMemo(() => covenantsForReport.filter(c => c.type === 'financial' && c.formula !== 'aforo:facility'), [covenantsForReport]);
  const covenantTrendById = useMemo(() => {
    const trend = prioritizedLatestCovenantPerformance(financialCovenantBase, sortedStatements, contractCovenantKeys);
    return new Map(trend.map((row, index) => [row.covenantId, { ...row, index }]));
  }, [contractCovenantKeys, financialCovenantBase, sortedStatements]);
  const financialCovenants = useMemo(
    () => [...financialCovenantBase]
      .sort((a, b) => (covenantTrendById.get(a.id)?.index ?? 999) - (covenantTrendById.get(b.id)?.index ?? 999)),
    [covenantTrendById, financialCovenantBase]
  );
  const measurementFor = (covenantId: string): CovenantMeasurementConfig => covenantMeasurementConfig[covenantId] || { frequency: 'mensual', startPeriod: '' };
  // Las columnas arrancan en el último corte con dato (estado financiero o tape), aunque el reporte sea de un mes posterior.
  const covenantPeriodsForFrequency = (frequency: CovenantMeasurementFrequency) => reportMonitoringPeriods(covenantCutPeriod || monitoringPeriod, frequency);
  const covenantFrequencyGroups = useMemo(() => (['mensual', 'trimestral', 'semestral', 'anual'] as CovenantMeasurementFrequency[])
    .map(frequency => ({
      frequency,
      covenants: financialCovenants.filter(cov => measurementFor(cov.id).frequency === frequency),
      periods: covenantPeriodsForFrequency(frequency),
    }))
    .filter(group => group.covenants.length > 0), [covenantMeasurementConfig, financialCovenants, monitoringPeriod, covenantCutPeriod]);
  const statementByMonth = useMemo(() => new Map(
    sortedStatements.map(statement => [firstValidMonth(statement.periodDate, statement.period), statement])
  ), [sortedStatements]);
  const statementForMonth = (period: string) => statementByMonth.get(monthKey(period));
  const covenantEvaluationByPeriod = useMemo(() => {
    const evaluations = new Map<string, { value: number | null; status: CondStatus }>();
    covenantFrequencyGroups.forEach(group => {
      group.covenants.forEach(cov => {
        group.periods.forEach(period => {
          const statement = statementByMonth.get(monthKey(period));
          const result = reportCovenantEvaluation(cov, period, sortedStatements, allScopedAforoHistory);
          evaluations.set(`${cov.id}:${period}`, measurementFor(cov.id).startPeriod && period < measurementFor(cov.id).startPeriod ? { value: null, status: 'NO_APLICA' } : { value: result.value, status: result.status.toUpperCase() as CondStatus });
        });
      });
    });
    return evaluations;
  }, [covenantFrequencyGroups, statementByMonth, covenantMeasurementConfig, sortedStatements, allScopedAforoHistory]);
  // Solo las obligaciones de la facility del reporte (o las generales del cliente si la facility no tiene propias).
  const hacerCovenants = useMemo(() => covenantsForReport.filter(c => c.type === 'hacer').map(c => ({ ...c, monitoringPaused: c.monitoringPaused || !isClientMonitored(client) })), [covenantsForReport, client.status]);
  const noHacerCovenants = useMemo(() => covenantsForReport.filter(c => c.type === 'noHacer').map(c => ({ ...c, monitoringPaused: c.monitoringPaused || !isClientMonitored(client) })), [covenantsForReport, client.status]);
  const condCovenants = useMemo(() => [...hacerCovenants, ...noHacerCovenants], [hacerCovenants, noHacerCovenants]);

  const updateCommercialName = async (value: string) => {
    const next = [
      ...customFields.filter(f => f.id !== 'commercial_name' && f.label !== 'Nombre comercial'),
      { id: 'commercial_name', clientId: client.id, label: 'Nombre comercial', value, fieldType: 'text' as const },
    ];
    onCustomFieldsChange?.(next);
    await db.setCustomFields(client.id, next);
  };

  const updateShowContractFooter = async (value: boolean) => {
    setShowContractFooter(value);
    await db.setClientSetting(client.id, contractFooterKey(client.id), value);
  };

  const updateSelectedReportTransaction = async (transactionId: string) => {
    setSelectedReportTransactionId(transactionId);
    await db.setClientSetting(client.id, selectedReportTransactionKey(client.id), transactionId);
  };

  useEffect(() => {
    let cancelled = false;
    setReportSettingsLoaded(false);
    setSettingsError('');
    withReportRetry(() => Promise.all([
      db.getClientSetting<ReportBlockConfig[]>(client.id, layoutKey(client.id), DEFAULT_BLOCKS),
      db.getClientSetting<ReportTemplate[]>(client.id, templatesKey(client.id), []),
      db.getClientSetting<boolean>(client.id, contractFooterKey(client.id), true),
      db.getClientSetting<boolean>(client.id, layoutMigrationKey(client.id), false),
      db.getClientSetting<string>(client.id, selectedReportTransactionKey(client.id), ''),
      db.getClientSetting<string>(client.id, `finmonitor_report_period_${client.id}`, ''),
    ]), () => cancelled).then(([savedBlocks, templates, showFooter, migratedLayout, savedTransactionId, savedPeriod]) => {
      if (cancelled) return;
      const normalized = normalizeReportBlocks(savedBlocks);
      const recoveredBlocks = migratedLayout
        ? normalized
        : normalized.map(block => block.id === 'financialCovenants' ? { ...block, visible: true } : block);
      setBlocks(recoveredBlocks);
      setSavedTemplates(normalizeReportTemplates(templates));
      setShowContractFooter(showFooter !== false);
      const nextTransactionId = defaultReportTransactionId(transactions, savedTransactionId);
      setSelectedReportTransactionId(nextTransactionId);
      if (nextTransactionId !== savedTransactionId) {
        void db.setClientSetting(client.id, selectedReportTransactionKey(client.id), nextTransactionId);
      }
      setSavedMonitoringPeriod(firstValidMonth(savedPeriod));
      setPickedMonitoringPeriod('');
      setReportSettingsLoaded(true);
      if (!migratedLayout) {
        void db.setClientSetting(client.id, layoutMigrationKey(client.id), true);
        void db.setClientSetting(client.id, layoutKey(client.id), recoveredBlocks);
      }
    }).catch(() => { if (!cancelled) setSettingsError('No se pudo cargar la configuración del reporte.'); });
    return () => { cancelled = true; };
  }, [client.id, transactions, reportLoadKey]);

  useEffect(() => {
    if (!reportSettingsLoaded) return;
    void db.setClientSetting(client.id, layoutKey(client.id), blocks);
  }, [client.id, blocks, reportSettingsLoaded]);

  const orderedBlocks = [...blocks].sort((a, b) => a.order - b.order);
  const reportCanvasBlocks = orderedBlocks;
  const block = (id: ReportBlockId) => blocks.find(b => b.id === id) || DEFAULT_BLOCKS.find(b => b.id === id)!;
  const blockVisible = (id: ReportBlockId) => block(id).visible;
  const blockStyle = (id: ReportBlockId): React.CSSProperties => ({ order: block(id).order, display: blockVisible(id) ? undefined : 'none' });
  const toggleBlock = (id: ReportBlockId) => setBlocks(prev => prev.map(b => b.id === id ? { ...b, visible: !b.visible } : b));
  const moveBlock = (id: ReportBlockId, dir: -1 | 1) => {
    setBlocks(prev => {
      const sorted = [...prev].sort((a, b) => a.order - b.order);
      const idx = sorted.findIndex(b => b.id === id);
      const swapIdx = idx + dir;
      if (idx < 0 || swapIdx < 0 || swapIdx >= sorted.length) return prev;
      const next = [...sorted];
      const currentOrder = next[idx].order;
      next[idx] = { ...next[idx], order: next[swapIdx].order };
      next[swapIdx] = { ...next[swapIdx], order: currentOrder };
      return next;
    });
  };
  const saveTemplate = () => {
    const name = templateName.trim() || 'Plantilla';
    const next = [...savedTemplates.filter(t => t.name !== name), { name, blocks }];
    setSavedTemplates(next);
    void db.setClientSetting(client.id, templatesKey(client.id), next);
  };
  const applyTemplate = (name: string) => {
    const template = savedTemplates.find(t => t.name === name);
    if (template) setBlocks(template.blocks);
  };

  // Export only after saved comments and condition annotations are available.
  useEffect(() => {
    let active = true;
    setReportCommentsLoaded(false);
    setCommentError('');
    withReportRetry(() => Promise.all([
      db.getClientSetting<string>(client.id, `finmonitor_report_comment_${client.id}`, legacyReportComment),
      // Una sola consulta para todas las obligaciones (antes era una por obligación).
      condCovenants.length ? db.getAnnotationsForCovenants(condCovenants.map(cov => cov.id)) : Promise.resolve({} as Record<string, CovenantAnnotation[]>),
      loadComplianceLog(client.id),
    ]), () => !active).then(([comment, annotationsById, compliance]) => {
      if (!active) return;
      const records = condCovenants.map(cov => ({ id: cov.id, annotations: annotationsById[cov.id] || [] }));
      const comments: Record<string, string> = {};
      const statuses: Record<string, CondStatus> = {};
      const months: Record<string, string> = {};
      records.forEach(({ id, annotations }) => {
        // Estatus del mes del reporte; si no hay captura ese mes, el último mes capturado antes (se muestra cuál).
        const capturedMonth = Object.keys(compliance[id] || {}).filter(m => m <= monitoringPeriod).sort().at(-1);
        const monthly = capturedMonth ? compliance[id][capturedMonth] : undefined;
        if (monthly && capturedMonth) {
          statuses[id] = monthly.status === 'na' ? 'NO_APLICA' : monthly.status.toUpperCase() as CondStatus;
          comments[id] = monthly.reason || monthly.certificate || '';
          months[id] = capturedMonth;
          return;
        }
        const last = annotations.at(-1);
        const match = last?.text.match(/^STATUS:(CUMPLE|INCUMPLE|ALERTA|SIN_DATO|NO_APLICA)\|(.*)$/s);
        if (match) { statuses[id] = match[1] as CondStatus; comments[id] = match[2].trim(); }
        else if (last) comments[id] = last.text;
        if (!statuses[id]) {
          const general = condCovenants.find(c => c.id === id)?.complianceStatus;
          if (general === 'cumple' || general === 'incumple') statuses[id] = general.toUpperCase() as CondStatus;
        }
      });
      setCondMonths(months);
      setTapeComment(comment);
      setCondStatuses(statuses);
      setCondComments(comments);
      setReportCommentsLoaded(true);
    }).catch(() => { if (active) setCommentError('No se pudieron cargar los comentarios y el estatus de condiciones.'); });
    return () => { active = false; };
  }, [client.id, legacyReportComment, condCovenants, monitoringPeriod, reportLoadKey]);

  // Borradores editables desde el panel del reporte: comentario de la línea (client.opinion) y comentarios de documentos.
  // Bitácora de comentarios por línea y periodo (lineComments.ts): el del analista va al reporte; las notas internas no.
  const [lineComments, setLineComments] = useState<LineComment[]>([]);
  const [lineCommentsLoaded, setLineCommentsLoaded] = useState(false);
  const [analystDraft, setAnalystDraft] = useState('');
  const [internalDraft, setInternalDraft] = useState('');
  const [docDrafts, setDocDrafts] = useState(client.documentation || []);
  const [newDoc, setNewDoc] = useState({ name: '', date: '', periodicity: 'Mensual', isCompliant: true });
  useEffect(() => {
    let active = true;
    setLineCommentsLoaded(false);
    loadLineComments(client.id).then(list => { if (active) { setLineComments(list); setLineCommentsLoaded(true); } }).catch(() => { if (active) setLineCommentsLoaded(true); });
    return () => { active = false; };
  }, [client.id]);
  useEffect(() => { setDocDrafts(client.documentation || []); }, [client.id, client.documentation]);
  const commentAuthor = client.analystName || 'Analista';
  const persistLineComments = (next: LineComment[]) => { setLineComments(next); void saveLineComments(client.id, next); };
  const saveDocs = (next: typeof docDrafts) => { setDocDrafts(next); onClientUpdate({ documentation: next }); };

  const handleTapeCommentBlur = async (value: string) => {
    setTapeComment(value);
    await db.setClientSetting(client.id, `finmonitor_report_comment_${client.id}`, value);
  };

  // Save condition comment + status as annotation on blur
  const handleCondBlur = async (covId: string, value?: string) => {
    if (value !== undefined) setCondComments(prev => ({ ...prev, [covId]: value }));
    const status = condStatuses[covId] || 'SIN_DATO';
    const comment = value ?? condComments[covId] ?? '';
    if (!comment.trim()) return;
    await db.addAnnotation({
      covenantId: covId,
      userId: 'report',
      userName: client.analystName || 'Analista',
      text: `STATUS:${status}|${comment}`,
    });
  };

  const readImage = (file: File) => new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result as string);
    reader.onerror = reject;
    reader.readAsDataURL(file);
  });

  const handleLogoUpload = async (e: React.ChangeEvent<HTMLInputElement>, side: 'left' | 'right') => {
    const file = e.target.files?.[0];
    if (!file) return;
    const dataUrl = await readImage(file);
    onClientUpdate(side === 'left' ? { logoLeft: dataUrl } : { logoRight: dataUrl });
    e.target.value = '';
  };

  const downloadDataUrl = (dataUrl: string, filename: string) => {
    const a = document.createElement('a');
    a.href = dataUrl;
    a.download = filename;
    a.click();
  };

  const exportReportPNG = async () => {
    if (!page1Ref.current || !reportSettingsLoaded || !reportCommentsLoaded) return;
    const { default: html2canvas } = await import('html2canvas');
    const width = Math.max(page1Ref.current.scrollWidth, page1Ref.current.offsetWidth, 794);
    const height = Math.max(page1Ref.current.scrollHeight, page1Ref.current.offsetHeight, 1123);
    const canvas = await html2canvas(page1Ref.current, {
      scale: 2,
      useCORS: true,
      logging: false,
      backgroundColor: '#ffffff',
      imageTimeout: 0,
      width,
      height,
      windowWidth: width,
      windowHeight: height,
      scrollX: 0,
      scrollY: 0,
      onclone: d => sanitizeColors(d),
    });
    downloadDataUrl(canvas.toDataURL('image/png'), `Reporte_Monitoreo_${client.name}.png`);
  };

  const updateMonitoringPeriod = (period: string) => {
    const month = monthKey(period);
    setSavedMonitoringPeriod(month);
    setPickedMonitoringPeriod(month);
    void db.setClientSetting(client.id, `finmonitor_report_period_${client.id}`, month);
    onClientUpdate({ lastPeriod: month });
  };

  const updatePaymentPeriod = (month: string, updates: Partial<Client['paymentHistory'][number]>) => {
    const next = [...(client.paymentHistory || [])];
    const targetTransactionId = activeReportTransactionId || updates.transactionId || '';
    const idx = next.findIndex(item =>
      monthKey(item.month) === monthKey(month) &&
      ((targetTransactionId && item.transactionId === targetTransactionId) || (!targetTransactionId && !item.transactionId))
    );
    const base = idx >= 0 ? next[idx] : { month, principalStatus: 'none' as const, interestStatus: 'none' as const, transactionId: targetTransactionId || undefined };
    const value = {
      ...base,
      ...updates,
      month: updates.month || monthKey(month),
      transactionId: updates.transactionId !== undefined ? updates.transactionId : base.transactionId,
    };
    if (!value.transactionId) delete (value as any).transactionId;
    if (idx >= 0) next[idx] = value;
    else next.push(value);
    onClientUpdate({ paymentHistory: next });
  };

  // Guarda en la transacción (relee la llave para no pisar cambios hechos en otra vista) y recalcula lo que el
  // cliente guarda como resumen: saldo actual (si todas sus facilities tienen disposiciones completas) y atraso 12m.
  const saveCapitalChange = async (change: (list: FacilityDisposition[]) => FacilityDisposition[], months: string[]) => {
    const txId = activeReportTransactionId;
    if (!txId) throw new Error('Selecciona la facility del reporte.');
    const latestMap = await db.getClientSetting<DispositionMap>(client.id, transactionDispositionsKey(client.id), {}, { strict: true });
    const nextMap: DispositionMap = { ...(latestMap || {}), [txId]: change((latestMap || {})[txId] || []) };
    await db.setClientSetting(client.id, transactionDispositionsKey(client.id), nextMap);
    setDispositionsMap(nextMap);

    const updates: Partial<Client> = {};
    // La captura manual de capital de esos meses queda reemplazada por la transacción.
    const touched = new Set(months.map(m => monthKey(m)));
    const history = client.paymentHistory || [];
    if (history.some(r => r.transactionId === txId && touched.has(monthKey(r.month)) && (r.principalStatus !== 'none' || r.principalAmount))) {
      updates.paymentHistory = history.map(r => r.transactionId === txId && touched.has(monthKey(r.month))
        ? (({ principalAmount: _drop, ...rest }) => ({ ...rest, principalStatus: 'none' as const }))(r)
        : r);
    }
    const lines = transactions.map(tx => ({ tx, list: nextMap[tx.id] || [] }));
    const complete = lines.length > 0 && lines.every(({ list }) => list.length > 0 && list.every(d => Number.isFinite(parseFinancialNumber(d.amount, Number.NaN))));
    const oneCurrency = new Set(transactions.map(tx => tx.currency || client.currency)).size === 1;
    if (complete && oneCurrency) updates.currentDue = Math.round(lines.reduce((sum, { tx, list }) => sum + facilityUsage(tx, list).outstanding, 0) * 100) / 100;
    const allAmortizations = lines.flatMap(({ list }) => facilityAmortizations(list, todayIso));
    if (lines.some(({ list }) => hasCapitalPayments(list))) {
      const stats = defaultStats(allAmortizations, todayIso);
      updates.defaultFrequency12m = stats.count;
      updates.maxDefaultDays = stats.maxDays;
      updates.maxDefaultAmount = stats.maxAmount;
    }
    if (Object.keys(updates).length) onClientUpdate(updates);
  };

  const openCapitalDraft = (month: string, amortization?: Amortization) => {
    setCapitalError('');
    if (amortization) {
      const single = amortization.parts.length === 1 ? amortization.parts[0].dispositionId : '';
      setCapitalDraft({ month, key: amortization.key, dispositionId: single, amount: amortization.amount.toFixed(2), dueDate: amortization.dueDate, paidAt: amortization.paidAt || '', notes: amortization.notes });
    } else {
      setCapitalDraft({ month, dispositionId: '', amount: '', dueDate: monthEndDate(month), paidAt: '', notes: '' });
    }
  };

  const submitCapitalDraft = async () => {
    if (!capitalDraft) return;
    setCapitalSaving(true); setCapitalError('');
    try {
      const draft = capitalDraft;
      const amount = parseFinancialNumber(draft.amount, Number.NaN);
      // Valida antes de escribir; la escritura vuelve a aplicar el cambio sobre lo más reciente.
      upsertAmortization(reportDispositions, { dueDate: draft.dueDate, amount, paidAt: draft.paidAt || undefined, dispositionId: draft.dispositionId || undefined }, draft.key);
      await saveCapitalChange(list => upsertAmortization(list, {
        dueDate: draft.dueDate, amount, paidAt: draft.paidAt || undefined, dispositionId: draft.dispositionId || undefined, source: 'reporte', notes: draft.notes,
      }, draft.key), [draft.month, draft.dueDate]);
      setCapitalDraft(null);
    } catch (e: any) {
      setCapitalError(e?.message || String(e));
    } finally {
      setCapitalSaving(false);
    }
  };

  const deleteAmortization = async (amortization: Amortization) => {
    if (!window.confirm(`¿Quitar la amortización exigible el ${fmtDay(amortization.dueDate)} por ${fmtCents(amortization.amount)}? El saldo de la facility se recalcula.`)) return;
    setCapitalError('');
    try { await saveCapitalChange(list => removeAmortization(list, amortization.key), [amortization.dueDate]); }
    catch (e: any) { setCapitalError(e?.message || String(e)); }
  };

  const updateAforoPeriod = (month: string, updates: Partial<Client['aforoHistory'][number]>) => {
    updates = { ...updates, evaluated: undefined };
    const next = [...(client.aforoHistory || [])];
    const targetTransactionId = activeReportTransactionId || updates.transactionId || '';
    const idx = next.findIndex(item =>
      monthKey(item.month) === monthKey(month) &&
      ((targetTransactionId && item.transactionId === targetTransactionId) || (!targetTransactionId && !item.transactionId))
    );
    const fallback = targetTransactionId && canUseSelectedLegacyFallback
      ? next.find(item => monthKey(item.month) === monthKey(month) && !item.transactionId)
      : undefined;
    const base = idx >= 0
      ? next[idx]
      : { ...(fallback || { month, value: '', status: 'warning' as const }), transactionId: targetTransactionId || undefined };
    const value = {
      ...base,
      ...updates,
      month: updates.month || monthKey(month),
      transactionId: updates.transactionId !== undefined ? updates.transactionId : base.transactionId,
    };
    if (!value.transactionId) delete (value as any).transactionId;
    if (idx >= 0) next[idx] = value;
    else next.push(value);
    onClientUpdate({ aforoHistory: next });
  };

  const addReportPeriod = () => {
    const month = addMonths(monitoringPeriod, 1);
    onClientUpdate({
      paymentHistory: [...(client.paymentHistory || []), { month, principalStatus: 'none', interestStatus: 'none', transactionId: activeReportTransactionId || undefined }],
      aforoHistory: registeredAforo ? [...(client.aforoHistory || []), { month, value: '', status: 'warning', transactionId: activeReportTransactionId || undefined }] : client.aforoHistory || [],
      lastPeriod: month,
    });
  };

  // El comentario completo puede ser muy largo: la portada lleva un resumen y el texto íntegro va en su propia sección.
  // Comentario del analista de la línea y el periodo del reporte; sin bitácora aún, se respeta la opinión histórica del cliente.
  const currentAnalystComment = analystCommentFor(lineComments, activeReportTransactionId || '', monitoringPeriod);
  // (La exportación espera a que cargue la bitácora, así que el PDF nunca sale con la opinión si ya hay comentarios.)
  const legacyOpinion = lineComments.length === 0 ? (client.opinion || '').trim() : '';
  const reportComment = useMemo(() => {
    const analyst = (currentAnalystComment?.text || legacyOpinion).trim();
    const cartera = tapeComment.trim();
    return { analyst, cartera, full: [analyst, cartera].filter(Boolean).join('\n\n') };
  }, [currentAnalystComment, legacyOpinion, tapeComment]);
  useEffect(() => { setAnalystDraft(currentAnalystComment?.text ?? legacyOpinion); }, [currentAnalystComment?.id, currentAnalystComment?.text, legacyOpinion, activeReportTransactionId, monitoringPeriod]);
  const saveAnalystComment = (text: string) => {
    if (text === (currentAnalystComment?.text ?? legacyOpinion)) return;
    persistLineComments(upsertAnalystComment(lineComments, { transactionId: activeReportTransactionId || '', period: monitoringPeriod, text, author: commentAuthor }));
  };
  const lineHistory = sortLineComments(lineComments.filter(c => (c.transactionId || '') === (activeReportTransactionId || '')));

  // Motivo por el que todavía no se puede exportar; se muestra junto al botón en vez de ignorar el clic.
  const exportBlocker = settingsError || commentError
    || (!reportSettingsLoaded ? 'Cargando la configuración del reporte…'
      : !reportCommentsLoaded || !lineCommentsLoaded ? 'Cargando comentarios y estatus de condiciones…'
        : !extrasReady ? 'Cargando secciones adicionales…'
          : blockVisible('dun') && !dunReady ? 'Cargando la conciliación DUN / Buró…'
          : blockVisible('aforo') && !aforoReady ? 'Cargando el aforo…'
            : '');
  const [exportMessage, setExportMessage] = useState<{ tone: 'error' | 'ok'; text: string } | null>(null);
  // Enlace al último PDF: si el navegador bloquea la descarga automática, el usuario lo baja con un clic.
  const [pdfLink, setPdfLink] = useState<{ url: string; filename: string } | null>(null);
  useEffect(() => () => { if (pdfLink) URL.revokeObjectURL(pdfLink.url); }, [pdfLink]);

  const exportPDF = async () => {
    if (isExporting) return;
    if (exportBlocker) { setExportMessage({ tone: 'error', text: `Aún no se puede exportar: ${exportBlocker}` }); return; }
    setIsExporting(true);
    setExportMessage(null);
    try {
      const { exportReportPdf } = await import('../../lib/reportPdf');
      const pages = [
        ...(page1Ref.current ? [page1Ref.current] : []),
        ...(Array.from(reportRootRef.current?.querySelectorAll('.pdf-page[data-report-block]') || []) as HTMLElement[])
          .filter(page => page !== page1Ref.current)
          .sort((a, b) => block(a.dataset.reportBlock as ReportBlockId).order - block(b.dataset.reportBlock as ReportBlockId).order),
      ];
      const now = new Date();
      const ds = `${now.getFullYear()}${String(now.getMonth() + 1).padStart(2, '0')}${String(now.getDate()).padStart(2, '0')}`;
      const safeName = (client.name || 'Cliente').replace(/[\\/:*?"<>|]+/g, ' ').trim();
      const filename = `${ds} - Axcess Brief - ${safeName}.pdf`;
      const { pageCount, blob } = await exportReportPdf({
        pages,
        filename,
        output: 'blob',
        footerLeft: `Axcess Brief · ${commercialName} · Periodo ${periodLabel(reportPeriod)}`,
        signature: [
          { label: 'Analista responsable', value: client.analystName || 'No asignado', accent: true },
          { label: 'Fecha de reporte', value: fmtDate(client.reportDate) },
          ...(showContractFooter ? [{ label: 'Contrato', value: selectedContractLabel }] : []),
        ],
        title: `Axcess Brief · ${commercialName} · ${periodLabel(reportPeriod)}`,
      });
      if (!blob) throw new Error('El generador no devolvió el archivo.');
      const url = URL.createObjectURL(blob);
      setPdfLink({ url, filename });
      const anchor = document.createElement('a');
      anchor.href = url;
      anchor.download = filename;
      document.body.appendChild(anchor);
      anchor.click();
      anchor.remove();
      setExportMessage({ tone: 'ok', text: `PDF generado (${pageCount} ${pageCount === 1 ? 'página' : 'páginas'}, ${(blob.size / 1048576).toFixed(2)} MB). Si no se descargó solo, usa el enlace:` });
    } catch (err) {
      console.error('PDF export error:', err);
      setExportMessage({ tone: 'error', text: `No se pudo generar el PDF: ${err instanceof Error ? err.message : String(err)}` });
    } finally {
      setIsExporting(false);
    }
  };

  const exportExcel = async () => {
    if (!reportSettingsLoaded || !reportCommentsLoaded || !extrasReady) return;
    try {
    const XLSX = await import('xlsx');
    const wb = XLSX.utils.book_new();
    type FormulaCell = { __formula: string; __resultType?: 'n' | 's' | 'b' };
    const fcell = (formula: string, resultType: FormulaCell['__resultType'] = 'n'): FormulaCell => ({
      __formula: formula.replace(/^=/, ''),
      __resultType: resultType,
    });
    const sheetFromRows = (rows: any[][]) => {
      const formulas: Array<{ r: number; c: number; formula: string; resultType: FormulaCell['__resultType'] }> = [];
      const plainRows = rows.map((row, r) => row.map((cell, c) => {
        if (cell && typeof cell === 'object' && '__formula' in cell) {
          formulas.push({ r, c, formula: cell.__formula, resultType: cell.__resultType });
          return null;
        }
        return cell;
      }));
      const ws = XLSX.utils.aoa_to_sheet(plainRows);
      formulas.forEach(({ r, c, formula, resultType }) => {
        const ref = XLSX.utils.encode_cell({ r, c });
        ws[ref] = { t: resultType || 'n', f: formula };
      });
      return ws;
    };
    const safeClientName = (client.name || 'Cliente')
      .replace(/[\\/:*?"<>|]+/g, ' ')
      .replace(/\s+/g, ' ')
      .trim() || 'Cliente';

    const resumen = [
      ['Cliente', client.name],
      ['RFC', client.taxId],
      ['Industria', client.industry],
      ...(showContractFooter ? [['Contrato', selectedContractLabel]] : []),
      ['Periodo de monitoreo', periodLabel(reportPeriod)],
      ['Analista', client.analystName || ''],
      ['Fecha reporte', client.reportDate || ''],
      ['Linea credito', fmtMoney(selectedCreditLineAmount, selectedCurrency)],
      ['Moneda', selectedCurrency],
    ];
    XLSX.utils.book_append_sheet(wb, sheetFromRows(resumen), 'Resumen');

    if (aforoHistory.length > 0) {
      const rows: (string | number)[][] = [
        ['Aforo requerido', ...aforoHistory.map(() => fmtAforoValue(requiredAforo || ''))],
        ['Aforo observado', ...aforoHistory.map(a => fmtAforoValue(a.value))],
        ['Estado', ...aforoHistory.map(a => aforoMissingAsBreach(a) ? 'Sin dato · incumple' : hasEvaluatedAforo(a) ? (reportMode === 'interno' ? a.status : investorAforoMark(a, requiredAforo)) : 'Sin dato')],
        ['Facility', ...aforoHistory.map(a => scopedFacilityName(a))],
      ];
      XLSX.utils.book_append_sheet(wb, sheetFromRows(rows), 'Aforo');
    }

    if (paymentHistory.length > 0) {
      const rows: (string | number)[][] = [
        ['Concepto', ...paymentHistory.map(item => periodLabel(item.month))],
        ['Capital estado', ...paymentHistory.map(item => item.principalStatus)],
        ['Capital monto', ...paymentHistory.map(item => item.principalAmount ? fmtMoney(item.principalAmount, client.currency || 'MXN') : '')],
        ['Capital días de atraso', ...paymentHistory.map(item => item.capitalFromTransaction ? item.principalDaysLate || 0 : '')],
        ['Intereses estado', ...paymentHistory.map(item => item.interestStatus)],
        ['Intereses monto', ...paymentHistory.map(item => item.interestAmount ? fmtMoney(item.interestAmount, client.currency || 'MXN') : '')],
        ['Facility', ...paymentHistory.map(item => scopedFacilityName(item))],
      ];
      XLSX.utils.book_append_sheet(wb, sheetFromRows(rows), 'Cobranza');
    }

    if (sortedStatements.length > 0) {
      const periods = sortedStatements.map(s => s.period);
      const xlCol = (n: number) => {
        let s = '';
        while (n > 0) {
          const m = (n - 1) % 26;
          s = String.fromCharCode(65 + m) + s;
          n = Math.floor((n - 1) / 26);
        }
        return s;
      };
      const keys: string[] = [];
      const seen = new Set<string>();
      sortedStatements.forEach(statement => {
        statement.rawLineItems.forEach(item => {
          const key = `${item.statementType || 'otro'}||${item.name}`;
          if (!seen.has(key)) {
            seen.add(key);
            keys.push(key);
          }
        });
      });
      const rows = [['Estado financiero', 'Cuenta contable', ...periods]];
      const labels: Record<string, string> = {
        balance_general: 'Balance General',
        estado_resultados: 'Estado de Resultados',
        flujo_efectivo: 'Flujo de Efectivo',
        otro: 'Otro',
      };
      keys.forEach(key => {
        const [statementType, name] = key.split('||');
        rows.push([labels[statementType] || statementType, name, ...sortedStatements.map(statement => statement.rawLineItems.find(item => `${item.statementType || 'otro'}||${item.name}` === key)?.value ?? '')]);
      });
      XLSX.utils.book_append_sheet(wb, sheetFromRows(rows), 'Datos Fuente');

      const erAccounts: string[] = [];
      const erSeen = new Set<string>();
      sortedStatements.forEach(statement => {
        statement.rawLineItems.forEach(item => {
          if ((item.statementType || 'balance_general') !== 'estado_resultados') return;
          if (erSeen.has(item.name)) return;
          erSeen.add(item.name);
          erAccounts.push(item.name);
        });
      });
      if (erAccounts.length > 0) {
        const erKey = (value: string) => value.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9]+/g, '');
        const erRowByKey = new Map<string, number>();
        erAccounts.forEach((account, index) => erRowByKey.set(erKey(account), 5 + index));
        const findErRow = (...patterns: RegExp[]) => {
          for (const [key, row] of erRowByKey.entries()) {
            if (patterns.some(pattern => pattern.test(key))) return row;
          }
          return null;
        };
        const erRowsByRole = {
          comisionesCobradas: findErRow(/comision.*cobrad|comisionescobradas/),
          comisionesPagadas: findErRow(/comision.*pagad|comisionespagadas/),
          pagadasVsCobradas: findErRow(/pagadas.*cobradas|pagadasvscobradas/),
          resultadoServicios: findErRow(/resultadoporservicio|resultado.*servicio/),
          ingresosIntereses: findErRow(/ingresos?.*interes|ingresosporintereses/),
          valuacion: findErRow(/valuacion|valorrazonable/),
          gastosIntereses: findErRow(/gastos?.*interes|gastosporintereses/),
          margenFinanciero: findErRow(/margenfinanciero/),
          otrosIngresos: findErRow(/otrosingresos|egresos.*operacion|operacion/),
          gastosAdmin: findErRow(/gastos.*administracion|administracion.*promocion/),
          impuestos: findErRow(/impuestos?.*utilidad|diferido/),
          resultadoNeto: findErRow(/resultadoneto|utilidadneta|perdidaneta/),
        };
        const baseErRow = erRowsByRole.comisionesCobradas || erRowsByRole.ingresosIntereses || 5;
        const erValueColForPeriod = (periodIndex: number) => xlCol(5 + periodIndex * 2);
        const erFormulaFor = (account: string, col: string, sourceRow: number, periodIndex: number) => {
          const row = erRowByKey.get(erKey(account));
          if (row === erRowsByRole.pagadasVsCobradas && erRowsByRole.comisionesPagadas && erRowsByRole.comisionesCobradas) {
            return `IFERROR(-${col}${erRowsByRole.comisionesPagadas}/${col}${erRowsByRole.comisionesCobradas},"")`;
          }
          if (row === erRowsByRole.resultadoServicios && erRowsByRole.comisionesCobradas && erRowsByRole.comisionesPagadas) {
            return `SUM(${col}${erRowsByRole.comisionesCobradas}:${col}${erRowsByRole.comisionesPagadas})`;
          }
          if (row === erRowsByRole.margenFinanciero && erRowsByRole.resultadoServicios && erRowsByRole.ingresosIntereses && erRowsByRole.valuacion && erRowsByRole.gastosIntereses) {
            return `SUM(${col}${erRowsByRole.resultadoServicios},${col}${erRowsByRole.ingresosIntereses}:${col}${erRowsByRole.gastosIntereses})`;
          }
          if (row === erRowsByRole.resultadoNeto && erRowsByRole.margenFinanciero && erRowsByRole.otrosIngresos && erRowsByRole.gastosAdmin && erRowsByRole.impuestos) {
            return `SUM(${col}${erRowsByRole.margenFinanciero},${col}${erRowsByRole.otrosIngresos}:${col}${erRowsByRole.impuestos})`;
          }
          return `'Datos Fuente'!${xlCol(3 + periodIndex)}${sourceRow}`;
        };
        const erRows: any[][] = [
          ['Estado de Resultados'],
          ['Cuentas en vertical, periodos en horizontal. Valor, % vertical, Δ y Δ% usan fórmulas con referencias directas de celda.'],
          [],
          [
            'Cuenta',
            'Sección',
            'Fuente',
            'Fórmula Excel visible',
            ...periods.flatMap(period => [period, `% Vertical ${period}`]),
            ...periods.slice(1).flatMap(period => [`Δ ${period}`, `Δ% ${period}`]),
          ],
        ];
        erAccounts.forEach((account, index) => {
          const sourceRow = keys.findIndex(key => key === `estado_resultados||${account}`) + 2;
          const currentRow = erRows.length + 1;
          const firstValueCol = erValueColForPeriod(0);
          const firstFormula = erFormulaFor(account, firstValueCol, sourceRow, 0);
          const valuesAndVertical = periods.flatMap((_, periodIndex) => {
            const valueCol = erValueColForPeriod(periodIndex);
            const valueFormula = erFormulaFor(account, valueCol, sourceRow, periodIndex);
            const verticalFormula = `IFERROR(${valueCol}${currentRow}/${valueCol}$${baseErRow},"")`;
            return [fcell(valueFormula), fcell(verticalFormula)];
          });
          const horizontal = periods.slice(1).flatMap((_, periodIndex) => {
            const prevValueCol = erValueColForPeriod(periodIndex);
            const valueCol = erValueColForPeriod(periodIndex + 1);
            return [
              fcell(`IFERROR(${valueCol}${currentRow}-${prevValueCol}${currentRow},"")`),
              fcell(`IFERROR((${valueCol}${currentRow}-${prevValueCol}${currentRow})/ABS(${prevValueCol}${currentRow}),"")`),
            ];
          });
          erRows.push([
            account,
            'Estado de Resultados',
            `Datos Fuente fila ${sourceRow}`,
            `=${firstFormula}`,
            ...valuesAndVertical,
            ...horizontal,
          ]);
        });
        const totalRow = erRows.length + 1;
        const totalValuesAndVertical = periods.flatMap((_, periodIndex) => {
          const valueCol = erValueColForPeriod(periodIndex);
          return [
            fcell(`SUM(${valueCol}5:${valueCol}${totalRow - 1})`),
            fcell(`IFERROR(${valueCol}${totalRow}/${valueCol}$${baseErRow},"")`),
          ];
        });
        const totalHorizontal = periods.slice(1).flatMap((_, periodIndex) => {
          const prevValueCol = erValueColForPeriod(periodIndex);
          const valueCol = erValueColForPeriod(periodIndex + 1);
          return [
            fcell(`IFERROR(${valueCol}${totalRow}-${prevValueCol}${totalRow},"")`),
            fcell(`IFERROR((${valueCol}${totalRow}-${prevValueCol}${totalRow})/ABS(${prevValueCol}${totalRow}),"")`),
          ];
        });
        erRows.push([
          'TOTAL / CHECK ER',
          'Check',
          'Suma de cuentas visibles',
          '=SUM(cuentas del ER por periodo)',
          ...totalValuesAndVertical,
          ...totalHorizontal,
        ]);
        erRows.push([
          'Fórmula visible del check',
          'Auditoría',
          'Texto',
          '=SUM(filas superiores)',
          ...periods.flatMap((_, periodIndex) => {
            const valueCol = erValueColForPeriod(periodIndex);
            return [
              `=SUM(${valueCol}5:${valueCol}${totalRow - 1})`,
              `=IFERROR(${valueCol}${totalRow}/${valueCol}$${baseErRow},"")`,
            ];
          }),
          ...periods.slice(1).flatMap((_, periodIndex) => {
            const prevValueCol = erValueColForPeriod(periodIndex);
            const valueCol = erValueColForPeriod(periodIndex + 1);
            return [
              `=${valueCol}${totalRow}-${prevValueCol}${totalRow}`,
              `=(${valueCol}${totalRow}-${prevValueCol}${totalRow})/ABS(${prevValueCol}${totalRow})`,
            ];
          }),
        ]);
        XLSX.utils.book_append_sheet(wb, sheetFromRows(erRows), 'Estado de Resultados');
      }
    }

    if (financialCovenants.length > 0) {
      const rows: (string | number)[][] = [];
      covenantFrequencyGroups.forEach(group => {
        if (rows.length > 0) rows.push([]);
        rows.push([frequencyLabels[group.frequency]]);
        rows.push(['Indicador', 'Facility', 'Requerido', ...group.periods.map(periodLabel)]);
        group.covenants.forEach(cov => {
          rows.push([
            cov.name,
            scopedFacilityName(cov),
            formatCovenantRequirementAt(cov, covenantCutPeriod || monitoringPeriod),
            ...group.periods.map(period => {
              const statement = statementForMonth(period);
              if (!statement) return 'NA';
              const result = covenantEvaluationByPeriod.get(`${cov.id}:${period}`) || evaluateCovenant(cov, [statement]);
              return fmtCovenantValue(cov, result.value);
            }),
          ]);
        });
      });
      XLSX.utils.book_append_sheet(wb, sheetFromRows(rows), 'Indicadores');

      const xlCol = (n: number) => {
        let s = '';
        while (n > 0) {
          const m = (n - 1) % 26;
          s = String.fromCharCode(65 + m) + s;
          n = Math.floor((n - 1) / 26);
        }
        return s;
      };
      const opLabel = (op: Covenant_DB['operator']) =>
        op === 'gt' ? '>' : op === 'gte' ? '>=' : op === 'lt' ? '<' : op === 'lte' ? '<=' : '';
      const isMin = (op: Covenant_DB['operator']) => op === 'gt' || op === 'gte';
      const compareFormula = (actual: string, limit: string, op: Covenant_DB['operator']) => {
        const cmp =
          op === 'gt' ? `${actual}>${limit}` :
          op === 'gte' ? `${actual}>=${limit}` :
          op === 'lt' ? `${actual}<${limit}` :
          op === 'lte' ? `${actual}<=${limit}` :
          'TRUE';
        return `IF(OR(NOT(ISNUMBER(${actual})),NOT(ISNUMBER(${limit}))),"",IF(${cmp},"CUMPLE","INCUMPLE"))`;
      };
      const cushionFormula = (actual: string, limit: string, op: Covenant_DB['operator']) => {
        const calc = isMin(op) ? `${actual}-${limit}` : `${limit}-${actual}`;
        return `IF(OR(NOT(ISNUMBER(${actual})),NOT(ISNUMBER(${limit}))),"",${calc})`;
      };

      const allPeriods = covenantFrequencyGroups.flatMap(group => group.periods);
      const sourceRows: any[][] = [['Key', 'Covenant', 'Facility', 'Linea', 'Frecuencia', ...allPeriods.map(periodLabel)]];
      const metricRows: Record<string, number> = {};
      const metricDefs: Array<[string, string]> = [
        ['revenue', 'Ingresos'],
        ['interestIncome', 'Ingresos por intereses'],
        ['feeIncome', 'Ingresos por comisiones'],
        ['coreBusinessIncome', 'Ingresos core del negocio'],
        ['adjustedFinancialMargin', 'Margen financiero ajustado'],
        ['adjustedOperatingIncome', 'Utilidad operativa ajustada'],
        ['adminSellingOperatingExpenses', 'Gastos adm., venta y operación'],
        ['ebitda', 'EBITDA'],
        ['interestExpense', 'Gasto financiero'],
        ['netIncome', 'Utilidad neta'],
        ['currentAssets', 'Activo corriente'],
        ['currentLiabilities', 'Pasivo corriente'],
        ['totalDebt', 'Deuda total'],
        ['banksFundsShortTerm', 'Bancos y fondos CP'],
        ['banksFundsLongTerm', 'Bancos y fondos LP'],
        ['totalLiabilities', 'Total pasivo'],
        ['totalAssets', 'Total activo'],
        ['equity', 'Capital contable'],
        ['cash', 'Bancos / efectivo'],
        ['availableInvestments', 'Inversiones disponibles no comprometidas'],
        ['loanPortfolio', 'Cartera de crédito'],
        ['netPortfolio', 'Cartera neta'],
        ['managedPortfolio', 'Cartera administrada'],
        ['pastDuePortfolio', 'Cartera vencida'],
        ['loanLossReserves', 'Estimación preventiva'],
        ['productiveAssets', 'Activos productivos'],
      ];
      metricDefs.forEach(([key, label]) => {
        metricRows[key] = sourceRows.length + 1;
        sourceRows.push([
          key,
          label,
          'Métrica base',
          'Dato fuente normalizado',
          '',
          ...allPeriods.map(period => {
            const statement = statementForMonth(period);
            return statement ? getMetric(statement, key) ?? '' : '';
          }),
        ]);
      });
      const metricRef = (key: string, col: string) => {
        const row = metricRows[key];
        return row ? `'Cov Datos'!${col}${row}` : '0';
      };
      const covenantFormulaWithRefs = (formula: string, col: string, fallbackCell: string) => {
        const f = (formula || '').trim();
        if (f.startsWith('ratio:')) {
          const [num, den] = f.slice('ratio:'.length).split('/');
          return num && den ? `IFERROR(${metricRef(num, col)}/${metricRef(den, col)},"")` : fallbackCell;
        }
        if (f.startsWith('expr:')) {
          try {
            const tokens = JSON.parse(f.slice('expr:'.length)) as string[];
            const body = tokens.map(token => {
              if (token.startsWith('ref:')) return metricRef(token.slice(4), col);
              if (token.startsWith('num:')) return token.slice(4);
              return token;
            }).join('');
            return `IFERROR(${body},"")`;
          } catch {
            return fallbackCell;
          }
        }
        const low = f.toLowerCase();
        if (low.includes('deuda') && low.includes('ebitda')) return `IFERROR(${metricRef('totalDebt', col)}/${metricRef('ebitda', col)},"")`;
        if (low.includes('dscr') || (low.includes('ebitda') && low.includes('interes'))) return `IFERROR(${metricRef('ebitda', col)}/${metricRef('interestExpense', col)},"")`;
        if (low.includes('corriente')) return `IFERROR(${metricRef('currentAssets', col)}/${metricRef('currentLiabilities', col)},"")`;
        if (low.includes('liquidez inmediata')) return `IFERROR((${metricRef('cash', col)}+${metricRef('availableInvestments', col)})/${metricRef('currentLiabilities', col)},"")`;
        if (low.includes('roa')) return `IFERROR(${metricRef('netIncome', col)}/${metricRef('totalAssets', col)},"")`;
        if (low.includes('roe')) return `IFERROR(${metricRef('netIncome', col)}/${metricRef('equity', col)},"")`;
        if (low.includes('apalanc')) return `IFERROR((${metricRef('banksFundsShortTerm', col)}+${metricRef('banksFundsLongTerm', col)})/${metricRef('totalAssets', col)},"")`;
        if (low.includes('equity') || low.includes('capital')) return `IFERROR(${metricRef('totalDebt', col)}/${metricRef('equity', col)},"")`;
        return fallbackCell;
      };
      const calcRows: any[][] = [
        ['Covenants Calculados'],
        ['Cada covenant muestra Real, Límite, Holgura y Cumple. Las celdas de periodos son fórmulas auditables.'],
        [],
        ['Covenant', 'Facility', 'Linea', 'Formula / criterio', 'Fuente', ...allPeriods.map(periodLabel)],
      ];
      let sourceRowNumber = sourceRows.length + 1;

      covenantFrequencyGroups.forEach(group => {
        calcRows.push([]);
        calcRows.push([frequencyLabels[group.frequency]]);
        group.covenants.forEach(cov => {
          const periods = allPeriods;
          const groupPeriodSet = new Set(group.periods);
          const actualSourceRow = sourceRowNumber;
          const limitSourceRow = sourceRowNumber + 1;
          const threshold = resolveCovenantThreshold(cov) ?? Number.NaN;
          const facility = scopedFacilityName(cov);
          const values = periods.map(period => {
            if (!groupPeriodSet.has(period)) return '';
            const statement = statementForMonth(period);
            if (!statement) return '';
            const result = evaluateCovenant(cov, [statement]);
            return result.value ?? '';
          });
          const limits = periods.map(period => groupPeriodSet.has(period) && Number.isFinite(threshold) ? threshold : '');
          sourceRows.push([`${cov.id}:real`, cov.name, facility, 'Real', frequencyLabels[group.frequency], ...values]);
          sourceRows.push([`${cov.id}:limit`, cov.name, facility, 'Limite', frequencyLabels[group.frequency], ...limits]);
          sourceRowNumber += 2;

          const realRow = calcRows.length + 1;
          const limitRow = realRow + 1;
          const cushionRow = realRow + 2;
          const statusRow = realRow + 3;
          const firstPeriodCol = 6;
          const realFormulaStrings = periods.map((_, i) => {
            const col = xlCol(firstPeriodCol + i);
            return `=${covenantFormulaWithRefs(cov.formula || cov.name, col, `'Cov Datos'!${col}${actualSourceRow}`)}`;
          });
          const limitFormulaStrings = periods.map((_, i) => {
            const col = xlCol(firstPeriodCol + i);
            return `='Cov Datos'!${col}${limitSourceRow}`;
          });
          const cushionFormulaStrings = periods.map((_, i) => {
            const col = xlCol(firstPeriodCol + i);
            return cov.operator === 'none' || !Number.isFinite(threshold) ? '=""' : `=${cushionFormula(`${col}${realRow}`, `${col}${limitRow}`, cov.operator)}`;
          });
          const statusFormulaStrings = periods.map((_, i) => {
            const col = xlCol(firstPeriodCol + i);
            return cov.monitoringPaused ? '="SIN MONITOREO"' : cov.operator === 'none' || !Number.isFinite(threshold) ? '=""' : `=${compareFormula(`${col}${realRow}`, `${col}${limitRow}`, cov.operator)}`;
          });
          calcRows.push([cov.name, facility, 'Real', cov.formula || cov.name, 'Cov Datos', ...realFormulaStrings.map(formula => fcell(formula))]);
          calcRows.push([cov.name, facility, `Limite ${opLabel(cov.operator) || 'N/A'}`, Number.isFinite(threshold) ? cov.threshold : 'N/A', 'Cov Datos', ...limitFormulaStrings.map(formula => fcell(formula))]);
          calcRows.push([cov.name, facility, 'Holgura', isMin(cov.operator) ? '=Real - Limite' : '=Limite - Real', 'Calculo',
            ...cushionFormulaStrings.map(formula => fcell(formula)),
          ]);
          calcRows.push([cov.name, facility, 'Cumple', '=IF(Real vs Limite,"CUMPLE","INCUMPLE")', 'Calculo',
            ...statusFormulaStrings.map(formula => fcell(formula, 's')),
          ]);
          calcRows.push([cov.name, facility, 'Formula Real visible', 'Texto visible', 'Auditoria', ...realFormulaStrings]);
          calcRows.push([cov.name, facility, 'Formula Holgura visible', 'Texto visible', 'Auditoria', ...cushionFormulaStrings]);
          calcRows.push([cov.name, facility, 'Formula Cumple visible', 'Texto visible', 'Auditoria', ...statusFormulaStrings]);
          calcRows.push([]);
        });
      });

      calcRows.push([]);
      calcRows.push(['Resumen de incumplimientos por periodo']);
      calcRows.push(['Metrica', '', '', 'Formula', 'Notas', ...covenantFrequencyGroups.flatMap(group => group.periods.map(periodLabel))]);
      calcRows.push(['Incumplimientos', '', '', '=COUNTIF(statuses,"INCUMPLE")', 'Cuenta covenants incumplidos por fecha',
        ...allPeriods.map((_, i) => {
          const col = xlCol(6 + i);
          const statusCells: string[] = [];
          for (let r = 1; r <= calcRows.length; r++) {
            if (calcRows[r - 1]?.[2] === 'Cumple') statusCells.push(`${col}${r}`);
          }
          return fcell(statusCells.map(cell => `COUNTIF(${cell},"INCUMPLE")`).join('+') || '0');
        }),
      ]);

      XLSX.utils.book_append_sheet(wb, sheetFromRows(sourceRows), 'Cov Datos');
      XLSX.utils.book_append_sheet(wb, sheetFromRows(calcRows), 'Covenants Calculados');
    }

    if (institutionalLiabilities.length > 0) {
      const pasivosResumen = [
        ['Pasivos Institucionales'],
        ['Saldo total', liabilitiesSummary.totalCurrentBalance],
        ['Monto original total', liabilitiesSummary.totalOriginalAmount],
        ['Tasa ponderada', liabilitiesSummary.weightedAverageRate ?? 'N/A'],
        ['Acreedores', liabilitiesSummary.lenderCount],
        ['Vence <= 12 meses', liabilitiesSummary.shortTermBalance],
        ['Moneda distinta a MXN', liabilitiesSummary.foreignCurrencyBalance],
        ['Filas sin vencimiento', liabilitiesSummary.missingMaturityCount],
        ['Filas sin tasa/referencia', liabilitiesSummary.missingRateCount],
        [],
        ['Severidad', 'Insight', 'Detalle', 'Recomendación'],
        ...liabilityInsights.map(item => [item.severity, item.title, item.detail, item.recommendation]),
      ];
      XLSX.utils.book_append_sheet(wb, sheetFromRows(pasivosResumen), 'Pasivos Resumen');

      const pasivosColeccion = [
        ['Acreedor', 'Tipo', 'Moneda', 'Monto Original', 'Saldo Actual', 'Tasa', 'Referencia Tasa', 'Originacion', 'Vencimiento', 'Amortizacion', 'Garantia', 'Notas', 'Source Document'],
        ...institutionalLiabilities.map(item => [
          item.lenderName,
          LIABILITY_TYPE_LABELS[item.liabilityType] || item.liabilityType,
          item.currency,
          item.originalAmount ?? '',
          item.currentBalance ?? '',
          item.interestRate ?? '',
          item.rateDescription || '',
          item.originationDate || '',
          item.maturityDate || '',
          item.amortization || '',
          item.guarantee || '',
          item.notes || '',
          item.sourceDocumentId || '',
        ]),
      ];
      XLSX.utils.book_append_sheet(wb, sheetFromRows(pasivosColeccion), 'Pasivos Coleccion');

      const pasivosConcentracion = [
        ['Acreedor', 'Saldo Actual', '% Total', 'Facilities'],
        ...liabilityConcentration.map(item => [item.key, item.currentBalance, item.pctOfTotal, item.count]),
        [],
        ['Año', 'Saldo Actual', 'Facilities'],
        ...liabilityMaturityLadder.map(item => [item.year === 0 ? 'Sin fecha' : item.year, item.currentBalance, item.count]),
      ];
      XLSX.utils.book_append_sheet(wb, sheetFromRows(pasivosConcentracion), 'Pasivos Analisis');
    }

    const canvasPages = (Array.from(reportRootRef.current?.querySelectorAll('.pdf-page') || []) as HTMLElement[])
      .sort((a, b) => Number(a.dataset.reportBlock ? block(a.dataset.reportBlock as ReportBlockId).order : -1) - Number(b.dataset.reportBlock ? block(b.dataset.reportBlock as ReportBlockId).order : -1));
    const canvasRows = canvasPages.flatMap(page => [[page.dataset.reportBlock ? block(page.dataset.reportBlock as ReportBlockId).label : 'Primera página'], ...Array.from(page.querySelectorAll('h1,h2,h3,p,tr')).map(node => node.tagName === 'TR' ? Array.from(node.querySelectorAll('th,td')).map(cell => cell.textContent || '') : [node.textContent || '']), []]);
    XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(canvasRows), 'Canvas completo');
    XLSX.writeFile(wb, `Reporte_Monitoreo_${safeClientName}.xlsx`);
    } catch (err) {
      console.error('Excel export error:', err);
      alert('Error al generar el Excel. Revisa la consola para ver el detalle.');
    }
  };

  const cellCStyle: React.CSSProperties = { ...tdVC, padding: '6px 8px', fontSize: 9, border: '1px solid #e2e8f0' };
  const sectionCard: React.CSSProperties = {
    marginBottom: 20,
  };
  const sectionTitle: React.CSSProperties = {
    fontSize: 12,
    fontWeight: 900,
    color: '#0070c9',
    letterSpacing: '0.06em',
    textTransform: 'uppercase',
    marginBottom: 12,
  };
  const sectionKicker: React.CSSProperties = {
    fontSize: 8,
    fontWeight: 900,
    color: '#94a3b8',
    letterSpacing: '0.12em',
    textTransform: 'uppercase',
    marginBottom: 4,
  };

  // En el PDF este bloque se dibuja al pie de CADA hoja (exportReportPdf → signature), así que aquí se omite.
  const ReportFooter = ({ firstPage = false }: { firstPage?: boolean }) => (
    <div data-pdf-skip="" style={{ position: 'relative', order: 1000, marginTop: firstPage ? 'auto' : 24, width: '100%', display: 'grid', gridTemplateColumns: showContractFooter ? '1fr 1fr 1fr' : '1fr 1fr', gap: 12, borderTop: '2px solid #0018E6', paddingTop: 12, backgroundColor: '#ffffff' }}>
      <div style={{ ...vccCol, textAlign: 'center' }}>
        <p style={{ fontSize: 8, fontWeight: 900, textTransform: 'uppercase', letterSpacing: '0.1em', color: '#94a3b8', margin: 0 }}>Analista Responsable</p>
        <p style={{ fontSize: 12, fontWeight: 900, color: '#0066E6', margin: '2px 0 0 0' }}>{client.analystName || 'No asignado'}</p>
      </div>
      <div style={{ ...vccCol, textAlign: 'center' }}>
        <p style={{ fontSize: 8, fontWeight: 900, textTransform: 'uppercase', letterSpacing: '0.1em', color: '#94a3b8', margin: 0 }}>Fecha de Reporte</p>
        <p style={{ fontSize: 12, fontWeight: 900, color: '#334155', margin: '2px 0 0 0' }}>{fmtDate(client.reportDate)}</p>
      </div>
      {showContractFooter && <div style={{ ...vccCol, textAlign: 'center' }}>
        <p style={{ fontSize: 8, fontWeight: 900, textTransform: 'uppercase', letterSpacing: '0.1em', color: '#94a3b8', margin: 0 }}>Contrato</p>
        <p style={{ fontSize: 12, fontWeight: 900, color: '#334155', margin: '2px 0 0 0' }}>{selectedContractLabel}</p>
      </div>}
    </div>
  );

  const StatusPill = ({ status }: { status: CondStatus }) => {
    const s = STATUS_STYLE[status];
    return (
      <span style={{ backgroundColor: s.bg, color: s.color, padding: '2px 4px', borderRadius: 4, fontSize: 7, fontWeight: 900, whiteSpace: 'nowrap', display: 'inline-block', border: `1px solid ${s.color}40` }}>
        {s.label}
      </span>
    );
  };

  const pageClass = 'pdf-page text-slate-800';
  const reportPageStyle: React.CSSProperties = {
    width: 794, flexShrink: 0, backgroundColor: '#ffffff', padding: '32px 36px',
    fontFamily: 'Arial, Helvetica, sans-serif', boxSizing: 'border-box', position: 'relative',
    color: '#1e293b', lineHeight: 1.45, overflowWrap: 'anywhere',
  };

  return (
    <div ref={reportRootRef} className="bg-slate-100 min-h-screen py-10 px-4 flex flex-col items-center gap-6">
      {(settingsError || commentError) && (
        <p role="alert" className="text-sm text-rose-700 print:hidden">
          {settingsError || commentError}{' '}
          <button type="button" onClick={retryReportLoad} className="ml-1 font-bold underline">Reintentar</button>
        </p>
      )}
      <label className="flex items-center gap-2 rounded-xl border border-slate-200 bg-white px-4 py-3 text-sm text-slate-700 print:hidden">
        <input type="checkbox" checked={includeDetails} onChange={e => setIncludeDetails(e.target.checked)} />
        Incluir tablas de detalle después de las gráficas
      </label>
      {/* Toolbar */}
      <div className="flex flex-col items-center gap-3 print:hidden">
        <div className="flex flex-wrap justify-center gap-3 items-center">
          <button onClick={onClose} className="bg-white text-slate-600 px-5 py-2 rounded-xl font-bold shadow-sm hover:bg-slate-50 transition-all border border-slate-200">
            Volver al Tablero
          </button>
          <button
            onClick={exportExcel}
            disabled={!reportSettingsLoaded || !reportCommentsLoaded || !extrasReady}
            className="flex items-center gap-2 bg-white border border-slate-200 text-slate-700 font-bold px-4 py-2.5 rounded-xl text-sm hover:bg-slate-50 transition-all"
          >
            <FileSpreadsheet className="w-4 h-4" />
            Exportar Excel
          </button>
          <button
            onClick={exportPDF}
            disabled={isExporting || !!exportBlocker}
            title={exportBlocker || 'Descargar el reporte en PDF (A4)'}
            className="flex items-center gap-2 bg-indigo-600 hover:bg-indigo-500 disabled:bg-indigo-400 disabled:cursor-wait text-white font-bold px-4 py-2.5 rounded-xl text-sm transition-all"
          >
            <Download className="w-4 h-4" />
            {isExporting ? 'Generando PDF...' : exportBlocker ? 'Preparando reporte...' : 'Exportar PDF'}
          </button>
          <button onClick={exportReportPNG} className="flex items-center gap-2 bg-white border border-slate-200 text-slate-700 font-bold px-4 py-2.5 rounded-xl text-sm hover:bg-slate-50 transition-all">
            <ImageDown className="w-4 h-4" />
            Exportar PNG
          </button>
        </div>
        {(exportBlocker || exportMessage) && (
          <p role={exportMessage?.tone === 'error' ? 'alert' : 'status'} className={`text-xs font-bold ${exportMessage?.tone === 'error' || (!exportMessage && (settingsError || commentError)) ? 'text-rose-700' : exportMessage?.tone === 'ok' ? 'text-emerald-700' : 'text-slate-500'}`}>
            {exportMessage?.text || exportBlocker}
            {exportMessage?.tone === 'ok' && pdfLink && (
              <a href={pdfLink.url} download={pdfLink.filename} className="ml-2 underline text-indigo-700">Descargar PDF</a>
            )}
          </p>
        )}
        {extrasFailed.length > 0 && (
          <p role="alert" className="text-xs font-bold text-amber-700">
            No cargaron estas secciones y saldrán con aviso en el PDF: {extrasFailed.map(id => blocks.find(b => b.id === id)?.label || id).join(', ')}. Reintenta o exclúyelas del reporte.
          </p>
        )}
        <div className="flex flex-wrap justify-center gap-3 bg-white p-2 rounded-2xl shadow-sm border border-slate-200 items-center max-w-5xl">
          <span className="text-[10px] font-black text-slate-400 uppercase tracking-widest px-2">Facility del reporte:</span>
          <select
            value={activeReportTransactionId}
            onChange={e => updateSelectedReportTransaction(e.target.value)}
            disabled={transactions.length === 0}
            className="min-w-64 bg-slate-50 border border-slate-200 rounded-xl px-3 py-2 text-xs font-black text-slate-700 outline-none focus:ring-2 focus:ring-indigo-400 disabled:text-slate-400"
          >
            {transactions.length === 0 ? (
              <option value="">Sin facilities registradas</option>
            ) : (
              transactions.map(tx => <option key={tx.id} value={tx.id}>{tx.name}{tx.monitoringPaused ? ' · Sin monitoreo (terminada)' : ' · En monitoreo'}</option>)
            )}
          </select>
          <label className="flex items-center gap-2 px-2">
            <input type="checkbox" checked={showContractFooter} onChange={e => updateShowContractFooter(e.target.checked)} />
            <span className="text-[10px] font-black text-slate-500 uppercase tracking-widest whitespace-nowrap">Contrato en reporte</span>
          </label>
        </div>
        <div className="flex flex-wrap justify-center gap-3 bg-white p-2 rounded-2xl shadow-sm border border-slate-200 items-center max-w-5xl">
          <span className="text-[10px] font-black text-slate-400 uppercase tracking-widest px-2">Versión:</span>
          <button onClick={() => setReportMode('interno')}
            className={`px-3 py-1.5 rounded-xl text-[9px] font-black uppercase transition-all ${reportMode === 'interno' ? 'bg-indigo-600 text-white' : 'bg-slate-100 text-slate-400'}`}>
            Interno
          </button>
          <button onClick={() => setReportMode('inv')}
            className={`px-3 py-1.5 rounded-xl text-[9px] font-black uppercase transition-all ${reportMode === 'inv' ? 'bg-indigo-600 text-white' : 'bg-slate-100 text-slate-400'}`}>
            Inversionista
          </button>
        </div>
        <div className="flex flex-wrap justify-center gap-3 bg-white p-2 rounded-2xl shadow-sm border border-slate-200 items-center max-w-5xl">
          <span className="text-[10px] font-black text-slate-400 uppercase tracking-widest px-2">Incluir:</span>
          {orderedBlocks.map(({ label, id }) => (
            <button key={label} onClick={() => toggleBlock(id)}
              className={`px-3 py-1.5 rounded-xl text-[9px] font-black uppercase transition-all ${blockVisible(id) ? 'bg-indigo-600 text-white' : 'bg-slate-100 text-slate-400'}`}>
              {label}
            </button>
          ))}
        </div>
      </div>

      <div className="w-full max-w-5xl bg-white border border-slate-200 rounded-2xl p-6 shadow-sm print:hidden">
        <div className="flex items-center justify-between gap-4 mb-4">
          <div className="flex items-center gap-2">
            <LayoutGrid className="w-4 h-4 text-indigo-600" />
            <p className="text-xs font-black text-slate-500 uppercase tracking-widest">Canvas del Reporte</p>
          </div>
          <div className="flex items-center gap-2">
            <input value={templateName} onChange={e => setTemplateName(e.target.value)} className="bg-slate-50 border border-slate-200 rounded-xl px-3 py-2 text-xs font-bold" />
            <button onClick={saveTemplate} className="flex items-center gap-1 bg-indigo-600 text-white rounded-xl px-3 py-2 text-xs font-black">
              <Save className="w-3.5 h-3.5" /> Guardar plantilla
            </button>
            {savedTemplates.length > 0 && (
              <select onChange={e => applyTemplate(e.target.value)} defaultValue="" className="bg-white border border-slate-200 rounded-xl px-3 py-2 text-xs font-bold">
                <option value="" disabled>Cargar plantilla</option>
                {savedTemplates.map(t => <option key={t.name} value={t.name}>{t.name}</option>)}
              </select>
            )}
          </div>
        </div>
        <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
          {reportCanvasBlocks.map((b, idx) => (
            <div key={b.id} className="flex items-center gap-3 border border-slate-200 rounded-xl px-4 py-3 bg-slate-50">
              <input type="checkbox" aria-label={`Incluir ${b.label}`} checked={b.visible} onChange={() => toggleBlock(b.id)} />
              <span className="flex-1 text-sm font-black text-slate-800">{b.label}</span>
              <button aria-label={`Subir ${b.label}`} onClick={() => moveBlock(b.id, -1)} disabled={idx === 0} className="p-1.5 rounded-lg bg-white border border-slate-200 disabled:opacity-30"><ArrowUp className="w-3.5 h-3.5" /></button>
              <button aria-label={`Bajar ${b.label}`} onClick={() => moveBlock(b.id, 1)} disabled={idx === reportCanvasBlocks.length - 1} className="p-1.5 rounded-lg bg-white border border-slate-200 disabled:opacity-30"><ArrowDown className="w-3.5 h-3.5" /></button>
            </div>
          ))}
        </div>
      </div>

      <div className="w-full max-w-5xl bg-white border border-slate-200 rounded-2xl p-6 shadow-sm print:hidden">
        <p className="text-xs font-black text-slate-400 uppercase tracking-widest mb-4">Campos del Reporte</p>
        <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
          <label>
            <span className="block text-[10px] font-black text-slate-400 uppercase tracking-widest mb-1">Nombre comercial / acreditado</span>
            <DraftField value={commercialName} onCommit={v => { void updateCommercialName(v); }} className="w-full bg-slate-50 border border-slate-200 rounded-xl px-3 py-2 text-sm font-bold outline-none focus:ring-2 focus:ring-indigo-400" />
          </label>
          <label>
            <span className="block text-[10px] font-black text-slate-400 uppercase tracking-widest mb-1">Contrato</span>
            <DraftField value={client.contractName || ''} onCommit={v => onClientUpdate({ contractName: v })} className="w-full bg-slate-50 border border-slate-200 rounded-xl px-3 py-2 text-sm font-bold outline-none focus:ring-2 focus:ring-indigo-400" />
          </label>
          {transactions.length > 0 && (
            <label>
              <span className="block text-[10px] font-black text-slate-400 uppercase tracking-widest mb-1">Contrato del reporte</span>
              <select value={activeReportTransactionId} onChange={e => updateSelectedReportTransaction(e.target.value)} className="w-full bg-slate-50 border border-slate-200 rounded-xl px-3 py-2 text-sm font-bold outline-none focus:ring-2 focus:ring-indigo-400">
                {transactions.map(tx => <option key={tx.id} value={tx.id}>{tx.name}{tx.monitoringPaused ? ' · Sin monitoreo (terminada)' : ' · En monitoreo'}</option>)}
              </select>
            </label>
          )}
          <label>
            <span className="block text-[10px] font-black text-slate-400 uppercase tracking-widest mb-1">Vista de Estados Financieros</span>
            <select value={financialView} onChange={e => { const v = e.target.value as typeof financialView; setFinancialView(v); void db.setClientSetting(client.id, `finmonitor_report_fin_view_${client.id}`, v); }} className="w-full bg-slate-50 border border-slate-200 rounded-xl px-3 py-2 text-sm font-bold outline-none">
              <option value="ambos">Análisis + gráficas</option>
              <option value="graficas">Solo gráficas</option>
              <option value="analisis">Solo análisis</option>
            </select>
          </label>
          <label className="flex items-end gap-2 pb-2">
            <input type="checkbox" checked={showCapitalAmounts} onChange={e => { setShowCapitalAmounts(e.target.checked); void db.setClientSetting(client.id, `finmonitor_report_show_capital_amounts_${client.id}`, e.target.checked); }} />
            <span className="text-xs font-black text-slate-500 uppercase tracking-widest">Mostrar montos de capital en cobranza</span>
          </label>
          <label className="flex items-end gap-2 pb-2">
            <input type="checkbox" checked={showContractFooter} onChange={e => updateShowContractFooter(e.target.checked)} />
            <span className="text-xs font-black text-slate-500 uppercase tracking-widest">Mostrar contrato en reporte</span>
          </label>
          <label>
            <span className="block text-[10px] font-black text-slate-400 uppercase tracking-widest mb-1">Analista</span>
            <DraftField value={client.analystName || ''} onCommit={v => onClientUpdate({ analystName: v })} className="w-full bg-slate-50 border border-slate-200 rounded-xl px-3 py-2 text-sm font-bold outline-none focus:ring-2 focus:ring-indigo-400" />
          </label>
          <label>
            <span className="block text-[10px] font-black text-slate-400 uppercase tracking-widest mb-1">Fecha Reporte</span>
            <input type="date" value={client.reportDate || ''} onChange={e => onClientUpdate({ reportDate: e.target.value })} className="w-full bg-slate-50 border border-slate-200 rounded-xl px-3 py-2 text-sm font-bold outline-none focus:ring-2 focus:ring-indigo-400" />
          </label>
          <label>
            <span className="block text-[10px] font-black text-slate-400 uppercase tracking-widest mb-1">Periodo de monitoreo</span>
            <input type="month" value={monitoringPeriod} onChange={e => updateMonitoringPeriod(e.target.value)} className="w-full bg-slate-50 border border-slate-200 rounded-xl px-3 py-2 text-sm font-bold outline-none focus:ring-2 focus:ring-indigo-400" />
          </label>
          <label>
            <span className="block text-[10px] font-black text-slate-400 uppercase tracking-widest mb-1">Línea Crédito</span>
            <input
              key={`${client.id}:${client.totalCreditValue}`}
              type="text"
              inputMode="decimal"
              defaultValue={client.totalCreditValue || 0}
              onBlur={e => onClientUpdate({ totalCreditValue: parseFinancialNumber(e.target.value) })}
              className="w-full bg-slate-50 border border-slate-200 rounded-xl px-3 py-2 text-sm font-mono font-bold outline-none focus:ring-2 focus:ring-indigo-400"
            />
          </label>
          <label>
            <span className="block text-[10px] font-black text-slate-400 uppercase tracking-widest mb-1">Aforo requerido</span>
            <input value={client.aforoRequerido || ''} onChange={e => onClientUpdate({ aforoRequerido: e.target.value })} className="w-full bg-slate-50 border border-slate-200 rounded-xl px-3 py-2 text-sm font-mono font-bold outline-none focus:ring-2 focus:ring-indigo-400" />
          </label>
          <label>
            <span className="block text-[10px] font-black text-slate-400 uppercase tracking-widest mb-1">Calificación</span>
            <input type="number" min="0" max="100" step="1" value={client.score || ''} onChange={e => onClientUpdate({ score: e.target.value })} className="w-full bg-slate-50 border border-slate-200 rounded-xl px-3 py-2 text-sm font-bold outline-none focus:ring-2 focus:ring-indigo-400" />
          </label>
        </div>
        <div className="mt-6 border-t border-slate-100 pt-5">
          <p className="text-xs font-black text-slate-400 uppercase tracking-widest mb-3">Imágenes del reporte</p>
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4 mb-6">
            {(['left', 'right'] as const).map(side => {
              const value = side === 'left' ? client.logoLeft : client.logoRight;
              return (
                <div key={side} className="border border-slate-200 rounded-xl p-4">
                  <div className="flex items-center gap-3">
                    <div className="w-16 h-16 rounded-xl border border-slate-200 bg-slate-50 flex items-center justify-center overflow-hidden">
                      {value ? <img src={value} className="w-full h-full object-contain" /> : <Upload className="w-5 h-5 text-slate-300" />}
                    </div>
                    <div className="flex-1">
                      <p className="text-[10px] font-black text-slate-400 uppercase tracking-widest mb-2">{side === 'left' ? 'Logo izquierdo' : 'Logo derecho'}</p>
                      <div className="flex gap-2 flex-wrap">
                        <label className="cursor-pointer bg-indigo-600 text-white px-3 py-2 rounded-lg text-xs font-black">
                          Subir
                          <input type="file" accept="image/*" onChange={e => handleLogoUpload(e, side)} className="hidden" />
                        </label>
                        {value && (
                          <>
                            <button onClick={() => downloadDataUrl(value, `${client.name}_${side}.png`)} className="bg-white border border-slate-200 text-slate-700 px-3 py-2 rounded-lg text-xs font-black">Bajar</button>
                            <button onClick={() => onClientUpdate(side === 'left' ? { logoLeft: '' } : { logoRight: '' })} className="bg-rose-50 text-rose-700 px-3 py-2 rounded-lg text-xs font-black flex items-center gap-1"><Trash2 className="w-3 h-3" />Quitar</button>
                          </>
                        )}
                      </div>
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
          <div className="flex items-center justify-between mb-3">
            <p className="text-xs font-black text-slate-400 uppercase tracking-widest">Cobranza · periodo de monitoreo + 5 meses atrás</p>
            <button onClick={addReportPeriod} className="bg-indigo-600 text-white px-3 py-2 rounded-lg text-xs font-black">Siguiente periodo</button>
          </div>
          <div className="mb-3 rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-xs text-slate-600">
            {!activeReportTransactionId ? (
              <span>Selecciona la facility del reporte para registrar pagos de capital en su transacción.</span>
            ) : !reportDispositions.length ? (
              <span>La facility no tiene disposiciones registradas: captura las disposiciones en Transacciones para registrar pagos de capital. Mientras tanto, el capital se captura a mano.</span>
            ) : (
              <span>
                <b>Pagos de capital → transacción {selectedReportTransaction?.name}.</b>{' '}
                Dispuesto {fmtCents(reportDispositions.reduce((s, d) => s + (parseFinancialNumber(d.amount) || 0), 0))} · capital pagado {fmtCents(reportDispositions.reduce((s, d) => s + (parseFinancialNumber(d.amount) || 0) - dispositionBalance(d), 0))} · saldo actual <b>{facilityBalance === null ? 'N/D' : fmtCents(facilityBalance)}</b> {selectedCurrency}.
                {' '}Lo que registres aquí mueve el saldo de la línea, las disposiciones, la cobranza y el atraso.
              </span>
            )}
            {capitalError && !capitalDraft && <p className="mt-1 font-bold text-rose-600">{capitalError}</p>}
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-xs">
              <thead>
                <tr className="bg-slate-50 text-slate-500 uppercase tracking-wider">
                  <th className="text-left px-3 py-2">Periodo</th>
                  <th className="text-left px-3 py-2">Capital</th>
                  <th className="text-left px-3 py-2">Monto capital</th>
                  <th className="text-left px-3 py-2">Intereses</th>
                  <th className="text-left px-3 py-2">Monto intereses</th>
                  <th className="text-left px-3 py-2">Aforo</th>
                  <th className="text-left px-3 py-2">Estado aforo</th>
                </tr>
              </thead>
              <tbody>
                {aforoPeriodKeys.map((month, idx) => {
                  const pay = paymentHistory[idx] || { month, principalStatus: 'none', interestStatus: 'none' };
                  const aforo = aforoHistory[idx] || { month, value: '', status: 'warning' as const };
                  const monthAmortizations = reportAmortizations.filter(a => monthKey(a.dueDate) === month);
                  const draftHere = capitalDraft?.month === month;
                  return (
                    <React.Fragment key={month}>
                    <tr className="border-t border-slate-100">
                      <td className="px-3 py-2">
                        <span className="w-28 block bg-slate-50 border border-slate-200 rounded-lg px-2 py-1 font-bold text-slate-700">{periodLabel(month)}</span>
                      </td>
                      {monthAmortizations.length > 0 ? (
                        <td className="px-3 py-2" colSpan={2}>
                          <div className="space-y-1">
                            {monthAmortizations.map(a => (
                              <div key={a.key} className="flex flex-wrap items-center gap-x-2 gap-y-1">
                                <span className={`rounded px-1.5 py-0.5 text-[10px] font-black uppercase ${a.status === 'a_tiempo' ? 'bg-emerald-50 text-emerald-700' : a.status === 'por_vencer' ? 'bg-slate-100 text-slate-500' : 'bg-rose-50 text-rose-700'}`}>{AMORTIZATION_STATUS_LABEL[a.status]}</span>
                                <span className="font-mono font-bold text-slate-800">{fmtCents(a.amount)}</span>
                                <span className="text-slate-500">exigible {fmtDay(a.dueDate)} · pago {a.paidAt ? fmtDay(a.paidAt) : '—'}{a.daysLate ? ` · ${a.daysLate} ${a.daysLate === 1 ? 'día' : 'días'}` : ''}</span>
                                <button onClick={() => openCapitalDraft(month, a)} className="text-indigo-600 font-bold hover:underline">Editar</button>
                                <button onClick={() => void deleteAmortization(a)} className="text-slate-400 hover:text-rose-600" title="Quitar amortización"><Trash2 size={12} /></button>
                              </div>
                            ))}
                            <button onClick={() => openCapitalDraft(month)} className="text-[11px] font-bold text-indigo-600 hover:underline">+ Otro pago de capital</button>
                          </div>
                        </td>
                      ) : (
                        <>
                          <td className="px-3 py-2">
                            <select disabled={!reportMonitored} value={reportMonitored ? pay.principalStatus : 'pausado'} onChange={e => updatePaymentPeriod(month, { principalStatus: e.target.value as any })} className="bg-white border border-slate-200 rounded-lg px-2 py-1">
                              {!reportMonitored && <option value="pausado">Sin monitoreo</option>}
                              <option value="paid">Cumple</option>
                              <option value="late">Pagó con atraso</option>
                              {reportMonitored && <option value="unpaid">Incumple</option>}
                              <option value="none">N/A</option>
                            </select>
                            {canCaptureCapital && <button onClick={() => openCapitalDraft(month)} className="block mt-1 text-[11px] font-bold text-indigo-600 hover:underline">+ Registrar pago de capital</button>}
                          </td>
                          <td className="px-3 py-2">
                            <input value={pay.principalAmount || ''} onChange={e => updatePaymentPeriod(month, { principalAmount: e.target.value })} placeholder="Opcional" className="w-28 bg-white border border-slate-200 rounded-lg px-2 py-1 font-mono" />
                          </td>
                        </>
                      )}
                      <td className="px-3 py-2">
                        <select disabled={!reportMonitored} value={reportMonitored ? pay.interestStatus : 'pausado'} onChange={e => updatePaymentPeriod(month, { interestStatus: e.target.value as any })} className="bg-white border border-slate-200 rounded-lg px-2 py-1">
                          {!reportMonitored && <option value="pausado">Sin monitoreo</option>}
                          <option value="paid">Cumple</option>
                              <option value="late">Pagó con atraso</option>
                          {reportMonitored && <option value="unpaid">Incumple</option>}
                          <option value="none">N/A</option>
                        </select>
                      </td>
                      <td className="px-3 py-2">
                        <input value={pay.interestAmount || ''} onChange={e => updatePaymentPeriod(month, { interestAmount: e.target.value })} placeholder="Opcional" className="w-28 bg-white border border-slate-200 rounded-lg px-2 py-1 font-mono" />
                      </td>
                      <td className="px-3 py-2">
                        <input disabled={!registeredAforo && !hasRecordedAforo(aforo)} placeholder={registeredAforo ? 'Sin dato' : 'No registrado'} value={aforo.value} onChange={e => updateAforoPeriod(month, { value: e.target.value })} className="w-24 bg-white border border-slate-200 rounded-lg px-2 py-1 font-mono" />
                      </td>
                      <td className="px-3 py-2">
                        {!hasRecordedAforo(aforo) && registeredAforo && reportMonitored ? (
                          // Mes sin aforo compartido: gris por default; el analista decide si cuenta como incumplimiento.
                          <select value={aforo.missingAsBreach ? 'sin_dato_incumple' : 'sin_dato'} onChange={e => updateAforoPeriod(month, { missingAsBreach: e.target.value === 'sin_dato_incumple' })}
                            className={`border rounded-lg px-2 py-1 ${aforo.missingAsBreach ? 'bg-rose-50 border-rose-300 text-rose-700' : 'bg-white border-slate-200'}`}>
                            <option value="sin_dato">Sin dato</option>
                            <option value="sin_dato_incumple">No compartido · incumple</option>
                          </select>
                        ) : (
                        <select disabled={!reportMonitored || !hasRecordedAforo(aforo)} value={!hasEvaluatedAforo(aforo) ? 'sin_dato' : reportMonitored ? aforo.status : 'pausado'} onChange={e => updateAforoPeriod(month, { status: e.target.value as any })} className="bg-white border border-slate-200 rounded-lg px-2 py-1">
                          {!hasEvaluatedAforo(aforo) && <option value="sin_dato">{registeredAforo ? 'Sin dato' : 'No registrado'}</option>}
                          {!reportMonitored && <option value="pausado">Sin monitoreo</option>}
                          <option value="good">Cumple</option>
                          <option value="warning">Alerta</option>
                          {reportMonitored && <option value="bad">Incumple</option>}
                        </select>
                        )}
                      </td>
                    </tr>
                    {draftHere && capitalDraft && (
                      <tr className="bg-indigo-50/60">
                        <td colSpan={7} className="px-3 py-3">
                          <p className="mb-2 text-[11px] font-black uppercase tracking-wider text-indigo-700">{capitalDraft.key ? 'Editar' : 'Registrar'} pago de capital · {periodLabel(month)} · {selectedReportTransaction?.name}</p>
                          <div className="flex flex-wrap items-end gap-3">
                            <label className="text-[10px] font-bold uppercase text-slate-500">Disposición
                              <select value={capitalDraft.dispositionId} onChange={e => setCapitalDraft({ ...capitalDraft, dispositionId: e.target.value })} className="block mt-1 bg-white border border-slate-200 rounded-lg px-2 py-1 text-xs normal-case font-normal">
                                <option value="">Todas las vigentes (en proporción a su saldo)</option>
                                {reportDispositions.map((d, i) => <option key={d.id} value={d.id}>{`Disp. ${i + 1} · ${fmtDay(d.date)} · saldo ${fmtCents(dispositionBalance(d))}${dispositionStatus(d) !== 'vigente' ? ' (cerrada)' : ''}`}</option>)}
                              </select>
                            </label>
                            <label className="text-[10px] font-bold uppercase text-slate-500">Monto de capital ({selectedCurrency})
                              <input inputMode="decimal" value={capitalDraft.amount} onChange={e => setCapitalDraft({ ...capitalDraft, amount: e.target.value })} placeholder="0.00" className="block mt-1 w-36 bg-white border border-slate-200 rounded-lg px-2 py-1 font-mono text-xs" />
                            </label>
                            <label className="text-[10px] font-bold uppercase text-slate-500">Fecha exigible
                              <input type="date" value={capitalDraft.dueDate} onChange={e => setCapitalDraft({ ...capitalDraft, dueDate: e.target.value })} className="block mt-1 bg-white border border-slate-200 rounded-lg px-2 py-1 text-xs" />
                            </label>
                            <label className="text-[10px] font-bold uppercase text-slate-500">Fecha de pago <span className="normal-case font-normal">(vacía = no pagado)</span>
                              <input type="date" value={capitalDraft.paidAt} onChange={e => setCapitalDraft({ ...capitalDraft, paidAt: e.target.value })} className="block mt-1 bg-white border border-slate-200 rounded-lg px-2 py-1 text-xs" />
                            </label>
                            <label className="text-[10px] font-bold uppercase text-slate-500 flex-1 min-w-[160px]">Nota
                              <input value={capitalDraft.notes} onChange={e => setCapitalDraft({ ...capitalDraft, notes: e.target.value })} placeholder="Opcional" className="block mt-1 w-full bg-white border border-slate-200 rounded-lg px-2 py-1 text-xs normal-case font-normal" />
                            </label>
                            <div className="flex gap-2">
                              <button disabled={capitalSaving} onClick={() => void submitCapitalDraft()} className="bg-indigo-600 text-white px-3 py-1.5 rounded-lg text-xs font-black disabled:opacity-50">{capitalSaving ? 'Guardando…' : 'Guardar en la transacción'}</button>
                              <button onClick={() => { setCapitalDraft(null); setCapitalError(''); }} className="px-3 py-1.5 rounded-lg text-xs font-bold text-slate-500 hover:bg-slate-100">Cancelar</button>
                            </div>
                          </div>
                          {(() => {
                            const amount = parseFinancialNumber(capitalDraft.amount, Number.NaN);
                            const late = capitalDraft.paidAt && capitalDraft.dueDate && capitalDraft.paidAt > capitalDraft.dueDate
                              ? Math.round((Date.parse(capitalDraft.paidAt) - Date.parse(capitalDraft.dueDate)) / 86_400_000) : 0;
                            return <p className="mt-2 text-[11px] text-slate-600">
                              {capitalDraft.paidAt ? (late > 0 ? <span className="font-bold text-rose-600">Pagado con {late} {late === 1 ? 'día' : 'días'} de atraso.</span> : <span className="font-bold text-emerald-700">Pagado a tiempo.</span>) : capitalDraft.dueDate && capitalDraft.dueDate < todayIso ? <span className="font-bold text-rose-600">Exigible y sin pago: cuenta como atraso a hoy.</span> : 'Sin fecha de pago: queda por vencer.'}
                              {facilityBalance !== null && Number.isFinite(amount) && amount > 0 && !capitalDraft.key && capitalDraft.paidAt ? ` Saldo de la facility después del pago: ${fmtCents(Math.max(0, facilityBalance - amount))} ${selectedCurrency}.` : ''}
                            </p>;
                          })()}
                          {capitalError && <p className="mt-1 text-xs font-bold text-rose-600">{capitalError}</p>}
                        </td>
                      </tr>
                    )}
                    </React.Fragment>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>
      </div>

      {/* ── Pre-export comment editor ────────────────────────────────────────── */}
      {(
        <div className="w-full max-w-5xl bg-white border border-indigo-200 rounded-2xl overflow-hidden shadow-sm print:hidden">
          <button
            onClick={() => setEditOpen(v => !v)}
            className="w-full flex items-center justify-between px-6 py-4 hover:bg-indigo-50 transition-colors"
          >
            <div className="flex items-center gap-3">
              <MessageSquare className="w-4 h-4 text-indigo-600" />
              <span className="text-sm font-black text-indigo-900 uppercase tracking-wider">Comentarios del Reporte</span>
              <span className="text-xs text-indigo-500 font-semibold">— edita antes de exportar, se guardan automáticamente</span>
            </div>
            {editOpen ? <ChevronDown className="w-4 h-4 text-indigo-400" /> : <ChevronRight className="w-4 h-4 text-indigo-400" />}
          </button>

          {editOpen && (
            <div className="px-6 pb-6 space-y-6 border-t border-indigo-100">

              {/* Loan tape commentary */}
              {(
                <div className="pt-5">
                  <div className="flex items-center justify-between mb-2">
                    <p className="text-xs font-black text-slate-700 uppercase tracking-widest">Comentario de cartera · va después del comentario de la línea</p>
                    {tapeAnalysis && (
                      <span className="text-xs text-slate-400 font-medium">
                        Riesgo de cartera: {Number.isFinite(tapeAnalysis.riskScore) ? `${tapeAnalysis.overallStatus === 'good' ? '✅ Bueno' : tapeAnalysis.overallStatus === 'warning' ? '⚠️ Alerta' : '🔴 Crítico'} · Puntaje ${tapeAnalysis.riskScore}/100` : 'N/D · No evaluable'}
                      </span>
                    )}
                  </div>
                  <DraftField
                    multiline
                    value={tapeComment}
                    onCommit={v => { void handleTapeCommentBlur(v); }}
                    rows={6}
                    placeholder={TAPE_PLACEHOLDER}
                    className="w-full bg-slate-50 border border-slate-200 rounded-xl px-4 py-3 text-sm text-slate-800 resize-y focus:outline-none focus:ring-2 focus:ring-indigo-400 transition-all placeholder:text-slate-300 placeholder:text-xs"
                  />
                  {tapeAnalysis?.findings?.filter(f => f.severity === 'high').length > 0 && (
                    <div className="mt-2 bg-rose-50 border border-rose-200 rounded-lg px-4 py-2.5">
                      <p className="text-xs font-bold text-rose-700 mb-1">Hallazgos críticos a considerar:</p>
                      <ul className="space-y-0.5">
                        {tapeAnalysis.findings.filter(f => f.severity === 'high').map((f, i) => (
                          <li key={i} className="text-xs text-rose-600">· {f.title}: {f.detail}</li>
                        ))}
                      </ul>
                    </div>
                  )}
                </div>
              )}

              {/* Comentario del analista: uno por línea y periodo; es el que sale en la primera hoja del reporte. */}
              <div>
                <div className="flex items-center justify-between mb-2 gap-3">
                  <p className="text-xs font-black text-slate-700 uppercase tracking-widest">Comentario del analista · {selectedContractLabel} · {periodLabel(monitoringPeriod)}</p>
                  <div className="flex items-center gap-3">
                    <span className="text-xs text-slate-400">{analystDraft.length.toLocaleString('es-MX')} caracteres</span>
                    {analystDraft && (
                      <button
                        type="button"
                        onClick={() => { if (confirm('¿Borrar el comentario del analista de este periodo? Se quitará del reporte.')) { setAnalystDraft(''); saveAnalystComment(''); } }}
                        className="text-xs font-bold text-rose-600 hover:text-rose-700"
                      >
                        Borrar
                      </button>
                    )}
                  </div>
                </div>
                <DraftField
                  multiline
                  value={analystDraft}
                  onCommit={v => { setAnalystDraft(v); saveAnalystComment(v); }}
                  rows={8}
                  placeholder="Situación de la línea en el corte: saldo, pagos, mora, riesgos y siguientes pasos. Sale en la primera hoja del reporte."
                  className="w-full bg-slate-50 border border-slate-200 rounded-xl px-4 py-3 text-sm text-slate-800 resize-y focus:outline-none focus:ring-2 focus:ring-indigo-400"
                />
                <p className="mt-1 text-xs text-slate-400">Se guarda al salir del campo, ligado a esta línea y este periodo; los de periodos anteriores quedan en el historial.{!currentAnalystComment && legacyOpinion ? ' Hoy se muestra la opinión general del cliente; al editar se guarda como comentario de este periodo.' : ''}</p>
              </div>

              {/* Notas internas: cuantitativas / de la app. Nunca salen en el reporte (también en Company Overview). */}
              <div className="rounded-xl border border-amber-200 bg-amber-50/60 p-4">
                <p className="text-xs font-black text-amber-900 uppercase tracking-widest mb-1">Notas internas · no salen en el reporte</p>
                <p className="text-xs text-amber-800 mb-2">Para análisis cuantitativo o notas de la app. Se consultan en Company Overview.</p>
                <DraftField
                  multiline
                  value={internalDraft}
                  onCommit={setInternalDraft}
                  onDraft={v => { if (!v.trim() !== !internalDraft.trim()) setInternalDraft(v); }}
                  rows={3}
                  placeholder="Nota interna para este periodo"
                  className="w-full bg-white border border-amber-200 rounded-lg px-3 py-2 text-sm text-slate-800 resize-y focus:outline-none focus:ring-2 focus:ring-amber-400"
                />
                <div className="flex justify-end mt-2">
                  <button
                    type="button"
                    disabled={!internalDraft.trim()}
                    onClick={() => { persistLineComments(addInternalNote(lineComments, { transactionId: activeReportTransactionId || '', period: monitoringPeriod, text: internalDraft, author: commentAuthor })); setInternalDraft(''); }}
                    className="text-xs font-bold bg-amber-600 disabled:bg-amber-300 text-white rounded-lg px-3 py-1.5"
                  >
                    Guardar nota interna
                  </button>
                </div>
              </div>

              {/* Historial de la línea: comentarios del analista de otros periodos y notas internas. */}
              {lineHistory.length > 0 && (
                <details className="rounded-xl border border-slate-200 bg-white p-4">
                  <summary className="text-xs font-black text-slate-700 uppercase tracking-widest cursor-pointer">Historial de comentarios · {selectedContractLabel} ({lineHistory.length})</summary>
                  <div className="mt-3 space-y-2">
                    {lineHistory.map(c => (
                      <div key={c.id} className={`rounded-lg border px-3 py-2 ${c.kind === 'interno' ? 'border-amber-200 bg-amber-50/60' : 'border-slate-200 bg-slate-50'}`}>
                        <div className="flex items-center gap-2 mb-1 text-[11px]">
                          <span className="font-black text-slate-700">{periodLabel(c.period)}</span>
                          <span className={`font-black px-1.5 rounded ${c.kind === 'interno' ? 'bg-amber-200 text-amber-900' : 'bg-indigo-100 text-indigo-800'}`}>{c.kind === 'interno' ? 'Interno' : 'Analista · reporte'}</span>
                          <span className="text-slate-400">{c.author} · {c.updatedAt.slice(0, 10)}</span>
                          <button type="button" onClick={() => { if (confirm('¿Borrar este comentario del historial?')) persistLineComments(removeLineComment(lineComments, c.id)); }} className="ml-auto font-bold text-rose-600">Borrar</button>
                        </div>
                        <p className="text-xs text-slate-700 whitespace-pre-wrap">{c.text}</p>
                      </div>
                    ))}
                  </div>
                </details>
              )}

              {/* Documentación del reporte: alta, estatus, comentario y baja. */}
              {(
                <div>
                  <p className="text-xs font-black text-slate-700 uppercase tracking-widest mb-3">Documentación · estatus y comentario</p>
                  {docDrafts.length === 0 && <p className="text-xs text-slate-400 mb-2">Sin documentos registrados. Agrega los que pide el contrato (EEFF, Buró, opinión SAT, evidencias…).</p>}
                  <div className="space-y-2">
                    {docDrafts.map((doc, index) => (
                      <div key={doc.id || index} className="rounded-xl border border-slate-200 bg-white p-3">
                        <div className="flex flex-wrap items-center gap-3 mb-2">
                          <span className="text-sm font-bold text-slate-800 flex-1 min-w-48">{doc.name}</span>
                          <span className="text-xs text-slate-500">{doc.date} · {doc.periodicity}</span>
                          <select
                            value={doc.isCompliant ? 'si' : 'no'}
                            onChange={e => saveDocs(docDrafts.map((d, i) => i === index ? { ...d, isCompliant: e.target.value === 'si' } : d))}
                            className="text-xs font-bold border border-slate-200 rounded-lg px-2 py-1 bg-slate-50"
                          >
                            <option value="si">Cumple</option>
                            <option value="no">No cumple</option>
                          </select>
                          <button type="button" onClick={() => { if (confirm(`¿Quitar «${doc.name}» de la documentación?`)) saveDocs(docDrafts.filter((_, i) => i !== index)); }} className="text-xs font-bold text-slate-500 hover:text-rose-700">
                            Quitar
                          </button>
                          {doc.comments && (
                            <button type="button" onClick={() => saveDocs(docDrafts.map((d, i) => i === index ? { ...d, comments: '' } : d))} className="text-xs font-bold text-rose-600 hover:text-rose-700">
                              Borrar comentario
                            </button>
                          )}
                        </div>
                        <DraftField
                          multiline
                          value={doc.comments || ''}
                          onCommit={v => saveDocs(docDrafts.map((d, i) => i === index ? { ...d, comments: v } : d))}
                          rows={2}
                          placeholder="Comentario del documento"
                          className="w-full bg-slate-50 border border-slate-200 rounded-lg px-3 py-2 text-xs text-slate-800 resize-y focus:outline-none focus:ring-2 focus:ring-indigo-400"
                        />
                      </div>
                    ))}
                  </div>
                  <div className="mt-3 flex flex-wrap items-end gap-2 rounded-xl border border-dashed border-slate-300 p-3">
                    <label className="flex-1 min-w-48 text-[10px] font-black text-slate-400 uppercase">Documento
                      <DraftField value={newDoc.name} onCommit={v => setNewDoc(prev => ({ ...prev, name: v }))} onDraft={v => { if (!v.trim() !== !newDoc.name.trim()) setNewDoc(prev => ({ ...prev, name: v })); }} placeholder="Ej. Estados financieros internos" className="mt-1 w-full bg-slate-50 border border-slate-200 rounded-lg px-2 py-1.5 text-xs text-slate-800 normal-case font-normal" />
                    </label>
                    <label className="text-[10px] font-black text-slate-400 uppercase">Fecha
                      <input type="month" value={newDoc.date} onChange={e => setNewDoc({ ...newDoc, date: e.target.value })} className="mt-1 block bg-slate-50 border border-slate-200 rounded-lg px-2 py-1.5 text-xs text-slate-800" />
                    </label>
                    <label className="text-[10px] font-black text-slate-400 uppercase">Periodicidad
                      <select value={newDoc.periodicity} onChange={e => setNewDoc({ ...newDoc, periodicity: e.target.value })} className="mt-1 block bg-slate-50 border border-slate-200 rounded-lg px-2 py-1.5 text-xs text-slate-800">
                        {['Mensual', 'Bimestral', 'Trimestral', 'Semestral', 'Anual', 'Por evento'].map(p => <option key={p}>{p}</option>)}
                      </select>
                    </label>
                    <label className="text-[10px] font-black text-slate-400 uppercase">Estatus
                      <select value={newDoc.isCompliant ? 'si' : 'no'} onChange={e => setNewDoc({ ...newDoc, isCompliant: e.target.value === 'si' })} className="mt-1 block bg-slate-50 border border-slate-200 rounded-lg px-2 py-1.5 text-xs text-slate-800">
                        <option value="si">Cumple</option>
                        <option value="no">No cumple</option>
                      </select>
                    </label>
                    <button
                      type="button"
                      disabled={!newDoc.name.trim() || !newDoc.date}
                      onClick={() => { saveDocs([...docDrafts, { id: `doc_${Date.now()}`, name: newDoc.name.trim(), date: newDoc.date, periodicity: newDoc.periodicity, isCompliant: newDoc.isCompliant, comments: '' }]); setNewDoc({ ...newDoc, name: '' }); }}
                      className="text-xs font-bold bg-indigo-600 disabled:bg-indigo-300 text-white rounded-lg px-3 py-2"
                    >
                      Agregar documento
                    </button>
                  </div>
                </div>
              )}

              {/* Condition comments */}
              {condCovenants.length > 0 && (
                <div>
                  <p className="text-xs font-black text-slate-700 uppercase tracking-widest mb-4">Estado y Comentario por Condición</p>
                  <div className="space-y-3">
                    {condCovenants.map(cov => {
                      const currentStatus = cov.monitoringPaused ? 'PAUSADO' : condStatuses[cov.id] || 'SIN_DATO';
                      const isHacer = cov.type === 'hacer';
                      return (
                        <div key={cov.id} className={`rounded-xl border p-4 ${isHacer ? 'bg-emerald-50 border-emerald-200' : 'bg-rose-50 border-rose-200'}`}>
                          <div className="flex items-start gap-3">
                            <div className="flex-1 min-w-0">
                              <div className="flex items-center gap-2 mb-2 flex-wrap">
                                <span className={`text-[10px] font-black px-1.5 py-0.5 rounded ${isHacer ? 'bg-emerald-200 text-emerald-900' : 'bg-rose-200 text-rose-900'}`}>
                                  {isHacer ? 'HACER' : 'NO HACER'}
                                </span>
                                <p className="text-xs font-semibold text-slate-800 flex-1">{cov.name}</p>
                              </div>
                              {cov.description && cov.description !== cov.name && (
                                <p className="text-xs text-slate-500 mb-2 leading-relaxed">{cov.description.slice(0, 120)}{cov.description.length > 120 ? '...' : ''}</p>
                              )}
                              <div className="flex items-center gap-3 mb-2">
                                <p className="text-xs font-bold text-slate-600">Estado:</p>
                                {((cov.monitoringPaused ? ['PAUSADO'] : ['CUMPLE', 'ALERTA', 'INCUMPLE']) as CondStatus[]).map(s => (
                                  <button
                                    key={s}
                                    onClick={() => setCondStatuses(prev => ({ ...prev, [cov.id]: s }))}
                                    className={`text-xs font-black px-3 py-1 rounded-lg border transition-all ${
                                      currentStatus === s
                                        ? s === 'CUMPLE' ? 'bg-emerald-600 text-white border-emerald-600'
                                          : s === 'ALERTA' ? 'bg-amber-500 text-white border-amber-500'
                                          : 'bg-rose-600 text-white border-rose-600'
                                        : 'bg-white text-slate-500 border-slate-200 hover:border-slate-300'
                                    }`}
                                  >
                                    {s}
                                  </button>
                                ))}
                              </div>
                              <DraftField
                                multiline
                                value={condComments[cov.id] || ''}
                                onCommit={v => { void handleCondBlur(cov.id, v); }}
                                rows={2}
                                placeholder={`Comentario de la empresa sobre esta condición... (ej: Se entregó evidencia el DD/MM/AAAA, pendiente verificar...)`}
                                className="w-full bg-white border border-slate-200 rounded-lg px-3 py-2 text-xs text-slate-800 resize-y focus:outline-none focus:ring-2 focus:ring-indigo-400 transition-all placeholder:text-slate-300"
                              />
                            </div>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </div>
              )}
            </div>
          )}
        </div>
      )}

      {!reportMonitored && <div className="w-full max-w-5xl rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-900 print:hidden">
        {selectedReportTransaction?.monitoringPaused ? 'Esta facility está terminada y su monitoreo está pausado.' : 'El cliente no está activo y su monitoreo está pausado.'} Selecciona una facility en monitoreo para evaluar sus indicadores.
      </div>}

      {/* ── PAGE 1 ────────────────────────────────────────────────────────────── */}
      <div
        ref={page1Ref}
        id="pdf-page-1"
        className={`${pageClass} shadow-2xl mb-4`}
        style={{ ...reportPageStyle, minHeight: 1091 }}
      >
        <div style={{ width: '100%', minHeight: 1027, display: 'flex', flexDirection: 'column', gap: 0 }}>
          {/* Header */}
          <div style={{ display: 'grid', gridTemplateColumns: '80px minmax(0, 1fr) 80px', alignItems: 'center', marginBottom: 24, width: '100%', minHeight: 80 }}>
            <div style={{ ...vc, width: 80, height: 80, justifyContent: 'flex-start', overflow: 'hidden' }}>
              {client.logoLeft ? (
                <img src={client.logoLeft} alt="Logo Left" style={{ maxWidth: '100%', maxHeight: '100%', objectFit: 'contain' }} />
              ) : (
                <div style={{ fontSize: 12, fontWeight: 900, color: '#334155' }}>{client.name.split(' ')[0] || ''}</div>
              )}
            </div>
            <div style={{ ...vccCol }}>
              <h1 style={{ fontSize: 23, fontWeight: 900, color: '#0018E6', borderBottom: '4px solid #0018E6', paddingBottom: 10, textTransform: 'uppercase', display: 'inline-block', lineHeight: 1.3, margin: 0 }}>
                Axcess Brief
              </h1>
            </div>
            <div style={{ ...vc, width: 80, height: 80, justifyContent: 'flex-end', overflow: 'hidden' }}>
              {client.logoRight ? (
                <img src={client.logoRight} alt="Logo Right" style={{ maxWidth: '100%', maxHeight: '100%', objectFit: 'contain' }} />
              ) : (
                <span style={{ color: '#0018E6', fontSize: 40, fontWeight: 900, lineHeight: 1 }}>A</span>
              )}
            </div>
          </div>

          {/* Info Grid */}
          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr 1fr', gap: 12, marginBottom: 16 }}>
            <div style={{ gridColumn: '1 / 3', display: 'flex', flexDirection: 'column', gap: 4 }}>
              {[
                { label: 'Acreditado', value: commercialName },
                ...(showContractFooter ? [{ label: 'Contrato', value: selectedContractLabel }] : []),
                { label: 'Score AXCESS', value: client.score || 'N/A' },
                { label: 'Tipo de Crédito', value: selectedCreditTypeLabel },
              ].map(({ label, value }) => (
                <div key={label} style={{ ...vc, minHeight: 34 }}>
                  <div style={{ ...vcc, width: 112, minWidth: 112, backgroundColor: '#0018E6', color: 'white', padding: '6px 12px', fontSize: 9, fontWeight: 900, textTransform: 'uppercase', letterSpacing: '0.05em', alignSelf: 'stretch' }}>
                    {label}
                  </div>
                  <div style={{ ...vcc, flex: 1, minWidth: 0, overflowWrap: 'anywhere', border: '1px solid #e2e8f0', padding: '6px 12px', fontSize: 12, fontWeight: 700, alignSelf: 'stretch', textAlign: 'center' }}>
                    {value}
                  </div>
                </div>
              ))}
            </div>
            <div style={{ ...vccCol, backgroundColor: '#0018E6', color: 'white', borderRadius: 12, padding: 12, minHeight: 96 }}>
              <span style={{ fontSize: 7, fontWeight: 900, textTransform: 'uppercase', letterSpacing: '0.1em', opacity: 0.7 }}>Periodo de Monitoreo</span>
              <span style={{ fontSize: 18, fontWeight: 900, marginTop: 4 }}>{periodLabel(reportPeriod)}</span>
            </div>
          </div>

          {/* Stats Row */}
          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr 1fr', gap: 12, marginBottom: 16 }}>
            {[
              { label: 'Atrasos (12 meses)', value: `${facilityDefaultStats ? facilityDefaultStats.count : client.defaultFrequency12m || 0}` },
              { label: 'Días incumplimiento', value: `${facilityDefaultStats ? facilityDefaultStats.maxDays : client.maxDefaultDays || 0}` },
              { label: `Monto máximo (${selectedCurrency})`, value: fmtMoney(facilityDefaultStats ? facilityDefaultStats.maxAmount : client.maxDefaultAmount || 0, selectedCurrency) },
            ].map(({ label, value }) => (
              <div key={label} style={{ ...vccCol, border: '1px solid #e2e8f0', borderRadius: 12, padding: 8, textAlign: 'center' }}>
                <span style={{ fontSize: 7, fontWeight: 900, color: '#94a3b8', textTransform: 'uppercase', letterSpacing: '0.1em', display: 'block', marginBottom: 2 }}>{label}</span>
                <span style={{ fontSize: 16, fontWeight: 900, color: '#0066E6' }}>{value}</span>
              </div>
            ))}
          </div>

          {/* Balances */}
          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 12, marginBottom: 24 }}>
            <div style={{ ...vc, justifyContent: 'space-between', border: '1px solid #0018E6', borderRadius: 12, padding: '6px 12px', backgroundColor: '#f8fafc', minHeight: 36 }}>
              <span style={{ fontSize: 9, fontWeight: 900, textTransform: 'uppercase', letterSpacing: '0.05em', color: '#0066E6' }}>Saldo Inicial ({selectedCurrency})</span>
              <span style={{ fontSize: 12, fontWeight: 900, fontFamily: 'monospace', color: '#0066E6' }}>{fmtMoney(selectedCreditLineAmount, selectedCurrency)}</span>
            </div>
            <div style={{ ...vc, justifyContent: 'space-between', border: '1px solid #0018E6', borderRadius: 12, padding: '6px 12px', backgroundColor: '#0018E6', color: 'white', minHeight: 36 }}>
              <span style={{ fontSize: 9, fontWeight: 900, textTransform: 'uppercase', letterSpacing: '0.05em' }}>Saldo Actual ({selectedCurrency})</span>
              <span style={{ fontSize: 12, fontWeight: 900, fontFamily: 'monospace' }}>{fmtMoney(facilityBalance ?? client.currentDue ?? 0, selectedCurrency)}</span>
            </div>
          </div>

          {/* Cobranza */}
          {paymentHistory.length > 0 && blockVisible('payment') && (
          <div style={{ marginBottom: 24, ...blockStyle('payment') }}>
            <h3 style={{ fontSize: 12, fontWeight: 900, textTransform: 'uppercase', letterSpacing: '0.1em', color: '#0066E6', margin: '0 0 16px 0' }}>Cobranza</h3>
            <table style={{ width: '100%', borderCollapse: 'collapse' }}>
              <thead>
                <tr>
                  <th style={{ width: 112 }} />
                  {paymentHistory.map(h => <th key={h.month} style={{ ...tdVC, border: '1px solid #e2e8f0', backgroundColor: '#f8fafc', padding: '10px 4px', fontSize: 11, fontWeight: 900, textTransform: 'uppercase' }}>{periodLabel(h.month)}</th>)}
                </tr>
              </thead>
              <tbody>
                <tr>
                  <td style={{ ...tdVC, padding: '14px 4px', fontSize: 11, fontWeight: 900, color: '#64748b', textTransform: 'uppercase' }}>Capital</td>
                  {paymentHistory.map(h => (
                    <TD key={h.month} style={{ ...cellCStyle }}>
                      {reportMonitored ? <StatusCircle status={h.principalStatus} /> : <span style={{ color: '#64748b', fontSize: 9 }}>Sin monitoreo</span>}
                      {showCapitalAmounts && h.principalAmount && <div style={{ marginTop: 4, fontSize: 7, fontFamily: 'monospace', fontWeight: 900, color: '#64748b' }}>{fmtMoney(h.principalAmount, selectedCurrency)}</div>}
                      {reportMonitored && !!h.principalDaysLate && <div style={{ marginTop: 2, fontSize: 7, fontWeight: 900, color: '#e11d48' }}>{h.principalDaysLate} {h.principalDaysLate === 1 ? 'día' : 'días'} de atraso</div>}
                    </TD>
                  ))}
                </tr>
                <tr>
                  <td style={{ ...tdVC, padding: '14px 4px', fontSize: 11, fontWeight: 900, color: '#64748b', textTransform: 'uppercase' }}>Intereses</td>
                  {paymentHistory.map(h => (
                    <TD key={h.month} style={{ ...cellCStyle }}>
                      {reportMonitored ? <StatusCircle status={h.interestStatus} /> : <span style={{ color: '#64748b', fontSize: 9 }}>Sin monitoreo</span>}
                      {h.interestAmount && <div style={{ marginTop: 4, fontSize: 7, fontFamily: 'monospace', fontWeight: 900, color: '#64748b' }}>{fmtMoney(h.interestAmount, selectedCurrency)}</div>}
                    </TD>
                  ))}
                </tr>
              </tbody>
            </table>
          </div>
        )}

        {/* Aforo */}
        {aforoHistory.length > 0 && blockVisible('aforo') && (
          <div style={{ marginBottom: 24, width: '100%', ...blockStyle('aforo') }}>
            <h3 style={{ fontSize: 9, fontWeight: 900, textTransform: 'uppercase', letterSpacing: '0.1em', color: '#0066E6', margin: '0 0 8px 0' }}>Aforo</h3>
            <table style={{ width: '100%', borderCollapse: 'collapse', tableLayout: 'fixed' }}>
              <thead><tr>
                <TH style={{ width: 112 }}>Requerido</TH>
                {aforoHistory.map(a => <TH key={a.month} style={{ textAlign: 'center' }}>{periodLabel(a.month)}</TH>)}
              </tr></thead>
              <tbody>
                <tr>
                  <TD style={{ width: 112, backgroundColor: '#0018E6', color: '#fff', textAlign: 'center', fontWeight: 900 }}>{fmtAforoValue(requiredAforo || '')}</TD>
                  {aforoHistory.map(a => {
                    // Inversionista: solo ✓ / ! / ✗ (! = hasta 10% abajo del requerido). Interno: la cifra con el estatus guardado.
                    const mark = investorAforoMark(a, requiredAforo);
                    const missingBreach = mark === 'sin_dato_incumple';
                    const shown = reportMode === 'interno' ? (missingBreach ? 'bad' : hasEvaluatedAforo(a) ? a.status : null) : (mark === 'sin_dato' ? null : mark === 'sin_dato_incumple' ? 'bad' : mark);
                    const muted = !reportMonitored || !shown;
                    return (
                      <TD key={a.month} style={{ ...cellCStyle, backgroundColor: muted ? '#f1f5f9' : shown === 'bad' ? '#fee2e2' : shown === 'warning' ? '#fef3c7' : '#dcfce7', fontFamily: 'monospace', fontWeight: 900, color: muted ? '#64748b' : shown === 'bad' ? '#e11d48' : shown === 'warning' ? '#b45309' : '#059669' }}>
                        {!reportMonitored ? (hasEvaluatedAforo(a) ? `${fmtAforoValue(a.value)} · Sin monitoreo` : 'Sin dato')
                          : missingBreach ? 'Sin dato'
                          : !hasEvaluatedAforo(a) ? 'Sin dato'
                          : reportMode === 'interno' ? <span style={{ fontWeight: 900, fontVariantNumeric: 'tabular-nums' }}>{fmtAforoValue(a.value)}</span>
                          : <AforoCircle status={shown as 'good' | 'warning' | 'bad'} />}
                      </TD>
                    );
                  })}
                </tr>
              </tbody>
            </table>
            {lastAforo && (
              <p style={{ fontSize: 8, color: '#64748b', margin: '6px 0 0 0' }}>
                Último aforo reportado: {periodLabel(lastAforo.month.slice(0, 7))}{reportMode === 'interno' ? ` · ${fmtAforoValue(lastAforo.value)} vs ${fmtAforoValue(requiredAforo || '')} requerido` : ''}.
                {reportMode !== 'interno' ? ' ✓ en o arriba del requerido · ! hasta 10% abajo · ✗ más de 10% abajo.' : ''}
              </p>
            )}
          </div>
        )}

        {/* Financial covenants */}
        {financialCovenants.length > 0 && blockVisible('financialCovenants') && (
          <div style={{ marginBottom: 24, width: '100%', ...blockStyle('financialCovenants') }}>
            <h3 style={{ fontSize: 12, fontWeight: 900, textTransform: 'uppercase', letterSpacing: '0.1em', color: '#0066E6', margin: '0 0 6px 0' }}>Indicadores Financieros</h3>
            {/* Sin nota de corte (pedido del usuario 2026-12-04); solo se avisa cuando no hay estados financieros. */}
            {!covenantCutPeriod && (
              <p style={{ fontSize: 9, color: '#64748b', margin: '0 0 10px 0' }}>
                Sin estados financieros ni loan tapes cargados hasta el periodo del reporte; los indicadores aparecen sin dato.
              </p>
            )}
            {covenantFrequencyGroups.map(group => (
              <div key={group.frequency} style={{ marginBottom: 12 }}>
                {covenantFrequencyGroups.length > 1 && (
                  <div style={{ fontSize: 8, fontWeight: 900, color: '#64748b', textTransform: 'uppercase', letterSpacing: '0.08em', margin: '0 0 5px 0' }}>
                    {frequencyLabels[group.frequency]}
                  </div>
                )}
                <table style={{ width: '100%', borderCollapse: 'collapse' }}>
                  <thead>
                    <tr>
                      <TH>Indicador</TH>
                      <TH style={{ textAlign: 'center', width: 82 }}>Requerido</TH>
                      {group.periods.map(period => <TH key={period} style={{ textAlign: 'center' }}>{periodLabel(period)}</TH>)}
                    </tr>
                  </thead>
                  <tbody>
                    {group.covenants.map((cov, i) => (
                      <tr key={cov.id} style={{ backgroundColor: i % 2 === 0 ? '#fff' : '#f8fafc' }}>
                        <TD>
                          <span style={{ fontWeight: 900, color: '#0070c9' }}>{cov.name}</span>
                          {(() => {
                            // Solo si el límite es mínimo o máximo (con la regla vigente del corte); la fórmula y los umbrales viven en la pestaña de covenants.
                            const op = resolveCovenantPeriod(cov, covenantCutPeriod || monitoringPeriod, covenantCutPeriod || monitoringPeriod).covenant.operator;
                            const kind = op === 'gte' || op === 'gt' ? 'Mínimo' : op === 'lte' || op === 'lt' ? 'Máximo' : '';
                            // «Índice de rentabilidad, mínimo»: el nombre en minúsculas con el tipo de límite.
                            const phrase = cov.name.charAt(0) + cov.name.slice(1).replace(/\b([A-ZÁÉÍÓÚÑ])([a-záéíóúñ]+)/g, (_, a: string, b: string) => a.toLowerCase() + b);
                            return kind ? <><br/><span style={{ fontSize: 7.5, fontWeight: 700, color: '#64748b' }}>{phrase}, {kind.toLowerCase()}</span></> : null;
                          })()}
                        </TD>
                        <TD style={{ ...cellCStyle, fontFamily: 'monospace', fontWeight: 900 }}>{formatCovenantRequirementAt(cov, covenantCutPeriod || monitoringPeriod)}</TD>
                        {group.periods.map(period => {
                          const statement = statementForMonth(period);
                          const { value, status } = covenantEvaluationByPeriod.get(`${cov.id}:${period}`) || evaluateCovenant(cov, [statement]);
                          const bg = status === 'PAUSADO' || status === 'SIN_DATO' || status === 'NO_APLICA' ? '#f1f5f9' : status === 'INCUMPLE' ? '#fee2e2' : status === 'ALERTA' ? '#fef3c7' : '#dcfce7';
                          return (
                            <TD key={period} style={{ ...cellCStyle, backgroundColor: bg, fontFamily: 'monospace', fontWeight: 900 }}>
                              {status === 'PAUSADO' || status === 'SIN_DATO' || status === 'NO_APLICA' ? <StatusPill status={status} /> : reportMode === 'interno' ? fmtCovenantValue(cov, value) : <AforoCircle status={status === 'INCUMPLE' ? 'bad' : status === 'ALERTA' ? 'warning' : 'good'} />}
                            </TD>
                          );
                        })}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ))}
          </div>
        )}

        {/* Documentation */}
        {blockVisible('documentation') && (
          <div style={{ marginBottom: 24, width: '100%', ...blockStyle('documentation') }}>
            <h3 style={{ fontSize: 12, fontWeight: 900, textTransform: 'uppercase', letterSpacing: '0.1em', color: '#0066E6', margin: '0 0 16px 0' }}>Documentación</h3>
            {!(client.documentation?.length) ? <p style={{ fontSize: 10.5, color: '#64748b', margin: 0 }}>Sin documentación registrada.</p> : (
            <table style={{ width: '100%', borderCollapse: 'collapse' }}>
              <thead>
                <tr>
                  <TH>Documento</TH>
                  <TH style={{ textAlign: 'center' }}>Fecha</TH>
                  <TH style={{ textAlign: 'center' }}>Periodicidad</TH>
                  <TH style={{ textAlign: 'center' }}>Status</TH>
                  <TH>Comentarios</TH>
                </tr>
              </thead>
              <tbody>
                {(client.documentation || []).map((doc, i) => (
                  <tr key={doc.id} style={{ backgroundColor: i % 2 === 0 ? '#fff' : '#f8fafc' }}>
                    <TD>{doc.name}</TD>
                    <TD style={{ ...cellCStyle }}>{doc.date.toUpperCase()}</TD>
                    <TD style={{ ...cellCStyle }}>{doc.periodicity}</TD>
                    <TD style={{ ...cellCStyle }}><BoolCircle val={doc.isCompliant} /></TD>
                    <TD>{doc.comments || '-'}</TD>
                  </tr>
                ))}
              </tbody>
            </table>
            )}
          </div>
        )}

        {/* Comentarios en la primera hoja, completos (si no caben, el PDF continúa en la hoja siguiente sin partir renglones). */}
        {blockVisible('opinion') && <section data-report-comments style={{ order: 900, margin: '16px 0 12px', padding: '12px 14px', border: '1px solid #cbd5e1', borderRadius: 8, backgroundColor: '#f8fbff' }}>
          <h3 style={{ ...sectionTitle, margin: '0 0 8px', fontSize: 11 }}>Comentarios del analista · {periodLabel(monitoringPeriod)}</h3>
          {reportComment.analyst
            ? reportComment.analyst.split(/\n\s*\n/).map((paragraph, i) => <p key={i} style={{ fontSize: 10.5, lineHeight: 1.55, color: '#334155', whiteSpace: 'pre-wrap', margin: '0 0 8px' }}>{paragraph.trim()}</p>)
            : !reportComment.cartera && <p style={{ fontSize: 10.5, color: '#64748b', margin: 0 }}>Sin comentarios del analista para este periodo.</p>}
          {reportComment.cartera && <>
            {reportComment.analyst && <div style={{ fontSize: 8, fontWeight: 900, color: '#0066E6', textTransform: 'uppercase', letterSpacing: '0.08em', margin: '6px 0 4px' }}>Cartera</div>}
            {reportComment.cartera.split(/\n\s*\n/).map((paragraph, i) => <p key={`c${i}`} style={{ fontSize: 10.5, lineHeight: 1.55, color: '#334155', whiteSpace: 'pre-wrap', margin: '0 0 8px' }}>{paragraph.trim()}</p>)}
          </>}
        </section>}

        <ReportFooter firstPage />
        </div>
      </div>

      {blockVisible('institutionalLiabilities') && (
        <div ref={liabilitiesRef} data-report-page="supplemental" data-report-block="institutionalLiabilities" className="pdf-page" style={{ ...reportPageStyle, order: block('institutionalLiabilities').order }}>
          <div style={{ fontSize: 20, fontWeight: 900, marginBottom: 20 }}>{commercialName} · Pasivos Institucionales</div>
          {institutionalLiabilities.length === 0 && <p>Sin pasivos institucionales registrados.</p>}
        {/* Institutional liabilities */}
        {institutionalLiabilities.length > 0 && blockVisible('institutionalLiabilities') && (
          <div style={{ ...sectionCard, ...blockStyle('institutionalLiabilities') }}>
            <div style={sectionKicker}>Fondeo</div>
            <div style={sectionTitle}>Pasivos Institucionales</div>
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(4, 1fr)', gap: 8, marginBottom: 10 }}>
              {[
                { label: 'Saldo Total', value: formatLiabilityMoney(liabilitiesSummary.totalCurrentBalance) },
                { label: 'Tasa Pond.', value: formatLiabilityPercent(liabilitiesSummary.weightedAverageRate) },
                { label: 'Acreedores', value: String(liabilitiesSummary.lenderCount) },
                { label: '<= 12 meses', value: formatLiabilityMoney(liabilitiesSummary.shortTermBalance) },
              ].map(item => (
                <div key={item.label} style={{ border: '1px solid #e2e8f0', borderRadius: 8, padding: 8, backgroundColor: '#f8fafc' }}>
                  <div style={{ fontSize: 7, fontWeight: 900, color: '#94a3b8', textTransform: 'uppercase', letterSpacing: '0.08em' }}>{item.label}</div>
                  <div style={{ fontSize: 12, fontWeight: 900, color: '#0f172a', marginTop: 2 }}>{item.value}</div>
                </div>
              ))}
            </div>
            {liabilityConcentration.some(row => row.currentBalance < 0) ? <ReportBars title="Saldos por acreedor" items={liabilityConcentration.map(row => ({label:row.key,value:row.currentBalance}))} /> : <ReportComposition title="Quién financia al cliente" items={liabilityConcentration.map(row => ({label:row.key,value:row.currentBalance}))} />}
            <ReportBars title="Calendario de vencimientos del fondeo" items={liabilityMaturityLadder.map(row => ({label:row.year === 0 ? 'Sin fecha registrada' : String(row.year),value:row.currentBalance}))} />
            {includeDetails && <div>            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10, marginBottom: 10 }}>
              <table style={{ width: '100%', borderCollapse: 'collapse' }}>
                <thead>
                  <tr>
                    <TH>Acreedor</TH>
                    <TH style={{ textAlign: 'right' }}>Saldo</TH>
                    <TH style={{ textAlign: 'center' }}>%</TH>
                  </tr>
                </thead>
                <tbody>
                  {liabilityConcentration.map((row, index) => (
                    <tr key={row.key} style={{ backgroundColor: index % 2 === 0 ? '#fff' : '#f8fafc' }}>
                      <TD>{row.key}</TD>
                      <TD style={{ textAlign: 'right', fontFamily: 'monospace', fontWeight: 700 }}>{formatLiabilityMoney(row.currentBalance)}</TD>
                      <TD style={{ textAlign: 'center', fontFamily: 'monospace', fontWeight: 700 }}>{formatLiabilityPercent(row.pctOfTotal)}</TD>
                    </tr>
                  ))}
                </tbody>
              </table>
              <table style={{ width: '100%', borderCollapse: 'collapse' }}>
                <thead>
                  <tr>
                    <TH>Año</TH>
                    <TH style={{ textAlign: 'right' }}>Saldo</TH>
                    <TH style={{ textAlign: 'center' }}>Facilities</TH>
                  </tr>
                </thead>
                <tbody>
                  {liabilityMaturityLadder.map((row, index) => (
                    <tr key={row.year} style={{ backgroundColor: index % 2 === 0 ? '#fff' : '#f8fafc' }}>
                      <TD>{row.year === 0 ? 'Sin fecha' : row.year}</TD>
                      <TD style={{ textAlign: 'right', fontFamily: 'monospace', fontWeight: 700 }}>{formatLiabilityMoney(row.currentBalance)}</TD>
                      <TD style={{ textAlign: 'center', fontFamily: 'monospace', fontWeight: 700 }}>{row.count}</TD>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
</div>}
            {(
              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8 }}>
                {liabilityInsights.slice(0, 4).map((item, index) => {
                  const color = item.severity === 'critical' ? '#991b1b' : item.severity === 'warning' ? '#92400e' : '#334155';
                  const bg = item.severity === 'critical' ? '#fee2e2' : item.severity === 'warning' ? '#fef3c7' : '#f8fafc';
                  return (
                    <div key={`${item.title}-${index}`} style={{ border: `1px solid ${color}30`, borderRadius: 8, padding: 8, backgroundColor: bg }}>
                      <div style={{ fontSize: 8, fontWeight: 900, color, textTransform: 'uppercase', letterSpacing: '0.06em' }}>{item.title}</div>
                      <div style={{ fontSize: 8, color: '#334155', lineHeight: 1.4, marginTop: 4 }}>{item.detail}</div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        )}

          <ReportFooter />
        </div>
      )}

      {/* ── PAGE 2: Conditions with status + commentary ───────────────────────── */}
      {blockVisible('conditions') && (
        <div
          data-report-block="conditions"
          ref={condRef}
          className="pdf-page"
          style={{ ...reportPageStyle, order: block('conditions').order }}
        >
          <div style={{ ...vc, gap: 14, marginBottom: 24 }}>
            {client.logoLeft && <img src={client.logoLeft} alt={commercialName} style={{ width: 46, height: 46, objectFit: 'contain' }} />}
            <div>
              <div style={{ fontSize: 24, fontWeight: 900, color: '#020617', letterSpacing: '-0.04em', lineHeight: 1 }}>{commercialName}</div>
              <div style={{ fontSize: 12, fontWeight: 900, color: '#6b98ff', marginTop: 5 }}>Condiciones Contractuales</div>
            </div>
          </div>

          {condCovenants.length === 0 && <p style={{ fontSize: 11, color: '#64748b' }}>Sin condiciones de hacer o no hacer registradas para esta facility.</p>}
          {condCovenants.length > 0 && (() => {
            const statusOf = (cov: Covenant_DB): CondStatus => cov.monitoringPaused ? 'PAUSADO' : condStatuses[cov.id] || 'SIN_DATO';
            const count = (status: CondStatus) => condCovenants.filter(c => statusOf(c) === status).length;
            const shortText = (text = '', max = 230) => text.length > max ? `${text.slice(0, max).replace(/\s+\S*$/, '')}…` : text;
            const table = (title: string, items: Covenant_DB[]) => items.length > 0 && (
              <div style={{ marginBottom: 20 }}>
                <h3 style={{ ...sectionTitle, margin: '0 0 8px' }}>{title} ({items.length})</h3>
                <table style={{ width: '100%', borderCollapse: 'collapse', tableLayout: 'fixed' }}>
                  <thead>
                    <tr>
                      <TH style={{ width: 62, textAlign: 'center' }}>Estatus</TH>
                      <TH>Condición</TH>
                    </tr>
                  </thead>
                  <tbody>
                    {items.map((cov, i) => {
                      const status = statusOf(cov);
                      const description = (cov.description || '').trim();
                      const comment = (condComments[cov.id] || '').trim();
                      return (
                        <tr key={cov.id} style={{ backgroundColor: status === 'INCUMPLE' ? '#fff1f2' : i % 2 === 0 ? '#ffffff' : '#f8fafc' }}>
                          <TD style={{ textAlign: 'center', padding: '7px 4px' }}><ConditionMark status={status} /></TD>
                          <TD style={{ padding: '7px 8px' }}>
                            <div style={{ fontSize: 9.5, fontWeight: 900, color: '#0f172a' }}>{cov.name}</div>
                            {description && description !== cov.name && <div title={description} style={{ fontSize: 8, color: '#64748b', marginTop: 2, lineHeight: 1.4 }}>{shortText(description, 220)}</div>}
                            {comment && <div style={{ fontSize: 8.5, color: '#1e293b', marginTop: 4, lineHeight: 1.45 }}><b>Comentario:</b> {comment}</div>}
                          </TD>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            );
            return (
              <>
                <ReportKpis items={[
                  { label: 'Cumplen', value: String(count('CUMPLE')), color: '#059669' },
                  { label: 'Incumplen', value: String(count('INCUMPLE')), color: '#e11d48' },
                  { label: 'En alerta', value: String(count('ALERTA')), color: '#d97706' },
                  { label: 'Total obligaciones', value: String(condCovenants.length), note: `${hacerCovenants.length} hacer · ${noHacerCovenants.length} no hacer` },
                ]} />
                {table('Obligaciones de hacer', hacerCovenants)}
                {table('Obligaciones de no hacer', noHacerCovenants)}
              </>
            );
          })()}
          <ReportFooter />
        </div>
      )}

      <ClientReportSections key={client.id} includeDetails={includeDetails} client={client} transactions={transactions} statements={statements} covenants={covenants} loanTapes={loanTapes} customFields={customFields} institutionalLiabilities={institutionalLiabilities} monitoringPeriod={monitoringPeriod} reportTransactionId={activeReportTransactionId} financialView={financialView} measurementConfig={covenantMeasurementConfig} visible={blockVisible} order={id => block(id).order} pageStyle={reportPageStyle} footer={<ReportFooter />} onReady={handleExtrasReady} />

      {/* Aforo histórico: sólo observaciones registradas, sin cifras de ejemplo. */}
      {blockVisible('aforo') && <div ref={elegibilidadRef} data-report-block="aforo" className="pdf-page" style={{ ...reportPageStyle, order: block('aforo').order }}>
        <div style={{ fontSize: 24, fontWeight: 900, color: '#020617', marginBottom: 20 }}>{commercialName}</div>
        <div style={{ ...sectionTitle, marginBottom: 8 }}>Aforo</div>
        <AforoReportPage client={client} covenants={covenants} transactionId={activeReportTransactionId || ''} facilityName={transactions.find(t => t.id === activeReportTransactionId)?.name || ''}
          monitoringPeriod={monitoringPeriod.slice(0, 7)} history={allScopedAforoHistory} includeDetails={includeDetails} mode={reportMode} onReady={setAforoReady} />
        <ReportFooter />
      </div>}

      {/* Conciliación respaldada por las fuentes del cliente; sin cifras de ejemplo. */}
      {blockVisible('dun') && <div ref={fiscalBuroRef} data-report-block="dun" className="pdf-page" style={{ ...reportPageStyle, order: block('dun').order }}>
        <div style={{ fontSize: 24, fontWeight: 900, color: '#020617', marginBottom: 20 }}>{commercialName}</div>
        <DunReportSummary client={client} statements={statements} liabilities={institutionalLiabilities} onReady={setDunReady} />
        <ReportFooter />
      </div>}


    </div>
  );
};

export default ClientReportView;
