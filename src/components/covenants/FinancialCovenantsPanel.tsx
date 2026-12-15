import { withFinancialCalculation } from '../../lib/financialCalculation';
import { financialMonitoringCalendar, isMissingFinancialStatement } from '../../lib/financialMonitoringCalendar';
import { tapePortfolioCached, TAPE_REFS } from '../../lib/tapePortfolioCache';
import { formatCovenantValue, withCovenantUnit, formatCovenantRequirement as requirementLabel } from '../../lib/covenantFormat';
import React, { useState, useEffect, useMemo, useRef } from 'react';
import { covenantStatusClass } from '../common/covenantStatusStyles';
import { useClientMonitored } from '../clients/MonitoringContext';
import { db, Covenant_DB, CovenantAnnotation, FinancialStatement_DB, Transaction } from '../../db/index';
import { Session } from '../../services/auth';
import { Plus, ChevronDown, ChevronRight, MessageCircle, Send, TrendingUp, CheckCircle, AlertTriangle, XCircle, X, Trash2, Download, FileText, Star, BarChart3, ArrowDownRight, ArrowUpRight, RefreshCw, Pin } from 'lucide-react';
import type { DefinedConcept } from '../../lib/export';
import { loadExportModule } from '../../lib/exportLoader';
import { accountOptions, buildCovenantAnalystInsight, evaluateCovenantAuto, evaluateCovenantForStatement, evaluateFormula, formulaLabel, getMetric, isPercentCovenant, isSelectedContractCovenant, rawAccountKey, resolveCovenantThreshold, standardRatioFormula, standardRatios, suggestedCovenants, MONTH_FLOW_PREFIX, NM_CAPITAL_NEGATIVO_DETAIL } from '../../lib/financialMetrics';
import { GlobalCovenantTemplate, loadOrgConsolidationRules, loadOrgGlobalCovenantTemplates } from '../../lib/accountConsolidation';
import { mergeFinancialCovenants, financialCovenantsForFacility, covenantCreationFacility, financialCovenantLabel, financialCovenantCopies } from '../../lib/financialCovenantScope';
import { covenantPerformanceReport, historicalCovenantResult } from '../../lib/covenantPerformanceReport';
import { facilityLife, type FacilityDisposition } from '../../lib/facilityLife';
import { parseNullableFinancialNumber } from '../../lib/numberParsing';
import CovenantPeriodRulesEditor from './CovenantPeriodRulesEditor';
import { resolveCovenantPeriod, withCovenantPeriodRules, type CovenantPeriodRule } from '../../lib/covenantPeriodRules';
import CovenantBuilder, { type CovenantBuilderSave } from './CovenantBuilder';
import { thresholdToStore } from '../../lib/covenantBuilder';
import { storedAlertMargin, withAlertMargin } from '../../lib/covenantAlert';
import { parseFormulaText } from '../../lib/formulaText';
import { finalizeFormulaTokens } from '../../lib/formulaBar';
import FormulaBarInput from '../common/FormulaBarInput';
import { buildFavoriteInsights, explainFormula, favoritesDefaultKey, favoritesSettingKey, indicatorKey, loadFavoriteKeys, summarizeFavorites, toggleFavorite, type FavoriteInsight } from '../../lib/indicatorInsights';

const FavButton: React.FC<{ active: boolean; onClick: () => void; size?: string }> = ({ active, onClick, size = 'w-4 h-4' }) => (
  <button
    type="button"
    onClick={e => { e.stopPropagation(); onClick(); }}
    title={active ? 'Quitar de mis favoritos' : 'Marcar como favorito: aparece primero en el storyline'}
    aria-pressed={active}
    className={`flex-shrink-0 rounded-lg p-1.5 transition-colors ${active ? 'bg-indigo-100 text-indigo-700' : 'text-slate-300 hover:bg-slate-100 hover:text-indigo-600'}`}
  >
    <Pin className={`${size} ${active ? 'fill-current' : ''}`} />
  </button>
);

const Sparkline: React.FC<{ series: Array<{ period: string; value: number | null }>; className?: string }> = ({ series, className = 'text-indigo-600' }) => {
  const pts = series.map((p, i) => ({ i, v: p.value })).filter((p): p is { i: number; v: number } => p.v !== null);
  if (pts.length < 2) return <span className="text-[10px] font-bold text-slate-300">sin serie</span>;
  const min = Math.min(...pts.map(p => p.v)); const max = Math.max(...pts.map(p => p.v)); const span = max - min || 1;
  const w = 84; const h = 26; const step = series.length > 1 ? w / (series.length - 1) : w;
  const path = pts.map((p, idx) => `${idx === 0 ? 'M' : 'L'}${(p.i * step).toFixed(2)},${(h - 3 - ((p.v - min) / span) * (h - 6)).toFixed(2)}`).join(' ');
  const last = pts[pts.length - 1];
  return (
    <svg width={w} height={h} viewBox={`0 0 ${w} ${h}`} className={className} aria-label="Tendencia de los últimos cortes">
      <path d={path} fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinejoin="round" strokeLinecap="round" />
      <circle cx={last.i * step} cy={h - 3 - ((last.v - min) / span) * (h - 6)} r="2.6" fill="currentColor" />
    </svg>
  );
};

const SEVERITY_STYLE: Record<FavoriteInsight['severity'], { label: string; chip: string; spark: string }> = {
  critico: { label: 'Crítico', chip: 'bg-rose-50 text-rose-700 border-rose-200', spark: 'text-rose-600' },
  atencion: { label: 'Atención', chip: 'bg-amber-50 text-amber-800 border-amber-200', spark: 'text-amber-600' },
  no_aplica: { label: 'No aplica', chip: 'bg-slate-100 text-slate-600 border-slate-200', spark: 'text-slate-400' },
  sin_dato: { label: 'Sin dato', chip: 'bg-slate-100 text-slate-600 border-slate-200', spark: 'text-slate-400' },
  ok: { label: 'En rango', chip: 'bg-emerald-50 text-emerald-700 border-emerald-200', spark: 'text-emerald-600' },
};

const nanoid = () => Math.random().toString(36).slice(2) + Date.now().toString(36);

interface Props {
  clientId: string;
  clientName?: string;
  transactions?: Transaction[];
  initialFacilityId?: string;
  onFacilityChange?: (facilityId: string) => void;
  session: Session;
  statements: FinancialStatement_DB[];
  onCovenantsChange: (covenants: Covenant_DB[]) => void;
}

const StatusBadge: React.FC<{ status: 'cumple' | 'alerta' | 'incumple' | 'sin_dato' | 'pausado' | 'no_aplica'; trackingOnly?: boolean }> = ({ status, trackingOnly = false }) => {
  const monitored = useClientMonitored();
  if (!monitored || status === 'pausado') {
    return <span className="flex items-center gap-1 text-xs font-black px-2.5 py-1 rounded-full border bg-slate-100 text-slate-500 border-slate-200">SIN MONITOREO</span>;
  }
  if (status === 'no_aplica') return <span className="text-xs font-black text-slate-500">NO APLICA</span>;
  if (trackingOnly) return <span className="text-xs font-black px-2.5 py-1 rounded-full border bg-slate-50 text-slate-500 border-slate-200">SEGUIMIENTO SIN LÍMITE</span>;
  const icons = {
    cumple: <CheckCircle className="w-3 h-3" />,
    alerta: <AlertTriangle className="w-3 h-3" />,
    incumple: <XCircle className="w-3 h-3" />,
    sin_dato: null,
    pausado: null,
    no_aplica: null,
  };
  return (
    <span className={`flex items-center gap-1 text-xs font-black px-2.5 py-1 rounded-full border ${covenantStatusClass(status)}`}>
      {icons[status]}{status === 'sin_dato' ? 'SIN DATO' : status.toUpperCase()}
    </span>
  );
};

interface FormData {
  name: string;
  formula: string;
  threshold: string;
  operator: 'gt' | 'lt' | 'gte' | 'lte' | 'none';
  description: string;
  numerator: string;
  denominator: string;
  expressionTokens: string[];
  selectedRef: string;
  numberValue: string;
  chatPrompt: string;
  chatResult: string;
  transactionId: string;
}

const EMPTY: FormData = { name: '', formula: '', threshold: '', operator: 'lte', description: '', numerator: '', denominator: '', expressionTokens: [], selectedRef: '', numberValue: '', chatPrompt: '', chatResult: '', transactionId: '' };

const inputClass = 'bg-slate-50 border border-slate-200 text-slate-900 rounded-xl px-3 py-2.5 text-sm focus:outline-none focus:ring-2 focus:ring-indigo-400 transition-all w-full';
const formulaBarClass = 'min-h-11 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 font-mono text-sm text-slate-900 shadow-inner';
const formulaToolButtonClass = 'h-9 min-w-9 rounded-md border border-slate-300 bg-white px-3 text-xs font-black text-slate-700 hover:bg-slate-50';
const clean = (v: string) => v.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9]+/g, ' ').trim();
const LOCAL_NOTES_KEY = 'finmonitor_pending_covenant_notes';
const hiddenStandardKey = (clientId: string) => `finmonitor_hidden_standard_covs_${clientId}`;
const contractCovenantsKey = (clientId: string) => `finmonitor_contract_covs_${clientId}`;
type CovenantMeasurementFrequency = 'mensual' | 'trimestral' | 'semestral' | 'anual';
type CovenantDisplayMode = 'auto' | 'number' | 'percent';
interface CovenantMeasurementConfig {
  frequency: CovenantMeasurementFrequency;
  startPeriod: string;
  displayMode?: CovenantDisplayMode;
  decimals?: number;
}
type CovenantMeasurementConfigMap = Record<string, CovenantMeasurementConfig>;
const covenantMeasurementKey = (clientId: string) => `finmonitor_covenant_measurement_${clientId}`;
const frequencyLabels: Record<CovenantMeasurementFrequency, string> = {
  mensual: 'Mensual',
  trimestral: 'Trimestral',
  semestral: 'Semestral',
  anual: 'Anual',
};

const distanceToLimit = (value: number | null, cov: Covenant_DB) => {
  const threshold = resolveCovenantThreshold(cov);
  if (value === null || threshold === null || cov.operator === 'none') return null;
  if (cov.operator === 'lte' || cov.operator === 'lt') return threshold - value;
  if (cov.operator === 'gte' || cov.operator === 'gt') return value - threshold;
  return null;
};

const riskToneFromDistance = (distance: number | null, status: 'cumple' | 'alerta' | 'incumple' | 'sin_dato' | 'pausado' | 'no_aplica') => {
  if (status === 'pausado') return 'Sin monitoreo';
  if (status === 'sin_dato') return 'Sin dato';
  if (status === 'incumple') return 'Incumple';
  if (distance === null) return 'Sin límite';
  if (status === 'alerta' || distance <= 0) return 'Presión alta';
  return 'Con holgura';
};

const deltaDirectionLabel = (delta: number | null) => {
  if (delta === null) return 'Sin comparativo';
  if (Math.abs(delta) < 0.000001) return 'Sin cambio';
  return delta > 0 ? 'Subió' : 'Bajó';
};

const periodStatusClass = (status: 'cumple' | 'alerta' | 'incumple' | 'sin_dato' | 'pausado' | 'no_aplica') => {
  return covenantStatusClass(status, 'period');
};

function loadLocalNotes(): Record<string, CovenantAnnotation[]> {
  try { return JSON.parse(localStorage.getItem(LOCAL_NOTES_KEY) || '{}'); } catch { return {}; }
}

function saveLocalNote(covenantId: string, note: CovenantAnnotation) {
  const all = loadLocalNotes();
  all[covenantId] = [...(all[covenantId] || []), note];
  localStorage.setItem(LOCAL_NOTES_KEY, JSON.stringify(all));
}

const FinancialCovenantsPanel: React.FC<Props> = ({ clientId, clientName = '', transactions = [], initialFacilityId = 'all', onFacilityChange, session, statements, onCovenantsChange }) => {
  const monitored = useClientMonitored();
  const [covenants, setCovenants] = useState<Covenant_DB[]>([]);
  const [dataLoading, setDataLoading] = useState(true);
  const [dataLoadError, setDataLoadError] = useState('');
  const dataRequest = useRef(0);
  const [annotations, setAnnotations] = useState<Record<string, CovenantAnnotation[]>>({});
  const [expanded, setExpanded] = useState<string | null>(null);
  const [showForm, setShowForm] = useState(false);
  const [form, setForm] = useState<FormData>(EMPTY);
  const [saving, setSaving] = useState(false);
  const [noteText, setNoteText] = useState<Record<string, string>>({});
  const [sendingNote, setSendingNote] = useState<string | null>(null);
  const [exporting, setExporting] = useState<'excel' | 'pdf' | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const [savingAction, setSavingAction] = useState<string | null>(null);
  const [actionNotice, setActionNotice] = useState<string>('');
  const [shareCovenant, setShareCovenant] = useState<Covenant_DB | null>(null);
  const [shareTargets, setShareTargets] = useState<string[]>([]);
  const [shareError, setShareError] = useState('');
  const [formulaPeriods, setFormulaPeriods] = useState<Record<string, string>>({});
  const [formulaDrafts, setFormulaDrafts] = useState<Record<string, string[]>>({});
  const [monthFlowDraft, setMonthFlowDraft] = useState<Record<string, boolean>>({});
  const [limitDrafts, setLimitDrafts] = useState<Record<string, { operator: Covenant_DB['operator']; threshold: string; alert?: string }>>({});
  const [chatDrafts, setChatDrafts] = useState<Record<string, { prompt: string; result: string }>>({});
  const [concepts, setConcepts] = useState<DefinedConcept[]>([]);
  const [globalTemplates, setGlobalTemplates] = useState<GlobalCovenantTemplate[]>([]);
  const [contractCovenants, setContractCovenants] = useState<string[]>([]);
  const [hiddenStandard, setHiddenStandard] = useState<string[]>([]);
  const [measurementConfig, setMeasurementConfig] = useState<CovenantMeasurementConfigMap>({});
  const [facilityFilter, setFacilityFilter] = useState<'all' | 'general' | string>(initialFacilityId);
  const changeFacility = (id: string) => { setFacilityFilter(id); onFacilityChange?.(id); };
  const [favorites, setFavorites] = useState<string[]>([]);
  const [fmap, setFmap] = useState({ open: false, query: '', onlyFav: false, onlyIssues: false });
  const notesEndRef = useRef<HTMLDivElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const allOrderedStatements = useMemo(
    () => [...statements].sort((a, b) => a.periodDate.localeCompare(b.periodDate)),
    [statements],
  );
  // Facility seleccionada: los indicadores se miden con los periodos de su vigencia (si ya terminó, se "remonta" a ellos).
  const [facilityDispositions, setFacilityDispositions] = useState<Record<string, FacilityDisposition[]>>({});
  const [facilityStages, setFacilityStages] = useState<Record<string, { pipelineStage?: string; closedAt?: string }>>({});
  useEffect(() => {
    db.getClientSetting<Record<string, FacilityDisposition[]>>(clientId, `finmonitor_transaction_dispositions_${clientId}`, {}).then(setFacilityDispositions).catch(() => undefined);
    db.getClientSetting<Record<string, { pipelineStage?: string; closedAt?: string }>>(clientId, `finmonitor_transaction_pipeline_meta_${clientId}`, {}).then(setFacilityStages).catch(() => undefined);
  }, [clientId]);
  const selectedFacility = transactions.find(tx => tx.id === facilityFilter) || null;
  const selectedLife = useMemo(
    () => (selectedFacility ? facilityLife({ ...selectedFacility, closedAt: facilityStages[selectedFacility.id]?.closedAt }, facilityDispositions[selectedFacility.id] || [], facilityStages[selectedFacility.id]?.pipelineStage) : null),
    [selectedFacility, facilityDispositions, facilityStages],
  );
  const orderedStatements = useMemo(
    () => financialMonitoringCalendar(allOrderedStatements, clientId, selectedLife, Object.keys(tapePortfolioCached(clientId) || {})),
    [allOrderedStatements, selectedLife, clientId],
  );
  const scopedStatements = useMemo(() => new Map(transactions.map(tx => [tx.id,
    financialMonitoringCalendar(allOrderedStatements, clientId, facilityLife({ ...tx, closedAt: facilityStages[tx.id]?.closedAt }, facilityDispositions[tx.id] || [], facilityStages[tx.id]?.pipelineStage), Object.keys(tapePortfolioCached(clientId) || {})),
  ])), [transactions, allOrderedStatements, facilityDispositions, facilityStages, clientId]);
  // Reutilizar el calendario: reconstruirlo por cada celda bloqueaba el selector de facility.
  const generalStatements = useMemo(() => financialMonitoringCalendar(allOrderedStatements, clientId, null, Object.keys(tapePortfolioCached(clientId) || {})), [allOrderedStatements, clientId]);
  const statementsForCovenant = (cov: Covenant_DB) => cov.transactionId ? scopedStatements.get(cov.transactionId) || [] : generalStatements;
  const editingPeriod = (cov: Covenant_DB) => {
    const periods = statementsForCovenant(cov);
    return periods.find(s => s.period === formulaPeriods[cov.id])?.period || periods.at(-1)?.period || '';
  };
  const statementsFingerprint = useMemo(
    () => allOrderedStatements
      .map(stmt => `${stmt.id}:${stmt.period}:${stmt.periodDate}:${stmt.rawLineItems.length}:${stmt.rawLineItems.map(item => `${item.name}:${item.value}:${item.statementType || ''}`).join('|')}`)
      .join('||'),
    [orderedStatements],
  );


  // Favorites belong to the analyst: stored per user, with the last choice as default for clients where none was set yet.
  useEffect(() => {
    let active = true;
    loadFavoriteKeys(clientId, session.userId).then(favs => { if (active) setFavorites(favs); }).catch(() => undefined);
    return () => { active = false; };
  }, [clientId, session.userId]);

  const toggleFav = (cov: Covenant_DB) => {
    const next = toggleFavorite(favorites, indicatorKey(cov));
    setFavorites(next);
    void db.setClientSetting(clientId, favoritesSettingKey(session.userId), next);
    try { localStorage.setItem(favoritesDefaultKey(session.userId), JSON.stringify(next)); } catch { /* storage blocked */ }
    void db.setOrgSetting(session.userId, favoritesDefaultKey(session.userId), next);
  };
  const isFav = (cov: Covenant_DB) => favorites.includes(indicatorKey(cov));

  const loadData = async () => {
    const request = ++dataRequest.current;
    setDataLoading(true); setDataLoadError('');
    try {
      await loadOrgConsolidationRules(session.userId);
      const [hidden, all] = await Promise.all([
        db.getClientSetting<string[]>(clientId, hiddenStandardKey(clientId), []),
        db.getCovenants(clientId),
      ]);
      if (request !== dataRequest.current) return false;
      const financial = all.filter(c => c.type === 'financial');
      setHiddenStandard(hidden); setCovenants(financial); onCovenantsChange(all);
      const annMap: Record<string, CovenantAnnotation[]> = {};
      const localNotes = loadLocalNotes();
      const remoteNotes = await db.getAnnotationsForCovenants(financial.map(cov => cov.id));
      if (request !== dataRequest.current) return false;
      for (const cov of financial) annMap[cov.id] = [...(remoteNotes[cov.id] || []), ...(localNotes[cov.id] || [])];
      setAnnotations(annMap);
      return true;
    } catch {
      if (request === dataRequest.current) setDataLoadError('No se pudieron cargar los indicadores completos. No se puede confirmar el monitoreo con esta carga.');
      return false;
    } finally { if (request === dataRequest.current) setDataLoading(false); }
  };

  const flashNotice = (message: string) => {
    setActionNotice(message);
    window.setTimeout(() => setActionNotice(''), 2200);
  };

  const refreshData = async () => {
    setRefreshing(true);
    try {
      if (await loadData()) flashNotice('Datos recalculados');
    } finally {
      setRefreshing(false);
    }
  };

  useEffect(() => { void loadData(); return () => { ++dataRequest.current; }; }, [clientId, statementsFingerprint]);
  useEffect(() => {
    db.getClientSetting<DefinedConcept[]>(clientId, `finmonitor_defined_concepts_${clientId}`, []).then(setConcepts);
  }, [clientId]);
  useEffect(() => {
    db.getClientSetting<string[]>(clientId, contractCovenantsKey(clientId), []).then(setContractCovenants);
  }, [clientId]);
  useEffect(() => {
    db.getClientSetting<CovenantMeasurementConfigMap>(clientId, covenantMeasurementKey(clientId), {}).then(setMeasurementConfig);
  }, [clientId]);
  useEffect(() => {
    let cancelled = false;
    loadOrgGlobalCovenantTemplates(session.userId).then(templates => {
      if (!cancelled) setGlobalTemplates(templates);
    });
    return () => { cancelled = true; };
  }, [session.userId, clientId, statementsFingerprint]);

  useEffect(() => {
    if (expanded && notesEndRef.current) notesEndRef.current.scrollIntoView({ behavior: 'smooth' });
  }, [expanded, annotations]);

  const handleBuilderSave = async (payload: CovenantBuilderSave) => {
    setSaving(true);
    try {
      const created = await db.createCovenant({
        clientId, transactionId: payload.transactionId || undefined, name: payload.name.trim(), type: 'financial', formula: payload.formula,
        threshold: payload.kind === 'none' ? '' : thresholdToStore(payload.limit, payload.unit), operator: payload.kind,
        description: withCovenantUnit(payload.description, payload.unit), isCustom: true,
      });
      // the unit the analyst picked decides how the covenant is displayed, instead of being guessed from its name
      const nextConfig = { ...measurementConfig, [created.id]: { frequency: 'mensual' as const, startPeriod: '', displayMode: (payload.unit === 'percent' ? 'percent' : 'number') as CovenantDisplayMode } };
      setMeasurementConfig(nextConfig);
      await db.setClientSetting(clientId, covenantMeasurementKey(clientId), nextConfig);
      if (payload.isContract) persistContractCovenants([...contractCovenants, ...contractKeysFor(created)]);
      setForm(EMPTY);
      setShowForm(false);
      await loadData();
      flashNotice(`Covenant «${created.name}» creado`);
      if (facilityFilter !== 'all') changeFacility(payload.transactionId || 'general');
    } catch (err: any) { alert(err.message); }
    finally { setSaving(false); }
  };

  const setManualStatus = async (cov: Covenant_DB, status: 'cumple' | 'alerta' | 'incumple' | 'auto') => {
    if ((!monitored || cov.monitoringPaused) && status !== 'auto' && status !== 'cumple') { alert('Cliente sin monitoreo: no se puede marcar incumplimiento ni alerta.'); return; }
    setSavingAction(`${cov.id}:status`);
    try {
      const real = await materialize(cov as Covenant_DB & { virtual?: boolean });
      const complianceStatus = status === 'auto' ? '' : `manual:${status}`;
      await db.updateCovenant(real.id, { complianceStatus });
      setCovenants(prev => {
        const exists = prev.some(item => item.id === real.id);
        return exists
          ? prev.map(item => item.id === real.id ? { ...item, complianceStatus } : item)
          : [...prev, { ...real, complianceStatus }];
      });
      flashNotice(status === 'auto' ? 'Modo automatico activado' : `Modo manual: ${status}`);
      await loadData();
    } finally {
      setSavingAction(null);
    }
  };

  const latestPeriod = orderedStatements.at(-1)?.period || '';
  const latestStatement = orderedStatements.at(-1);
  const transactionName = (transactionId?: string) => transactions.find(tx => tx.id === transactionId)?.name || '';

  const toggleExpanded = (cov: Covenant_DB) => {
    const latestPeriod = editingPeriod(cov);
    const cut = statementsForCovenant(cov).find(item => item.period === latestPeriod);
    const currentFormula = cut ? resolveCovenantPeriod(cov, cut.periodDate, cut.period).covenant.formula : cov.formula;
    const next = expanded === cov.id ? null : cov.id;
    setExpanded(next);
    if (next && !formulaDrafts[cov.id]?.length) {
      setFormulaDrafts(prev => ({
        ...prev,
        [cov.id]: tokensFromFormula(currentFormula),
      }));
    }
  };

  const tokensFromFormula = (formula?: string): string[] => {
    if (!formula) return [];
    if (formula.startsWith('expr:')) {
      try { return JSON.parse(formula.slice('expr:'.length)) as string[]; } catch { return []; }
    }
    if (formula.startsWith('ratio:')) {
      const [num, den] = formula.slice('ratio:'.length).split('/');
      return num && den ? [`ref:${num}`, '/', `ref:${den}`] : [];
    }
    return [];
  };

  const refsFromFormula = (formula?: string): string[] => {
    if (!formula) return [];
    if (formula.startsWith('expr:')) {
      try {
        return Array.from(new Set((JSON.parse(formula.slice('expr:'.length)) as string[])
          .filter(token => token.startsWith('ref:'))
          .map(token => token.slice(4))));
      } catch {
        return [];
      }
    }
    if (formula.startsWith('ratio:')) {
      const [num, den] = formula.slice('ratio:'.length).split('/');
      return [num, den].filter(Boolean);
    }
    const low = formula.toLowerCase();
    if (low.includes('deuda') && low.includes('ebitda')) return ['totalDebt', 'ebitda'];
    if (low.includes('dscr') || (low.includes('ebitda') && low.includes('interes'))) return ['ebitda', 'interestExpense'];
    if (low.includes('corriente')) return ['currentAssets', 'currentLiabilities'];
    if (low.includes('liquidez inmediata')) return ['cash', 'availableInvestments', 'currentLiabilities'];
    if (low.includes('roa')) return ['netIncome', 'totalAssets'];
    if (low.includes('roe')) return ['netIncome', 'equity'];
    if (low.includes('apalanc')) return ['banksFundsShortTerm', 'banksFundsLongTerm', 'totalAssets'];
    if (low.includes('capital')) return ['totalDebt', 'equity'];
    return [];
  };

  const tokenLabel = (token: string) => {
    if (token.startsWith('ref:')) return labelMap[token.slice(4)] || token.slice(4);
    if (token.startsWith('num:')) return token.slice(4);
    return token;
  };

  const saveFormula = async (cov: Covenant_DB, scope: 'global' | 'period') => {
    const latestPeriod = editingPeriod(cov);
    // Un "-" al inicio o tras otro operador (desde los botones) se guarda como "-1 *"; el evaluador no tiene menos unario.
    const finalized = finalizeFormulaTokens(formulaDrafts[cov.id] || []);
    const tokens = finalized.errors.length ? formulaDrafts[cov.id] || [] : finalized.tokens;
    if (tokens.length === 0) return;
    setSavingAction(`${cov.id}:formula:${scope}`);
    try {
      const real = await materialize(cov as Covenant_DB & { virtual?: boolean });
      const formula = `expr:${JSON.stringify(tokens)}`;
      const updates: Partial<Covenant_DB> = scope === 'global'
        ? { formula }
        : latestPeriod
          ? { formulaByPeriod: { ...(real.formulaByPeriod || {}), [latestPeriod]: formula } }
          : {};
      if (Object.keys(updates).length === 0) return;
      await db.updateCovenant(real.id, updates);
      setCovenants(prev => {
        const exists = prev.some(item => item.id === real.id);
        return exists
          ? prev.map(item => item.id === real.id ? { ...item, ...updates } : item)
          : [...prev, { ...real, ...updates }];
      });
      flashNotice(scope === 'global' ? 'Formula global guardada' : `Formula guardada para ${latestPeriod}`);
      await loadData();
    } finally {
      setSavingAction(null);
    }
  };

  const clearPeriodFormula = async (cov: Covenant_DB) => {
    const latestPeriod = editingPeriod(cov);
    if (!latestPeriod) return;
    setSavingAction(`${cov.id}:clear-period`);
    const next = { ...(cov.formulaByPeriod || {}) };
    delete next[latestPeriod];
    try {
      await db.updateCovenant(cov.id, { formulaByPeriod: next });
      setCovenants(prev => {
        return prev.map(item => item.id === cov.id ? { ...item, formulaByPeriod: next } : item);
      });
      flashNotice(`Override de ${latestPeriod} removido`);
      await loadData();
    } finally {
      setSavingAction(null);
    }
  };

  const saveTransactionLink = async (cov: Covenant_DB & { virtual?: boolean }, transactionId: string) => {
    setSavingAction(`${cov.id}:facility`);
    try {
      if (cov.virtual) await materialize({ ...cov, transactionId: transactionId || undefined });
      else await db.updateCovenant(cov.id, { transactionId: transactionId || null } as Partial<Covenant_DB>);
      await loadData();
      if (facilityFilter !== 'all') changeFacility(transactionId || 'general');
      flashNotice(`Indicador asignado a ${transactionName(transactionId) || 'General del cliente'}.`);
    } catch (error: any) {
      flashNotice(`No se pudo cambiar la asignación: ${error.message}`);
    } finally {
      setSavingAction(null);
    }
  };

  const shareWithFacilities = async () => {
    if (!shareCovenant) return;
    setSavingAction('share');
    setShareError('');
    let created = 0;
    try {
      const latest = await db.getCovenants(clientId);
      const drafts = financialCovenantCopies(shareCovenant, shareTargets, transactions, latest);
      for (const draft of drafts) { await db.createCovenant(draft); created++; }
      await loadData();
      flashNotice(`Indicador aplicado a ${created} transacción${created === 1 ? '' : 'es'}. Cada una conserva su límite y monitoreo.`);
      setShareCovenant(null);
    } catch (error: any) {
      setShareError(`${created ? `Se guardaron ${created} aplicaciones. ` : ''}${error.message}`);
      if (created) await loadData();
    } finally { setSavingAction(null); }
  };

  const {
    options, standardVirtuals, allDisplayCovenants, displayCovenants, covenantRows,
    breachedCount, warningCount, calculatedCount, latestPerformance, analystInsight,
    deteriorationCount, bettermentCount, noDataPerformanceCount,
    covenantById, storylineRows, suggestions, globalSuggestions, mappedOptions, labelMap,
    performanceById,
  } = useMemo(() => withFinancialCalculation(() => {
    const options = accountOptions(orderedStatements);
    const standardVirtuals = latestStatement
      ? standardRatios(latestStatement)
        .filter(r => !['revenue', 'ebitda'].includes(r.key))
        .filter(r => !hiddenStandard.includes(standardRatioFormula(r.key)))
        .map(r => {
          const formula = standardRatioFormula(r.key);
          const existing = covenants.find(c => !c.transactionId && c.formula === formula);
          return existing || ({
            id: `virtual:${r.key}`,
            clientId,
            name: r.label,
            type: 'financial',
            formula,
            threshold: '',
            operator: 'none',
            description: r.formula,
            complianceStatus: '',
            formulaByPeriod: {},
            isCustom: false,
            createdAt: '',
            virtual: true,
          } as Covenant_DB & { virtual: true });
        })
      : [];
    const allDisplayCovenants = mergeFinancialCovenants(standardVirtuals, covenants);
    const displayCovenants = financialCovenantsForFacility(allDisplayCovenants, facilityFilter);
    const covenantRows = displayCovenants.map(cov => ({ cov, ...evaluateCovenantAuto(cov, statementsForCovenant(cov)) }));
    const breachedCount = monitored ? covenantRows.filter(r => r.status === 'incumple').length : 0;
    const warningCount = monitored ? covenantRows.filter(r => r.status === 'alerta').length : 0;
    const calculatedCount = covenantRows.filter(r => r.value !== null).length;
    const { history: latestPerformance, monitored: monitoredPerformance } = covenantPerformanceReport(displayCovenants, statementsForCovenant, contractCovenants);
    const performanceById = new Map(latestPerformance.map(row => [row.covenantId, row]));
    const insightPerformance = monitoredPerformance.map(row => {
      const cov = displayCovenants.find(c => c.id === row.covenantId);
      return cov ? { ...row, covenantName: financialCovenantLabel(cov, transactions) } : row;
    });
    const analystInsight = displayCovenants.length > 0 && displayCovenants.every(c => c.monitoringPaused)
      ? { headline: 'Esta facility está sin monitoreo. Sus valores se conservan como historial.', bullets: ['Los indicadores de esta línea no cuentan como incumplimientos vigentes.'] }
      : buildCovenantAnalystInsight(insightPerformance);
    const deteriorationCount = latestPerformance.filter(r => r.movement === 'deterioration').length;
    const bettermentCount = latestPerformance.filter(r => r.movement === 'betterment').length;
    const noDataPerformanceCount = latestPerformance.filter(r => r.movement === 'insufficient' && r.status !== 'no_aplica').length;
    const covenantById = new Map(displayCovenants.map(cov => [cov.id, cov]));
    // Storyline = the analyst's favorites (always, pinned first) + the highest-priority movements to fill up to 6.
    const storylineAll = monitoredPerformance
      .map(row => ({ row, cov: covenantById.get(row.covenantId) }))
      .filter((item): item is { row: typeof latestPerformance[number]; cov: Covenant_DB } => !!item.cov);
    const favRows = storylineAll.filter(item => favorites.includes(indicatorKey(item.cov)));
    const otherRows = storylineAll.filter(item => !favorites.includes(indicatorKey(item.cov)));
    const storylineRows = [...favRows, ...otherRows.slice(0, Math.max(3, 6 - favRows.length))];
    const suggestions = suggestedCovenants(orderedStatements).filter(s => !displayCovenants.some(c => c.formula === s.formula));
    const globalSuggestions = globalTemplates
      .filter(t => t.active)
      .filter(t => !displayCovenants.some(c => t.formula && c.formula === t.formula));
    const mappedOptions = [
      { key: 'revenue', label: 'Mapped: Ingresos' },
      { key: 'ebitda', label: 'Mapped: EBITDA' },
      { key: 'totalDebt', label: 'Mapped: Deuda Total' },
      { key: 'interestExpense', label: 'Mapped: Intereses' },
      { key: 'currentAssets', label: 'Mapped: Activo Corriente' },
      { key: 'currentLiabilities', label: 'Mapped: Pasivo Corriente' },
      { key: 'netIncome', label: 'Mapped: Utilidad Neta' },
      { key: 'equity', label: 'Mapped: Capital' },
      { key: 'totalAssets', label: 'Mapped: Activos Totales' },
      ...concepts.map(c => ({ key: `concept:${c.id}`, label: `Concepto: ${c.name}` })),
    ];
    const labelMap = Object.fromEntries([...mappedOptions, ...options.map(o => ({ key: `account:${o.key}`, label: o.label })), ...TAPE_REFS.map(r => ({ key: r.key, label: `${r.label} (loan tape)` }))].map(o => [o.key, o.label]));
    return {
      options, standardVirtuals, allDisplayCovenants, displayCovenants, covenantRows,
      breachedCount, warningCount, calculatedCount, latestPerformance, analystInsight,
      deteriorationCount, bettermentCount, noDataPerformanceCount,
      covenantById, storylineRows, suggestions, globalSuggestions, mappedOptions, labelMap,
      performanceById,
    };
  }), [orderedStatements, latestStatement, hiddenStandard, covenants, clientId, facilityFilter, transactions, contractCovenants, clientName, globalTemplates, concepts, monitored, favorites, scopedStatements, allOrderedStatements]);
  const formatConfigFor = (cov: Covenant_DB) => measurementConfig[cov.id] || {};
  const fmtCov = (value: number | null, cov: Covenant_DB) => formatCovenantValue(value, cov, formatConfigFor(cov));
  const latestRuleCovenant = (cov: Covenant_DB) => {
    const latest = statementsForCovenant(cov).at(-1);
    return latest ? resolveCovenantPeriod(cov, latest.periodDate, latest.period).covenant : cov;
  };
  const reqLabel = (cov: Covenant_DB) => requirementLabel(latestRuleCovenant(cov), formatConfigFor(cov));
  const savePeriodRules = async (cov: Covenant_DB, rules: CovenantPeriodRule[]) => {
    const real = await materialize(cov as Covenant_DB & { virtual?: boolean });
    await db.updateCovenant(real.id, { formulaByPeriod: withCovenantPeriodRules(real, rules) });
    await loadData();
    flashNotice('Reglas por vigencia guardadas.');
  };
  const favoriteInsights = useMemo(
    () => displayCovenants.flatMap(cov => buildFavoriteInsights([cov], statementsForCovenant(cov), favorites, (value, item) => formatCovenantValue(value, item, measurementConfig[item.id] || {}), monitored)),
    [displayCovenants, orderedStatements, favorites, measurementConfig, monitored, scopedStatements, allOrderedStatements],
  );
  const favoriteSummary = useMemo(() => summarizeFavorites(favoriteInsights, session.userName || 'El analista'), [favoriteInsights, session.userName]);
  const favoriteInsightById = useMemo(() => new Map(favoriteInsights.map(i => [i.covenantId, i])), [favoriteInsights]);
  const mapLabels = useMemo(() => Object.fromEntries(Object.entries(labelMap).map(([k, v]) => [k, String(v).replace(/^Mapped:\s*/, '')])), [labelMap]);
  const mapRows = useMemo(
    () => displayCovenants.filter(c => c.type === 'financial').map(cov => ({
      cov,
      explain: explainFormula(latestRuleCovenant(cov), statementsForCovenant(cov).at(-1), mapLabels, statementsForCovenant(cov)),
      shown: statementsForCovenant(cov).at(-1) ? evaluateCovenantForStatement(cov, statementsForCovenant(cov).at(-1)!, statementsForCovenant(cov)) : null,
    })),
    [displayCovenants, latestStatement, orderedStatements, mapLabels, scopedStatements, allOrderedStatements],
  );
  const contractKeysFor = (cov: Covenant_DB) => [cov.id];
  const isContractCovenant = (cov: Covenant_DB) => isSelectedContractCovenant(cov, contractCovenants);
  const handleExport = async (format: 'excel' | 'pdf') => {
    setExporting(format);
    try {
      const { exportCovenantsFinancieros } = await loadExportModule();
      await exportCovenantsFinancieros(displayCovenants, orderedStatements, clientName, format, format === 'pdf' ? panelRef.current ?? undefined : undefined, contractCovenants, transactions);
    } finally {
      setExporting(null);
    }
  };
  const persistContractCovenants = (keys: string[]) => {
    const unique = Array.from(new Set(keys));
    setContractCovenants(unique);
    void db.setClientSetting(clientId, contractCovenantsKey(clientId), unique);
  };
  const persistHiddenStandard = (keys: string[]) => {
    const unique = Array.from(new Set(keys));
    setHiddenStandard(unique);
    void db.setClientSetting(clientId, hiddenStandardKey(clientId), unique);
  };
  const parsePromptToTokens = (prompt: string): { tokens: string[]; missing: string[] } => parseFormulaText(prompt, [
    ...mappedOptions.map(o => ({ key: o.key, label: o.label.replace('Mapped: ', '') })),
    ...options.map(o => ({ key: `account:${o.key}`, label: o.label })),
  ], parseNullableFinancialNumber);

  const handleDelete = async (cov: Covenant_DB & { virtual?: boolean }) => {
    if (!confirm('¿Eliminar este covenant financiero?')) return;
    if (cov.virtual) {
      persistHiddenStandard([...hiddenStandard, cov.formula]);
    } else {
      await db.deleteCovenant(cov.id);
      if (!cov.isCustom && !cov.transactionId) {
        persistHiddenStandard([...hiddenStandard, cov.formula]);
      }
    }
    await loadData();
  };

  const addSuggestion = async (suggestion: ReturnType<typeof suggestedCovenants>[number]) => {
    await db.createCovenant({
      clientId, transactionId: covenantCreationFacility(facilityFilter),
      name: suggestion.name,
      type: 'financial',
      formula: suggestion.formula,
      threshold: '',
      operator: 'none',
      description: suggestion.description,
      isCustom: true,
    });
    await loadData();
  };

  const addGlobalTemplate = async (template: GlobalCovenantTemplate) => {
    await db.createCovenant({
      clientId, transactionId: covenantCreationFacility(facilityFilter),
      name: template.name,
      type: 'financial',
      formula: template.formula,
      threshold: template.threshold || '',
      operator: template.operator || 'none',
      description: template.description || 'Plantilla global de covenant.',
      isCustom: true,
    });
    await loadData();
  };

  const materialize = async (cov: Covenant_DB & { virtual?: boolean }) => {
    if (!cov.virtual) return cov;
    return db.createCovenant({
      clientId, transactionId: cov.transactionId,
      name: cov.name,
      type: 'financial',
      formula: cov.formula,
      threshold: cov.threshold,
      operator: cov.operator,
      description: cov.description,
      isCustom: false,
    });
  };

  const saveMeasurementConfig = async (
    cov: Covenant_DB & { virtual?: boolean },
    updates: Partial<CovenantMeasurementConfig>,
  ) => {
    const real = await materialize(cov);
    const current = measurementConfig[real.id] || { frequency: 'mensual' as const, startPeriod: '' };
    const nextConfig = {
      ...measurementConfig,
      [real.id]: { ...current, ...updates },
    };
    setMeasurementConfig(nextConfig);
    await db.setClientSetting(clientId, covenantMeasurementKey(clientId), nextConfig);
    if (cov.virtual) await loadData();
  };

  const toggleContractCovenant = async (cov: Covenant_DB & { virtual?: boolean }) => {
    const active = isContractCovenant(cov);
    const real = active ? cov : await materialize(cov);
    const keys = contractKeysFor(real);
    const next = active
      ? contractCovenants.filter(key => !keys.includes(key) && (cov.transactionId || (key !== `formula:${cov.formula}` && key !== `name:${clean(cov.name)}`)))
      : [...contractCovenants, ...keys];
    persistContractCovenants(next);
    if (cov.virtual) await loadData();
  };

  const saveLimit = async (cov: Covenant_DB & { virtual?: boolean }) => {
    const draft = limitDrafts[cov.id] || { operator: cov.operator, threshold: cov.threshold };
    setSavingAction(`${cov.id}:limit`);
    try {
      const real = await materialize(cov);
      const displayMode = measurementConfig[cov.id]?.displayMode;
      const unit = displayMode === 'percent' || ((!displayMode || displayMode === 'auto') && isPercentCovenant(cov)) ? 'percent' : 'number';
      const threshold = thresholdToStore(draft.threshold, unit);
      if (draft.operator !== 'none' && !threshold) { flashNotice('Escribe un límite válido antes de guardar.'); return; }
      // Margen de alerta del covenant: en % se captura en puntos porcentuales; vacío = el de omisión (5 pp).
      const alertText = String(draft.alert ?? '').trim().replace('%', '').replace(',', '.');
      const alertInput = alertText === '' ? null : Number(alertText);
      if (alertInput !== null && !(Number.isFinite(alertInput) && alertInput >= 0)) { flashNotice('Escribe un margen de alerta válido.'); return; }
      const alertMargin = alertInput === null ? null : unit === 'percent' ? alertInput / 100 : alertInput;
      const updates = { operator: draft.operator, threshold: draft.operator === 'none' ? '' : threshold, description: withCovenantUnit(real.description, unit),
        ...(draft.alert !== undefined ? { formulaByPeriod: withAlertMargin(real, alertMargin) } : {}) };
      await db.updateCovenant(real.id, updates);
      setCovenants(prev => {
        const exists = prev.some(item => item.id === real.id);
        return exists
          ? prev.map(item => item.id === real.id ? { ...item, ...updates } : item)
          : [...prev, { ...real, ...updates }];
      });
      flashNotice('Umbral guardado y recalculado');
      await loadData();
    } finally {
      setSavingAction(null);
    }
  };

  const chatBuildForCovenant = (cov: Covenant_DB) => {
    const draft = chatDrafts[cov.id] || { prompt: '', result: '' };
    const { tokens, missing } = parsePromptToTokens(draft.prompt);
    if (missing.length > 0 || tokens.length === 0) {
      setChatDrafts(p => ({ ...p, [cov.id]: { ...draft, result: `No encontré: ${missing.join(', ') || 'cuentas válidas'}.` } }));
      return;
    }
    setFormulaDrafts(p => ({ ...p, [cov.id]: tokens }));
    setChatDrafts(p => ({ ...p, [cov.id]: { ...draft, result: 'Fórmula creada. Revísala y guarda.' } }));
  };

  const handleSendNote = async (cov: Covenant_DB & { virtual?: boolean }) => {
    const text = noteText[cov.id]?.trim();
    if (!text) return;
    setSendingNote(cov.id);
    try {
      const real = await materialize(cov);
      const pendingNote: CovenantAnnotation = {
        id: `pending:${Date.now()}`,
        covenantId: real.id,
        userId: session.userId,
        userName: session.userName,
        text,
        createdAt: new Date().toISOString(),
      };
      let note = pendingNote;
      try {
        note = await db.addAnnotation({ covenantId: real.id, userId: session.userId, userName: session.userName, text });
      } catch {
        saveLocalNote(real.id, pendingNote);
      }
      setNoteText(prev => ({ ...prev, [cov.id]: '', [real.id]: '' }));
      setAnnotations(prev => ({ ...prev, [real.id]: [...(prev[real.id] || []), note], [cov.id]: [...(prev[cov.id] || []), note] }));
      if (real.id !== cov.id) await loadData();
    } catch (err: any) { alert(err.message); }
    finally { setSendingNote(null); }
  };

  if (dataLoading) return <p role="status" className="p-6 text-sm text-slate-600">Cargando indicadores, límites y monitoreo…</p>;
  if (dataLoadError) return <div role="alert" className="p-6 text-sm text-rose-700"><p>{dataLoadError}</p><button type="button" className="mt-2 font-bold underline" onClick={() => void loadData()}>Reintentar carga</button></div>;

  return withFinancialCalculation(() => (
    <div ref={panelRef} className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3 min-w-0">
        <div>
          <h2 className="text-lg font-black text-slate-900">Indicadores Financieros</h2>
          <p className="text-slate-500 text-sm mt-0.5">{displayCovenants.length} de {allDisplayCovenants.length} covenant{allDisplayCovenants.length !== 1 ? 's' : ''} · cortes mensuales con EEFF y loan tapes disponibles</p>
          {actionNotice && <p className="text-xs font-black text-emerald-700 mt-1">{actionNotice}</p>}
        </div>
        <div className="flex flex-wrap items-center gap-2 min-w-0 max-w-full">
          <button
            onClick={refreshData}
            disabled={refreshing}
            className="flex items-center gap-1.5 bg-white border border-slate-200 text-slate-600 font-bold px-3 py-2 rounded-xl text-xs hover:bg-slate-50 disabled:opacity-50 transition-all"
            title="Releer covenants y recalcular reporte"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${refreshing ? 'animate-spin' : ''}`} />
            Recalcular
          </button>
          <label className="flex items-center gap-2 bg-white border border-slate-200 rounded-xl px-3 py-2 min-w-0 max-w-full">
            <span className="text-[10px] font-black text-slate-400 uppercase tracking-widest whitespace-nowrap">Facility</span>
            <select
              value={facilityFilter}
              aria-label="Filtrar indicadores por facility"
              onChange={e => changeFacility(e.target.value)}
              disabled={transactions.length === 0}
              className="bg-transparent text-xs font-black text-slate-700 outline-none disabled:text-slate-400 min-w-0 w-56 max-w-full"
            >
              {transactions.length === 0 ? (
                <option value="all">Sin facilities registradas</option>
              ) : (
                <>
                  <option value="all">Todos (facilities y generales)</option>
                  <option value="general">General del cliente</option>
                  {transactions.map(tx => <option key={tx.id} value={tx.id}>{tx.name}</option>)}
                </>
              )}
            </select>
          </label>
          {displayCovenants.length > 0 && (
            <>
              <button onClick={() => handleExport('excel')} disabled={!!exporting} className="flex items-center gap-1.5 bg-white border border-slate-200 text-slate-600 font-bold px-3 py-2 rounded-xl text-xs hover:bg-slate-50 disabled:opacity-50 transition-all">
                {exporting === 'excel' ? <svg className="animate-spin h-3.5 w-3.5" viewBox="0 0 24 24" fill="none"><circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4"/><path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8v8H4z"/></svg> : <Download className="w-3.5 h-3.5" />}
                Excel
              </button>
              <button onClick={() => handleExport('pdf')} disabled={!!exporting} className="flex items-center gap-1.5 bg-white border border-slate-200 text-slate-600 font-bold px-3 py-2 rounded-xl text-xs hover:bg-slate-50 disabled:opacity-50 transition-all">
                {exporting === 'pdf' ? <svg className="animate-spin h-3.5 w-3.5" viewBox="0 0 24 24" fill="none"><circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4"/><path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8v8H4z"/></svg> : <FileText className="w-3.5 h-3.5" />}
                PDF
              </button>
            </>
          )}
          <button
            onClick={() => {
              setForm(p => ({ ...p, transactionId: facilityFilter !== 'all' && facilityFilter !== 'general' ? facilityFilter : '' }));
              setShowForm(true);
            }}
            className="flex items-center gap-2 bg-indigo-600 hover:bg-indigo-500 text-white font-bold px-4 py-2.5 rounded-xl text-sm transition-all"
          >
            <Plus className="w-4 h-4" />Nuevo
          </button>
        </div>
      </div>

      {selectedFacility && selectedLife && (
        <div className={`rounded-2xl border px-4 py-3 text-xs font-semibold ${selectedLife.status === 'vigente' ? 'bg-emerald-50 border-emerald-200 text-emerald-800' : 'bg-amber-50 border-amber-200 text-amber-800'}`}>
          <b>{selectedFacility.name}</b> · {selectedLife.status === 'terminada' ? 'Terminada' : selectedLife.status === 'vencida' ? 'Vencida' : selectedLife.status === 'vigente' ? 'Vigente' : 'Sin fecha fin'}
          {' '}· vigencia {selectedLife.start || '¿?'} → {selectedLife.end || 'sin fecha'}.{' '}
          {orderedStatements.length
            ? `Indicadores medidos con ${orderedStatements.length} periodo${orderedStatements.length !== 1 ? 's' : ''} de su vigencia (${orderedStatements[0].periodDate} a ${orderedStatements.at(-1)!.periodDate})${selectedLife.status !== 'vigente' && selectedLife.status !== 'sin-fecha' ? '; se conservan los valores históricos y el monitoreo está pausado si la línea terminó' : ''}.`
            : 'No hay cortes disponibles dentro de su vigencia.'}
        </div>
      )}

      {(allDisplayCovenants.length > 0 || selectedFacility) && displayCovenants.length === 0 && (
        <div className="bg-white border border-slate-200 rounded-2xl p-8 text-center">
          <p className="text-slate-500 font-semibold">Esta transacción aún no tiene indicadores financieros asignados.</p>
          <p className="text-slate-400 text-sm mt-1">Configura sus indicadores y límites para evaluar el cumplimiento. También puedes aplicar uno existente desde «Aplicar también a otras transacciones».</p>
          <button type="button" onClick={() => { setForm({ ...EMPTY, transactionId: covenantCreationFacility(facilityFilter) || '' }); setShowForm(true); }} className="mt-4 rounded-xl bg-indigo-600 px-4 py-2 text-sm font-bold text-white hover:bg-indigo-500">Configurar indicadores de esta transacción</button>
        </div>
      )}

      {displayCovenants.length > 0 && (
        <div className="grid grid-cols-1 md:grid-cols-4 gap-3">
          <div className="bg-white border border-slate-200 rounded-2xl p-4">
            <p className="text-[10px] font-black text-slate-400 uppercase tracking-widest">Indicadores</p>
            <p className="text-2xl font-black text-slate-900 mt-1">{displayCovenants.length}</p>
          </div>
          <div className="bg-white border border-emerald-200 rounded-2xl p-4">
            <p className="text-[10px] font-black text-emerald-600 uppercase tracking-widest">Calculados</p>
            <p className="text-2xl font-black text-emerald-700 mt-1">{calculatedCount}</p>
          </div>
          <div className="bg-white border border-amber-200 rounded-2xl p-4">
            <p className="text-[10px] font-black text-amber-600 uppercase tracking-widest">Alertas</p>
            <p className="text-2xl font-black text-amber-700 mt-1">{warningCount}</p>
          </div>
          <div className="bg-white border border-rose-200 rounded-2xl p-4">
            <p className="text-[10px] font-black text-rose-600 uppercase tracking-widest">Incumplidos</p>
            <p className="text-2xl font-black text-rose-700 mt-1">{breachedCount}</p>
          </div>
        </div>
      )}

      {displayCovenants.length > 0 && (
        <div className="bg-white border border-indigo-200 rounded-2xl overflow-hidden">
          <div className="px-5 py-4 border-b border-indigo-100 bg-indigo-50/50 flex items-start justify-between gap-4">
            <div>
              <h3 className="text-xs font-black text-indigo-900 uppercase tracking-widest flex items-center gap-2">
                <TrendingUp className="w-4 h-4 text-indigo-600" />
                Insight para el analista
              </h3>
              <p className="text-xs text-indigo-700 mt-1">
                Degradación, mejoras y focos de seguimiento se analizan aquí, no en el reporte de monitoreo.
              </p>
            </div>
          </div>
          <div className="p-5">
            <p className="text-sm font-black text-slate-900 leading-relaxed">{analystInsight.headline}</p>
            <div className="grid grid-cols-1 md:grid-cols-3 gap-3 mt-4">
              {[
                { label: 'Deterioros', value: deteriorationCount, className: 'border-rose-100 bg-rose-50 text-rose-700' },
                { label: 'Mejoras', value: bettermentCount, className: 'border-emerald-100 bg-emerald-50 text-emerald-700' },
                { label: 'Sin datos', value: noDataPerformanceCount, className: 'border-slate-200 bg-slate-50 text-slate-600' },
              ].map(item => (
                <div key={item.label} className={`rounded-xl border px-4 py-3 ${item.className}`}>
                  <p className="text-[10px] font-black uppercase tracking-widest opacity-80">{item.label}</p>
                  <p className="text-2xl font-black mt-1">{item.value}</p>
                </div>
              ))}
            </div>
            <div className="mt-4 space-y-2">
              {analystInsight.bullets.map((bullet, index) => (
                <p key={index} className="text-xs text-slate-600 leading-relaxed">
                  <span className="font-black text-indigo-600 mr-2">{index + 1}.</span>{bullet}
                </p>
              ))}
            </div>
          </div>
        </div>
      )}

      {displayCovenants.length > 0 && (
        <div className="bg-white border border-indigo-200 rounded-2xl overflow-hidden">
          <div className="px-5 py-4 border-b border-indigo-100 bg-indigo-50/50 flex items-start justify-between gap-4">
            <div>
              <h3 className="text-xs font-black text-indigo-900 uppercase tracking-widest flex items-center gap-2">
                <Pin className="w-4 h-4 text-indigo-600" />
                Mis indicadores favoritos
              </h3>
              <p className="text-xs text-indigo-700 mt-1">
                {favoriteSummary.headline}
              </p>
            </div>
            <span className="rounded-full bg-white px-3 py-1 text-[10px] font-black uppercase tracking-widest text-indigo-600 border border-indigo-100">{favorites.length} marcado{favorites.length === 1 ? '' : 's'}</span>
          </div>
          {favoriteInsights.length === 0 ? (
            <div className="p-5 text-xs font-semibold text-slate-500">
              {favoriteSummary.bullets[0]} Usa el ícono <Pin className="inline w-3.5 h-3.5 align-text-bottom text-indigo-600" /> en el storyline o en el mapa de fórmulas.
            </div>
          ) : (
            <div className="divide-y divide-slate-100">
              {favoriteInsights.map(ins => {
                const cov = covenantById.get(ins.covenantId);
                const style = SEVERITY_STYLE[ins.severity];
                return (
                  <div key={ins.covenantId} className="grid grid-cols-1 gap-3 px-5 py-4 lg:grid-cols-[1.1fr_auto_2fr] lg:items-center">
                    <div className="flex items-start gap-2 min-w-0">
                      {cov && <FavButton active onClick={() => toggleFav(cov)} />}
                      <div className="min-w-0">
                        <div className="flex items-center gap-2 flex-wrap">
                          <p className="text-sm font-black text-slate-900">{ins.name}</p>
                          <span className="text-[10px] text-slate-500">{transactionName(cov?.transactionId) || 'General del cliente'}</span>
                          <span className={`rounded-full border px-2 py-0.5 text-[9px] font-black uppercase tracking-widest ${style.chip}`}>{style.label}</span>
                        </div>
                        <p className="mt-1 text-xs text-slate-500">{ins.period}: <span className="font-mono font-black text-slate-800">{cov ? fmtCov(ins.value, cov) : '—'}</span>
                          {ins.previousValue !== null && cov && <> <span className="text-slate-300">vs.</span> anterior <span className="font-mono font-black text-slate-700">{fmtCov(ins.previousValue, cov)}</span></>}
                        </p>
                      </div>
                    </div>
                    <div className="flex items-center"><Sparkline series={ins.series} className={style.spark} /></div>
                    <ul className="space-y-1">
                      {ins.lines.map((line, idx) => <li key={idx} className="text-xs leading-relaxed text-slate-600">{line}</li>)}
                    </ul>
                  </div>
                );
              })}
            </div>
          )}
          {favoriteInsights.length > 0 && (
            <div className="border-t border-indigo-100 bg-indigo-50/40 px-5 py-3">
              {favoriteSummary.bullets.map((b, i) => <p key={i} className="text-xs text-indigo-900"><span className="font-black mr-1">{i + 1}.</span>{b}</p>)}
            </div>
          )}
        </div>
      )}

      {storylineRows.length > 0 && (
        <div className="bg-white border border-slate-200 rounded-2xl overflow-hidden">
          <div className="px-5 py-4 border-b border-slate-100 flex items-start justify-between gap-4">
            <div>
              <h3 className="text-xs font-black text-slate-700 uppercase tracking-widest flex items-center gap-2">
                <BarChart3 className="w-4 h-4 text-indigo-500" />
                Storyline de indicadores
              </h3>
              <p className="text-xs text-slate-500 mt-1">
                Tus favoritos van primero (con su tendencia); después, los movimientos más relevantes del último corte contra el anterior.
              </p>
            </div>
            <span className="rounded-full bg-slate-100 px-3 py-1 text-[10px] font-black uppercase tracking-widest text-slate-500">
              {latestPeriod || 'Sin periodo'}
            </span>
          </div>
          <div className="divide-y divide-slate-100">
            {storylineRows.map(({ row, cov }) => {
              const distance = distanceToLimit(row.value, latestRuleCovenant(cov));
              const direction = deltaDirectionLabel(row.delta);
              const directionClass = row.delta === null || Math.abs(row.delta) < 0.000001
                ? 'text-slate-500 bg-slate-50 border-slate-200'
                : row.delta > 0
                  ? 'text-indigo-700 bg-indigo-50 border-indigo-100'
                  : 'text-cyan-700 bg-cyan-50 border-cyan-100';
              const impactClass = monitored && row.movement === 'deterioration'
                ? 'text-rose-700 bg-rose-50 border-rose-100'
                : row.movement === 'betterment'
                  ? 'text-emerald-700 bg-emerald-50 border-emerald-100'
                  : 'text-slate-600 bg-slate-50 border-slate-200';
              const riskTone = row.status === 'no_aplica' ? 'No aplica' : monitored ? riskToneFromDistance(distance, row.status) : 'Sin límite';
              const riskClass = riskTone === 'Incumple'
                ? 'text-rose-700 bg-rose-50 border-rose-100'
                : riskTone === 'Presión alta'
                  ? 'text-amber-700 bg-amber-50 border-amber-100'
                  : riskTone === 'Con holgura'
                    ? 'text-emerald-700 bg-emerald-50 border-emerald-100'
                    : 'text-slate-500 bg-slate-50 border-slate-200';
              const deltaText = row.delta === null
                ? 'sin comparativo'
                : `${row.delta > 0 ? '+' : ''}${fmtCov(row.delta, cov)}${row.deltaPct !== null ? ` (${row.deltaPct > 0 ? '+' : ''}${(row.deltaPct * 100).toFixed(2)}%)` : ''}`;
              const previousText = fmtCov(row.previousValue, cov);
              const currentText = fmtCov(row.value, cov);
              const distanceText = fmtCov(distance, cov);
              return (
                <div key={row.covenantId} className="grid grid-cols-1 gap-4 px-5 py-4 lg:grid-cols-[1.2fr_1fr_1.6fr] lg:items-center">
                  <div>
                    <div className="flex items-center gap-2 flex-wrap">
                      <FavButton active={isFav(cov)} onClick={() => toggleFav(cov)} size="w-3.5 h-3.5" />
                      <p className="text-sm font-black text-slate-900">{row.covenantName}</p>
                      <span className="text-[10px] text-slate-500">{transactionName(cov.transactionId) || 'General del cliente'}</span>
                      {favoriteInsightById.has(row.covenantId) && <Sparkline series={favoriteInsightById.get(row.covenantId)!.series} className={SEVERITY_STYLE[favoriteInsightById.get(row.covenantId)!.severity].spark} />}
                      {row.isContractCovenant && <span className="text-[9px] font-black text-amber-700 bg-amber-50 border border-amber-100 rounded-full px-2 py-0.5">CONTRATO</span>}
                    </div>
                    <p className="mt-1 text-xs text-slate-500">
                      {row.period}: <span className="font-mono font-black text-slate-800">{currentText}</span>
                      <span className="mx-1 text-slate-300">vs.</span>
                      anterior <span className="font-mono font-black text-slate-700">{previousText}</span>
                    </p>
                  </div>
                  <div className="grid grid-cols-3 gap-2">
                    <div className={`rounded-xl border px-3 py-2 ${directionClass}`}>
                      <p className="text-[9px] font-black uppercase tracking-widest opacity-80">Dirección</p>
                      <p className="mt-1 flex items-center gap-1 text-xs font-black">
                        {row.delta !== null && row.delta > 0 && <ArrowUpRight className="h-3.5 w-3.5" />}
                        {row.delta !== null && row.delta < 0 && <ArrowDownRight className="h-3.5 w-3.5" />}
                        {direction}
                      </p>
                    </div>
                    <div className={`rounded-xl border px-3 py-2 ${impactClass}`}>
                      <p className="text-[9px] font-black uppercase tracking-widest opacity-80">Impacto</p>
                      <p className="mt-1 text-xs font-black">{row.movementLabel}</p>
                    </div>
                    <div className={`rounded-xl border px-3 py-2 ${riskClass}`}>
                      <p className="text-[9px] font-black uppercase tracking-widest opacity-80">Límite</p>
                      <p className="mt-1 text-xs font-black">{riskTone}</p>
                    </div>
                  </div>
                  <p className="text-xs leading-relaxed text-slate-600">
                    {direction} {deltaText}. Esto se lee como <span className={`font-black ${row.movement === 'deterioration' ? 'text-rose-700' : row.movement === 'betterment' ? 'text-emerald-700' : 'text-slate-700'}`}>{row.movementLabel.toLowerCase()}</span>
                    {cov.operator !== 'none' && (
                      <>
                        {' '}contra el requisito <span className="font-mono font-black text-slate-800">{reqLabel(cov)}</span>; holgura actual <span className="font-mono font-black text-slate-800">{distanceText}</span>.
                      </>
                    )}
                    {cov.operator === 'none' && ' porque no hay umbral contractual capturado para esta métrica.'}
                  </p>
                </div>
              );
            })}
          </div>
        </div>
      )}

      {mapRows.length > 0 && latestStatement && (() => {
        const issues = mapRows.filter(r => r.explain.severity !== 'ok');
        const errors = mapRows.filter(r => r.explain.severity === 'error').length;
        const q = fmap.query.trim().toLowerCase();
        const visible = mapRows
          .filter(r => !fmap.onlyFav || isFav(r.cov))
          .filter(r => !fmap.onlyIssues || r.explain.severity !== 'ok')
          .filter(r => !q || `${r.cov.name} ${r.explain.text}`.toLowerCase().includes(q));
        const money = (v: number | null) => (v === null ? 'sin dato' : Math.abs(v) >= 1e6 ? `$${(v / 1e6).toLocaleString('es-MX', { maximumFractionDigits: 2 })}M` : Math.abs(v) >= 1e3 ? `$${(v / 1e3).toLocaleString('es-MX', { maximumFractionDigits: 0 })}K` : v.toLocaleString('es-MX', { maximumFractionDigits: 2 }));
        return (
          <div className="bg-white border border-slate-200 rounded-2xl overflow-hidden">
            <button type="button" onClick={() => setFmap(f => ({ ...f, open: !f.open }))} className="flex w-full items-start justify-between gap-4 px-5 py-4 text-left hover:bg-slate-50">
              <div>
                <h3 className="text-xs font-black text-slate-700 uppercase tracking-widest flex items-center gap-2">
                  {fmap.open ? <ChevronDown className="w-4 h-4 text-indigo-500" /> : <ChevronRight className="w-4 h-4 text-indigo-500" />}
                  Mapa de fórmulas
                </h3>
                <p className="text-xs text-slate-500 mt-1">
                  Qué cuentas alimentan cada indicador en su último corte aplicable, con su valor. Si falta un insumo, la medición queda sin dato.
                </p>
              </div>
              <div className="flex flex-shrink-0 items-center gap-2">
                {errors > 0 && <span className="rounded-full border border-rose-200 bg-rose-50 px-3 py-1 text-[10px] font-black uppercase tracking-widest text-rose-700">{errors} con insumos sin dato</span>}
                <span className="rounded-full bg-slate-100 px-3 py-1 text-[10px] font-black uppercase tracking-widest text-slate-500">{mapRows.length} indicadores{issues.length ? ` · ${issues.length} con avisos` : ''}</span>
              </div>
            </button>
            {fmap.open && (
              <>
                <div className="flex flex-wrap items-center gap-2 border-t border-slate-100 px-5 py-3">
                  <input
                    value={fmap.query}
                    onChange={e => setFmap(f => ({ ...f, query: e.target.value }))}
                    placeholder="Buscar indicador o cuenta…"
                    className="min-w-[200px] flex-1 rounded-lg border border-slate-200 px-3 py-1.5 text-xs font-semibold text-slate-700 outline-none focus:ring-2 focus:ring-indigo-200"
                  />
                  <label className="flex items-center gap-1.5 text-[11px] font-black text-slate-600"><input type="checkbox" checked={fmap.onlyFav} onChange={e => setFmap(f => ({ ...f, onlyFav: e.target.checked }))} />Solo favoritos</label>
                  <label className="flex items-center gap-1.5 text-[11px] font-black text-slate-600"><input type="checkbox" checked={fmap.onlyIssues} onChange={e => setFmap(f => ({ ...f, onlyIssues: e.target.checked }))} />Solo con avisos</label>
                </div>
                <div className="overflow-x-auto">
                  <table className="w-full text-left text-xs">
                    <thead>
                      <tr className="border-y border-slate-100 bg-slate-50 text-[10px] font-black uppercase tracking-widest text-slate-500">
                        <th className="px-3 py-2 w-10"></th>
                        <th className="px-3 py-2">Indicador</th>
                        <th className="px-3 py-2">Fórmula</th>
                        <th className="px-3 py-2">Insumos del corte aplicable</th>
                        <th className="px-3 py-2 text-right">Resultado</th>
                        <th className="px-3 py-2">Avisos</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {visible.length === 0 && <tr><td colSpan={6} className="px-5 py-6 text-center text-xs font-semibold text-slate-400">Ningún indicador coincide con el filtro.</td></tr>}
                      {visible.map(({ cov, explain, shown }) => {
                        const source = isContractCovenant(cov) ? 'Contrato' : cov.isCustom ? 'Propio' : 'Estándar';
                        return (
                          <tr key={cov.id} className={explain.severity === 'error' ? 'bg-rose-50/40' : ''}>
                            <td className="px-3 py-2 align-top"><FavButton active={isFav(cov)} onClick={() => toggleFav(cov)} size="w-3.5 h-3.5" /></td>
                            <td className="px-3 py-2 align-top">
                              <p className="font-black text-slate-900">{cov.name}</p>
                              <p className="text-[10px] text-slate-500">{transactionName(cov.transactionId) || 'General del cliente'} · {statementsForCovenant(cov).at(-1)?.period || 'Sin corte en vigencia'}</p>
                              <span className={`mt-1 inline-block rounded-full border px-2 py-0.5 text-[9px] font-black uppercase tracking-widest ${source === 'Contrato' ? 'border-amber-100 bg-amber-50 text-amber-700' : source === 'Propio' ? 'border-violet-100 bg-violet-50 text-violet-700' : 'border-slate-200 bg-slate-50 text-slate-500'}`}>{source}</span>
                            </td>
                            <td className="px-3 py-2 align-top font-mono text-[11px] text-slate-700">{explain.text}</td>
                            <td className="px-3 py-2 align-top">
                              {explain.inputs.length === 0
                                ? <span className="text-[11px] font-semibold text-slate-400">{explain.kind === 'texto libre' ? 'Interpretada por palabras clave' : '—'}</span>
                                : <div className="flex flex-wrap gap-1">{explain.inputs.map(input => (
                                  <span key={input.ref} title={`${input.kind}: ${input.ref}`} className={`rounded-md border px-1.5 py-0.5 text-[10px] font-bold ${input.missing ? 'border-rose-200 bg-rose-50 text-rose-700' : 'border-slate-200 bg-slate-50 text-slate-700'}`}>
                                    {input.label}: <span className="font-mono">{input.missing ? 'sin dato' : money(input.value)}</span>
                                  </span>
                                ))}</div>}
                            </td>
                            <td className="px-3 py-2 align-top text-right font-mono font-black text-slate-900 whitespace-nowrap">
                              {shown ? fmtCov(shown.value, cov) : 'N/D'}
                              {shown?.annualized && <span className="block text-[9px] font-black uppercase tracking-widest text-indigo-500">anualizado</span>}
                            </td>
                            <td className="px-3 py-2 align-top">
                              {explain.notes.length === 0
                                ? <span className="text-[11px] font-semibold text-emerald-600">Completo</span>
                                : <ul className="space-y-1">{explain.notes.map((n, i) => <li key={i} className={`text-[11px] leading-snug ${explain.severity === 'error' && i === 0 ? 'font-bold text-rose-700' : 'text-slate-500'}`}>{n}</li>)}</ul>}
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              </>
            )}
          </div>
        );
      })()}

      {covenantRows.length > 0 && orderedStatements.length > 0 && (
        <div className="bg-white border border-slate-200 rounded-2xl overflow-hidden">
          <div className="px-5 py-4 border-b border-slate-100 flex items-start justify-between gap-4">
            <div>
              <h3 className="text-xs font-black text-slate-700 uppercase tracking-widest flex items-center gap-2">
                <BarChart3 className="w-4 h-4 text-indigo-500" />
                Reporte de desempeño periodo a periodo
              </h3>
              <p className="text-xs text-slate-500 mt-1">
                Último corte: {latestPeriod || 'N/D'} · {deteriorationCount} deterioro{deteriorationCount !== 1 ? 's' : ''} · {bettermentCount} mejora{bettermentCount !== 1 ? 's' : ''} · {noDataPerformanceCount} sin datos
              </p>
              <p className="text-xs text-slate-500 mt-1">La evolución incluye el historial de transacciones cerradas; sus movimientos no generan incumplimientos vigentes.</p>
            </div>
          </div>
          {latestPerformance.length > 0 && (
            <div className="grid grid-cols-1 md:grid-cols-3 gap-3 p-5 border-b border-slate-100 bg-slate-50/60">
              {latestPerformance.slice(0, 3).map(row => (
                <div key={row.covenantId} className={`rounded-xl border p-4 ${
                  row.movement === 'deterioration' ? 'bg-rose-50 border-rose-100' :
                  row.movement === 'betterment' ? 'bg-emerald-50 border-emerald-100' :
                  'bg-white border-slate-200'
                }`}>
                  <p className="text-[10px] font-black uppercase tracking-widest text-slate-500">{row.movementLabel}</p>
                  <p className="text-sm font-black text-slate-900 mt-1 truncate">{row.covenantName}</p>
                  <p className="text-[10px] text-slate-500">{transactionName(displayCovenants.find(c => c.id === row.covenantId)?.transactionId) || 'General del cliente'}</p>
                  <p className="text-xs text-slate-600 mt-2">
                    Actual <span className="font-mono font-black">{(() => {
                      const cov = displayCovenants.find(c => c.id === row.covenantId) || ({ id: row.covenantId, clientId, name: row.covenantName, type: 'financial', formula: row.formula, description: '', threshold: row.threshold, operator: row.operator, isCustom: true, createdAt: '' } as Covenant_DB);
                      return fmtCov(row.value, cov);
                    })()}</span>
                    {row.delta !== null && (
                      <span className={
                        row.movement === 'deterioration' ? ' text-rose-700 font-black' :
                        row.movement === 'betterment' ? ' text-emerald-700 font-black' :
                        ' text-slate-500 font-black'
                      }>
                        {' '}({row.delta > 0 ? '+' : ''}{(() => {
                          const cov = displayCovenants.find(c => c.id === row.covenantId) || ({ id: row.covenantId, clientId, name: row.covenantName, type: 'financial', formula: row.formula, description: '', threshold: row.threshold, operator: row.operator, isCustom: true, createdAt: '' } as Covenant_DB);
                          return fmtCov(row.delta, cov);
                        })()})
                      </span>
                    )}
                  </p>
                </div>
              ))}
            </div>
          )}
          <div className="overflow-x-auto">
            <table className="w-full text-xs">
              <thead>
                <tr className="bg-slate-50">
                  <th className="text-left px-4 py-2 font-black text-slate-600 uppercase tracking-wider">Covenant</th>
                  <th className="text-left px-4 py-2 font-black text-slate-600 uppercase tracking-wider">Requisito</th>
                  <th className="text-left px-4 py-2 font-black text-slate-600 uppercase tracking-wider">Cambio último</th>
                  {orderedStatements.map(s => (
                    <th key={s.id} className="text-center px-4 py-2 font-black text-slate-600 uppercase tracking-wider whitespace-nowrap">{s.period}{isMissingFinancialStatement(s) && <span className="block text-xs font-normal normal-case">Sin EEFF · cartera según loan tape del mes</span>}</th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {displayCovenants.map(cov => (
                  <tr key={cov.id} className="border-t border-slate-100">
                    <td className="px-4 py-2 font-bold text-slate-800">
                      <div className="flex items-center gap-2">
                        <button
                          onClick={() => toggleContractCovenant(cov as Covenant_DB & { virtual?: boolean })}
                          className={isContractCovenant(cov) ? 'text-amber-500' : 'text-slate-300 hover:text-amber-500'}
                          title="Marcar como covenant de contrato"
                        >
                          <Star className={`w-3.5 h-3.5 ${isContractCovenant(cov) ? 'fill-current' : ''}`} />
                        </button>
                        <span>{cov.name}</span>
                        <span className="text-[10px] text-slate-500">{transactionName(cov.transactionId) || 'General del cliente'}</span>
                        {isContractCovenant(cov) && <span className="text-[9px] font-black text-amber-700 bg-amber-50 border border-amber-100 rounded-full px-2 py-0.5">CONTRATO</span>}
                      </div>
                    </td>
                    <td className="px-4 py-2 font-mono font-black text-slate-700 whitespace-nowrap">
                      {reqLabel(cov)}
                    </td>
                    <td className="px-4 py-2">
                      {(() => {
                        const last = performanceById.get(cov.id);
                        if (!last) return <span className="text-slate-400">Sin cortes en vigencia</span>;
                        return (
                          <div>
                            <span className={`font-black ${
                              last.movement === 'deterioration' ? 'text-rose-700' :
                              last.movement === 'betterment' ? 'text-emerald-700' :
                              'text-slate-500'
                            }`}>{last.movementLabel}</span>
                            <span className="block font-mono text-slate-500">
                              {last.delta === null ? 'sin comparativo' : `${last.delta > 0 ? '+' : ''}${fmtCov(last.delta, cov).replace('%', ' p.p.')}`}
                              {last.deltaPct !== null ? ` (${(last.deltaPct * 100).toFixed(2)}%)` : ''}
                            </span>
                          </div>
                        );
                      })()}
                    </td>
                    {orderedStatements.map(stmt => {
                      const ownStatements = statementsForCovenant(cov);
                      if (!ownStatements.some(item => item.id === stmt.id)) return <td key={stmt.id} className="px-4 py-2 text-center text-xs text-slate-400">Fuera de vigencia</td>;
                      const result = historicalCovenantResult(cov, stmt, ownStatements);
                      const effective = resolveCovenantPeriod(cov, stmt.periodDate, stmt.period).covenant;
                      return (
                        <td key={stmt.id} className="px-4 py-2 text-center">
                          <div className={`inline-flex min-w-20 flex-col items-center rounded-lg border px-2.5 py-1.5 ${
                            result.notMeaningful ? (result.status === 'incumple' ? periodStatusClass('incumple') : 'bg-rose-50 text-rose-700 border-rose-200') : result.value === null || effective.operator === 'none' || resolveCovenantThreshold(effective) === null ? 'bg-slate-50 text-slate-400 border-slate-200' : periodStatusClass(result.status)
                          }`} title={result.notMeaningful ? NM_CAPITAL_NEGATIVO_DETAIL : undefined}>
                            <span className="font-mono font-black">{result.notMeaningful ? 'NM' : fmtCov(result.value, cov)}</span>
                            <span className="text-[9px] font-black uppercase opacity-80">{cov.monitoringPaused || !monitored ? 'Histórico · ' : ''}{result.notMeaningful ? (result.status === 'incumple' ? 'Incumple · capital negativo' : 'Capital negativo') : result.status === 'no_aplica' ? 'No aplica' : result.value === null ? 'Sin dato' : effective.operator === 'none' || resolveCovenantThreshold(effective) === null ? 'Seguimiento sin límite' : result.status === 'incumple' && result.breachLevel ? `Incumple · nivel ${result.breachLevel}` : result.status}</span>
                            {result.rule && <span className="text-[9px]">{result.rule.name} · {requirementLabel(effective, formatConfigFor(cov))}</span>}
                          </div>
                        </td>
                      );
                    })}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {showForm && (
        <CovenantBuilder
          statements={orderedStatements}
          accountOpts={options}
          mappedOpts={mappedOptions}
          transactions={transactions}
          monitored={monitored}
          initialTransactionId={form.transactionId}
          saving={saving}
          onSave={handleBuilderSave}
          onClose={() => setShowForm(false)}
        />
      )}

      {globalSuggestions.length > 0 && (
        <div className="bg-white border border-emerald-100 rounded-2xl p-5">
          <div className="flex items-center justify-between mb-3">
            <div>
              <h3 className="text-sm font-black text-slate-900 uppercase tracking-widest">Biblioteca global</h3>
              <p className="text-xs text-slate-400 mt-1">Plantillas activadas desde Consolidación. Tú decides si las creas para este cliente.</p>
            </div>
          </div>
          <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
            {globalSuggestions.map(t => (
              <div key={t.id} className="rounded-xl border border-slate-200 bg-slate-50 p-4">
                <p className="text-sm font-black text-slate-900">{t.name}</p>
                <p className="text-xs font-mono text-slate-500 mt-1">{formulaLabel(t.formula, labelMap)}</p>
                <p className="text-[10px] text-slate-400 mt-1">{t.source} · visto {t.seenCount}</p>
                <button onClick={() => addGlobalTemplate(t)} className="mt-3 w-full bg-emerald-600 text-white rounded-lg px-3 py-2 text-xs font-black hover:bg-emerald-500">Crear en cliente</button>
              </div>
            ))}
          </div>
        </div>
      )}

      {suggestions.length > 0 && (
        <div className="bg-white border border-indigo-100 rounded-2xl p-5">
          <div className="flex items-center justify-between mb-3">
            <div>
              <h3 className="text-sm font-black text-slate-900 uppercase tracking-widest">Sugeridos por cuentas detectadas</h3>
              <p className="text-xs text-slate-400 mt-1">Se calculan con EFF; tú defines umbral/operador si aplica.</p>
            </div>
          </div>
          <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
            {suggestions.slice(0, 6).map(s => (
              <div key={s.name} className="rounded-xl border border-slate-200 bg-slate-50 p-4">
                <p className="text-sm font-black text-slate-900">{s.name}</p>
                <p className="text-xs text-slate-500 mt-1">Actual: <span className="font-mono font-black">{formatCovenantValue(s.currentValue, s)}</span></p>
                <button onClick={() => addSuggestion(s)} className="mt-3 w-full bg-indigo-600 text-white rounded-lg px-3 py-2 text-xs font-black hover:bg-indigo-500">Agregar</button>
              </div>
            ))}
          </div>
        </div>
      )}

      {displayCovenants.length === 0 && (
        <div className="bg-white border border-slate-200 rounded-2xl p-12 text-center">
          <TrendingUp className="w-10 h-10 text-slate-300 mx-auto mb-3" />
          <p className="text-slate-500 font-semibold">Sin indicadores financieros</p>
          <p className="text-slate-400 text-sm mt-1">Agrega métricas definidas en el contrato para monitorearlas contra los estados financieros</p>
        </div>
      )}

      {shareCovenant && (
        <div role="dialog" aria-label="Aplicar indicador a otras transacciones" className="rounded-2xl border border-indigo-200 bg-indigo-50 p-5 space-y-3">
          <h3 className="font-black text-slate-900">Aplicar {shareCovenant.name} a otras transacciones</h3>
          <p className="text-sm text-slate-600">Se usará la misma fórmula y el límite {reqLabel(shareCovenant)}. Cada transacción tendrá su propia vigencia, límite y monitoreo. La original conserva su historial; puedes editar los límites por separado después.</p>
          <p className="text-xs text-slate-500">No se copian estatus manuales, notas ni ajustes de periodos del contrato original.</p>
          {transactions.filter(tx => tx.id !== shareCovenant.transactionId).map(tx => <label key={tx.id} className="flex items-center gap-2 text-sm"><input type="checkbox" checked={shareTargets.includes(tx.id)} onChange={e => setShareTargets(prev => e.target.checked ? [...prev, tx.id] : prev.filter(id => id !== tx.id))} />{tx.name}{tx.monitoringPaused ? ' · Sin monitoreo' : ''}</label>)}
          {shareError && <p role="alert" className="text-sm text-rose-700">{shareError}</p>}
          <div className="flex gap-3"><button type="button" disabled={savingAction === 'share' || !shareTargets.length} onClick={() => void shareWithFacilities()} className="rounded-lg bg-indigo-600 px-4 py-2 text-sm font-bold text-white disabled:opacity-50">{savingAction === 'share' ? 'Guardando…' : 'Aplicar indicador'}</button><button type="button" disabled={savingAction === 'share'} onClick={() => setShareCovenant(null)} className="text-sm font-bold text-slate-600">Cancelar</button></div>
        </div>
      )}

      <div className="space-y-3">
        {displayCovenants.map(cov => {
          const covStatements = statementsForCovenant(cov);
          const latestStatement = covStatements.at(-1);
          const latestPeriod = editingPeriod(cov);
          const editingStatement = covStatements.find(s => s.period === latestPeriod);
          const editingFormula = editingStatement ? resolveCovenantPeriod(cov, editingStatement.periodDate, editingStatement.period).covenant.formula : cov.formula;
          const { value, status, mode, breachLevel, rule } = evaluateCovenantAuto(cov, covStatements);
          const effective = latestRuleCovenant(cov);
          const isExpanded = expanded === cov.id;
          const covAnnotations = (cov as any).virtual ? [] : (annotations[cov.id] || []);
          const limitDraft = limitDrafts[cov.id] || { operator: cov.operator, threshold: cov.threshold };
          const measurement = measurementConfig[cov.id] || { frequency: 'mensual' as const, startPeriod: '' };
          return (
            <div key={cov.id} className="bg-white border border-slate-200 rounded-2xl overflow-hidden">
              <div className="flex items-start gap-4 px-6 py-4">
                <button onClick={() => toggleExpanded(cov)} className="text-slate-400 hover:text-slate-700 transition-colors mt-0.5">
                  {isExpanded ? <ChevronDown className="w-5 h-5" /> : <ChevronRight className="w-5 h-5" />}
                </button>
                <div className="flex-1 min-w-0">
                  <div className="flex items-center gap-3 flex-wrap">
                    <h4 className="font-black text-slate-900 text-sm">{cov.name}</h4>
                    <StatusBadge status={status} trackingOnly={mode === 'auto' && (effective.operator === 'none' || resolveCovenantThreshold(effective) === null)} />
                    {status === 'incumple' && breachLevel && <span className="text-xs font-black text-rose-700">Nivel {breachLevel}</span>}
                    {rule && <span className="text-xs font-semibold text-slate-500">{rule.name}</span>}
                    {(cov as any).virtual && <span className="text-[10px] font-black bg-indigo-50 text-indigo-700 border border-indigo-100 rounded-full px-2 py-0.5">RATIO BASE</span>}
                    {isContractCovenant(cov) && <span className="text-[10px] font-black bg-amber-50 text-amber-700 border border-amber-100 rounded-full px-2 py-0.5">CONTRATO</span>}
                    {transactionName(cov.transactionId) && <span className="text-[10px] font-black bg-slate-100 text-slate-700 border border-slate-200 rounded-full px-2 py-0.5">{transactionName(cov.transactionId)}</span>}
                    <span className="text-[10px] font-black bg-cyan-50 text-cyan-700 border border-cyan-100 rounded-full px-2 py-0.5">
                      {frequencyLabels[measurement.frequency]}{measurement.startPeriod ? ` desde ${measurement.startPeriod}` : ''}
                    </span>
                    <span className="text-[10px] font-black bg-slate-100 text-slate-600 border border-slate-200 rounded-full px-2 py-0.5">
                      {(measurement.displayMode || 'auto') === 'percent' ? '%' : (measurement.displayMode || 'auto') === 'number' ? 'NUM' : 'AUTO'} · {measurement.decimals ?? 'auto'} dec
                    </span>
                  </div>
                  <div className="flex items-center gap-3 mt-1 text-xs text-slate-500">
                    {cov.formula && <span className="font-mono bg-slate-100 px-2 py-0.5 rounded">{formulaLabel(effective.formula, labelMap)}</span>}
                    {cov.threshold && cov.operator !== 'none' && <span>{reqLabel(cov)}</span>}
                    <span className="font-bold text-slate-800">Actual: {fmtCov(value, cov)}</span>
                    <span className={`font-black ${mode === 'auto' ? 'text-indigo-600' : 'text-amber-600'}`}>{mode === 'auto' ? 'AUTO' : 'MANUAL'}</span>
                    {covStatements.length === 0 && <span className="text-amber-500 font-semibold">Sin estados financieros en su vigencia</span>}
                    {covStatements.at(-1) && <span>Corte: {covStatements.at(-1)!.period}</span>}
                  </div>
                  {cov.description && <p className="text-xs text-slate-500 mt-1 line-clamp-1">{cov.description}</p>}
                </div>
                <div className="flex items-center gap-2">
                  {covAnnotations.length > 0 && (
                    <span className="flex items-center gap-1 text-xs text-slate-500">
                      <MessageCircle className="w-3.5 h-3.5" />{covAnnotations.length}
                    </span>
                  )}
                  <button onClick={() => toggleContractCovenant(cov as Covenant_DB & { virtual?: boolean })} className={isContractCovenant(cov) ? 'text-amber-500' : 'text-slate-300 hover:text-amber-500'}>
                    <Star className={`w-4 h-4 ${isContractCovenant(cov) ? 'fill-current' : ''}`} />
                  </button>
                  <button onClick={() => handleDelete(cov as Covenant_DB & { virtual?: boolean })} className="text-slate-300 hover:text-rose-500 transition-colors">
                    <Trash2 className="w-4 h-4" />
                  </button>
                </div>
              </div>

              {transactions.length > 0 && (
                <label className="flex flex-wrap items-center gap-3 px-6 pb-4 text-xs text-slate-500">
                  <span className="font-bold">Asignado a</span>
                  <select aria-label={`Facility de ${cov.name}`} disabled={savingAction === `${cov.id}:facility`} value={cov.transactionId || ''} onChange={e => void saveTransactionLink(cov, e.target.value)} className="bg-slate-50 border border-slate-200 rounded-lg px-2.5 py-1.5 text-slate-700">
                    <option value="">General del cliente (sin facility)</option>
                    {transactions.map(tx => <option key={tx.id} value={tx.id}>{tx.name}</option>)}
                  </select>
                  <span>Cambiar esta selección mueve el registro.</span>
                  {transactions.some(tx => tx.id !== cov.transactionId) && <button type="button" className="font-bold text-indigo-600 hover:underline" onClick={() => { setShareCovenant(cov); setShareTargets([]); setShareError(''); }}>Aplicar también a otras transacciones</button>}
                </label>
              )}

              {isExpanded && (
                <div className="border-t border-slate-100 bg-slate-50">
                  <div className="px-6 py-4 border-b border-slate-100">
                    <p className="text-xs font-bold text-slate-500 uppercase tracking-wider mb-3">Presentación del indicador</p>
                    <div className="grid grid-cols-1 md:grid-cols-4 gap-3">
                      <label>
                        <span className="text-[10px] font-black text-slate-400 uppercase tracking-widest block mb-1">Frecuencia de referencia</span>
                        <select value={measurement.frequency} onChange={e => saveMeasurementConfig(cov as Covenant_DB & { virtual?: boolean }, { frequency: e.target.value as CovenantMeasurementFrequency })} className={inputClass}>
                          <option value="mensual">Mensual</option>
                          <option value="trimestral">Trimestral</option>
                          <option value="semestral">Semestral</option>
                          <option value="anual">Anual</option>
                        </select>
                      </label>
                      <label>
                        <span className="text-[10px] font-black text-slate-400 uppercase tracking-widest block mb-1">Referencia desde</span>
                        <input type="month" value={measurement.startPeriod} onChange={e => saveMeasurementConfig(cov as Covenant_DB & { virtual?: boolean }, { startPeriod: e.target.value })} className={inputClass} />
                      </label>
                      <label>
                        <span className="text-[10px] font-black text-slate-400 uppercase tracking-widest block mb-1">Mostrar como</span>
                        <select
                          value={measurement.displayMode || 'auto'}
                          onChange={e => saveMeasurementConfig(cov as Covenant_DB & { virtual?: boolean }, { displayMode: e.target.value as CovenantDisplayMode })}
                          className={inputClass}
                        >
                          <option value="auto">Auto</option>
                          <option value="number">Número</option>
                          <option value="percent">%</option>
                        </select>
                      </label>
                      <label>
                        <span className="text-[10px] font-black text-slate-400 uppercase tracking-widest block mb-1">Decimales</span>
                        <input
                          type="number"
                          min={0}
                          max={6}
                          value={measurement.decimals ?? ''}
                          onChange={e => saveMeasurementConfig(cov as Covenant_DB & { virtual?: boolean }, { decimals: e.target.value === '' ? undefined : Number(e.target.value) })}
                          placeholder="Auto"
                          className={inputClass}
                        />
                      </label>
                    </div>
                  </div>
                  <CovenantPeriodRulesEditor key={`${cov.id}:${JSON.stringify(cov.formulaByPeriod)}`} covenant={cov} formulaLabel={formula => formulaLabel(formula, labelMap)} parseFormula={parsePromptToTokens} onSave={rules => savePeriodRules(cov, rules)} />
                  {cov.description && (
                    <div className="px-6 py-4 border-b border-slate-100">
                      <p className="text-xs font-bold text-slate-500 uppercase tracking-wider mb-2">Descripción</p>
                      <p className="text-sm text-slate-700 leading-relaxed">{cov.description}</p>
                    </div>
                  )}
                  <div className="px-6 py-4 border-b border-slate-100">
                    <p className="text-xs font-bold text-slate-500 uppercase tracking-wider mb-2">Umbral</p>
                    <div className="grid grid-cols-1 md:grid-cols-[140px_1fr_auto] gap-2 mb-4">
                      <select
                        value={limitDraft.operator}
                        onChange={e => setLimitDrafts(p => ({ ...p, [cov.id]: { ...limitDraft, operator: e.target.value as Covenant_DB['operator'] } }))}
                        className={inputClass}
                      >
                        <option value="none">Sin umbral</option>
                        <option value="lte">≤ menor o igual</option>
                        <option value="gte">≥ mayor o igual</option>
                        <option value="lt">&lt; menor que</option>
                        <option value="gt">&gt; mayor que</option>
                      </select>
                      <input
                        value={limitDraft.threshold}
                        onChange={e => setLimitDrafts(p => ({ ...p, [cov.id]: { ...limitDraft, threshold: e.target.value } }))}
                        placeholder="Umbral"
                        className={inputClass}
                      />
                      <button
                        onClick={() => saveLimit(cov as Covenant_DB & { virtual?: boolean })}
                        disabled={savingAction === `${cov.id}:limit`}
                        className="px-3 py-2 rounded-xl text-xs font-black bg-indigo-600 text-white disabled:opacity-60"
                      >
                        {savingAction === `${cov.id}:limit` ? 'Guardando...' : 'Guardar umbral'}
                      </button>
                    </div>
                    {limitDraft.operator !== 'none' && (() => {
                      const pct = isPercentCovenant(cov);
                      const stored = storedAlertMargin(cov);
                      const shown = limitDraft.alert ?? (stored === null ? '' : String(pct ? Number((stored * 100).toFixed(2)) : stored));
                      return (
                        <label className="flex flex-wrap items-center gap-2 text-xs font-bold text-slate-600 mb-4">
                          Alerta (amarillo) cuando quede a menos de
                          <input
                            value={shown}
                            onChange={e => setLimitDrafts(p => ({ ...p, [cov.id]: { ...limitDraft, alert: e.target.value } }))}
                            placeholder={pct ? '5' : '15% del límite'}
                            className={`${inputClass} w-28`}
                          />
                          {pct ? 'puntos porcentuales del límite (vacío = 5)' : 'del límite (mismas unidades que el umbral)'} · se guarda con «Guardar umbral»
                        </label>
                      );
                    })()}
                    <p className="text-xs font-bold text-slate-500 uppercase tracking-wider mb-2">Editar fórmula global o excepción de un corte</p>
                    <label className="block text-xs font-bold text-slate-600 mb-3">Corte para la excepción
                      <select className={inputClass} value={latestPeriod} onChange={e => {
                        const period = e.target.value;
                        setFormulaPeriods(old => ({ ...old, [cov.id]: period }));
                        const cut = covStatements.find(s => s.period === period);
                        setFormulaDrafts(old => ({ ...old, [cov.id]: tokensFromFormula(cut ? resolveCovenantPeriod(cov, cut.periodDate, cut.period).covenant.formula : cov.formula) }));
                      }}>{covStatements.map(s => <option key={s.id} value={s.period}>{s.period}</option>)}</select>
                    </label>
                    <div className="rounded-xl bg-white border border-slate-200 p-4 mb-4 space-y-4">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="flex flex-wrap gap-2">
                          <button onClick={() => setFormulaDrafts(p => ({ ...p, [cov.id]: tokensFromFormula(cov.formula) }))} className="h-8 rounded-md border border-slate-300 bg-white px-3 text-xs font-black text-slate-700 hover:bg-slate-50">Cargar global</button>
                          <button onClick={() => setFormulaDrafts(p => ({ ...p, [cov.id]: tokensFromFormula(editingFormula) }))} disabled={!latestPeriod} className="h-8 rounded-md border border-slate-300 bg-white px-3 text-xs font-black text-slate-700 hover:bg-slate-50 disabled:opacity-40">Cargar periodo</button>
                        </div>
                        <div className="flex gap-2">
                          <button onClick={() => setFormulaDrafts(p => ({ ...p, [cov.id]: (p[cov.id] || []).slice(0, -1) }))} className="h-8 rounded-md border border-slate-300 bg-white px-3 text-xs font-black text-slate-600 hover:bg-slate-50">Borrar</button>
                          <button onClick={() => setFormulaDrafts(p => ({ ...p, [cov.id]: [] }))} className="h-8 rounded-md border border-rose-200 bg-white px-3 text-xs font-black text-rose-600 hover:bg-rose-50">Limpiar</button>
                        </div>
                      </div>
                      <div className="grid grid-cols-[40px_1fr] items-stretch overflow-hidden rounded-lg border border-slate-300 bg-white">
                        <div className="flex items-center justify-center border-r border-slate-300 bg-slate-100 text-xs font-black text-slate-500">fx</div>
                        <div className={formulaBarClass}>
                          <FormulaBarInput
                            tokens={formulaDrafts[cov.id] || []}
                            labels={labelMap}
                            onChange={tokens => setFormulaDrafts(p => ({ ...p, [cov.id]: tokens }))}
                            placeholder="Escribe la fórmula o constrúyela abajo: [Utilidad Neta] * -1"
                          />
                        </div>
                      </div>
                      {editingStatement && (formulaDrafts[cov.id] || []).length > 0 && (() => {
                        const previewTokens = finalizeFormulaTokens(formulaDrafts[cov.id]);
                        const preview = previewTokens.errors.length ? null : evaluateFormula(`expr:${JSON.stringify(previewTokens.tokens)}`, editingStatement, statementsForCovenant(cov));
                        return (
                          <div className="rounded-lg border border-indigo-100 bg-indigo-50 px-3 py-2 text-xs text-indigo-900">
                            <span className="font-black uppercase tracking-widest text-indigo-500 mr-2">Preview {latestPeriod}</span>
                            <span className="font-mono font-black">{fmtCov(preview, cov)}</span>
                          </div>
                        );
                      })()}
                      <div className="grid grid-cols-1 gap-3 lg:grid-cols-[1fr_auto]">
                        <div>
                          <div className="flex items-center justify-between gap-2 mb-1.5">
                            <label className="text-[10px] font-black text-slate-500 uppercase tracking-widest">Cuenta o métrica</label>
                            <label className="flex items-center gap-1.5 text-[11px] font-bold text-slate-600" title="Para cuentas del estado de resultados acumulado: acumulado del corte menos el del mes anterior (enero = su acumulado). Sin el mes anterior queda sin dato.">
                              <input type="checkbox" checked={!!monthFlowDraft[cov.id]} onChange={e => setMonthFlowDraft(p => ({ ...p, [cov.id]: e.target.checked }))} />
                              Del mes
                            </label>
                          </div>
                          <select className={inputClass} onChange={e => e.target.value && setFormulaDrafts(p => ({ ...p, [cov.id]: [...(p[cov.id] || []), `ref:${monthFlowDraft[cov.id] ? MONTH_FLOW_PREFIX : ''}${e.target.value}`] }))} value="">
                            <option value="">Insertar referencia</option>
                            {mappedOptions.map(o => <option key={o.key} value={o.key}>{o.label}</option>)}
                            {options.map(o => <option key={o.key} value={`account:${o.key}`}>{o.label}</option>)}
                            <optgroup label="Loan tape (corte del mes · sin respaldo del EEFF)">
                              {TAPE_REFS.map(r => <option key={r.key} value={r.key}>{r.label}</option>)}
                            </optgroup>
                          </select>
                        </div>
                        <div>
                          <label className="text-[10px] font-black text-slate-500 uppercase tracking-widest block mb-1.5">Operadores</label>
                          <div className="flex flex-wrap gap-1.5">
                            {(['+', '-', '*', '/', '^', '(', ')'] as const).map(op => (
                              <button key={op} onClick={() => setFormulaDrafts(p => ({ ...p, [cov.id]: [...(p[cov.id] || []), op] }))} className={formulaToolButtonClass}>{op}</button>
                            ))}
                          </div>
                        </div>
                      </div>
                      <div className="border-t border-slate-200 pt-3">
                        <label className="text-[10px] font-black text-slate-500 uppercase tracking-widest block mb-1.5">Convertir texto a fórmula</label>
                        <div className="grid grid-cols-1 gap-2 sm:grid-cols-[1fr_auto]">
                          <textarea
                            value={chatDrafts[cov.id]?.prompt || ''}
                            onChange={e => setChatDrafts(p => ({ ...p, [cov.id]: { prompt: e.target.value, result: p[cov.id]?.result || '' } }))}
                            rows={2}
                            placeholder="Ej: deuda total entre ebitda"
                            className={inputClass}
                          />
                          <button onClick={() => chatBuildForCovenant(cov)} className="rounded-xl border border-slate-300 bg-white px-4 py-2 text-xs font-black text-slate-700 hover:bg-slate-50">Convertir</button>
                        </div>
                        {chatDrafts[cov.id]?.result && <p className="mt-2 text-xs font-bold text-slate-500">{chatDrafts[cov.id].result}</p>}
                      </div>
                      <div className="flex gap-2 flex-wrap border-t border-slate-200 pt-3">
                        <button
                          onClick={() => saveFormula(cov, 'global')}
                          disabled={savingAction === `${cov.id}:formula:global`}
                          className="px-3 py-2 rounded-lg text-xs font-black bg-indigo-600 text-white disabled:opacity-60"
                        >
                          {savingAction === `${cov.id}:formula:global` ? 'Guardando...' : 'Guardar global'}
                        </button>
                        <button
                          onClick={() => saveFormula(cov, 'period')}
                          disabled={!latestPeriod || savingAction === `${cov.id}:formula:period`}
                          className="px-3 py-2 rounded-lg text-xs font-black bg-slate-900 text-white disabled:opacity-40"
                        >
                          {savingAction === `${cov.id}:formula:period` ? 'Guardando...' : `Guardar solo ${latestPeriod || 'periodo'}`}
                        </button>
                        <button
                          onClick={() => clearPeriodFormula(cov)}
                          disabled={!cov.formulaByPeriod?.[latestPeriod] || savingAction === `${cov.id}:clear-period`}
                          className="px-3 py-2 rounded-lg text-xs font-black bg-white border border-slate-200 text-slate-600 disabled:opacity-40"
                        >
                          {savingAction === `${cov.id}:clear-period` ? 'Quitando...' : 'Quitar override periodo'}
                        </button>
                      </div>
                      {cov.formulaByPeriod?.[latestPeriod] && <p className="text-xs text-amber-600 font-bold mt-2">Este periodo usa fórmula específica.</p>}
                    </div>
                    {editingStatement && refsFromFormula(editingFormula || cov.name).length > 0 && (
                      <div className="rounded-xl bg-white border border-slate-200 p-3 mb-4">
                        <p className="text-xs font-black text-slate-500 uppercase tracking-widest mb-2">
                          Trazabilidad del corte ({latestPeriod})
                        </p>
                        <div className="overflow-x-auto">
                          <table className="w-full text-xs">
                            <thead>
                              <tr className="bg-slate-50">
                                <th className="text-left px-3 py-2 font-black text-slate-500 uppercase tracking-wider">Ref</th>
                                <th className="text-left px-3 py-2 font-black text-slate-500 uppercase tracking-wider">Cuenta / métrica</th>
                                <th className="text-right px-3 py-2 font-black text-slate-500 uppercase tracking-wider">Valor usado</th>
                              </tr>
                            </thead>
                            <tbody>
                              {refsFromFormula(editingFormula || cov.name).map(ref => {
                                const value = ref.startsWith('account:')
                                  ? editingStatement.rawLineItems.find(item => `account:${rawAccountKey(item)}` === ref)?.value ?? null
                                  : getMetric(editingStatement, ref);
                                return (
                                  <tr key={ref} className="border-t border-slate-100">
                                    <td className="px-3 py-2 font-mono text-slate-500">{ref}</td>
                                    <td className="px-3 py-2 font-bold text-slate-700">{labelMap[ref] || ref}</td>
                                    <td className="px-3 py-2 text-right font-mono font-black text-slate-900">
                                      {value === null ? 'N/D' : value.toLocaleString('es-MX', { maximumFractionDigits: 2 })}
                                    </td>
                                  </tr>
                                );
                              })}
                            </tbody>
                          </table>
                        </div>
                        <p className="text-[11px] text-slate-400 font-semibold mt-2">
                          Estos refs son los mismos que usa el Chat formula builder y el Excel exportado en Datos Covenant.
                        </p>
                      </div>
                    )}
                    <p className="text-xs font-bold text-slate-500 uppercase tracking-wider mb-2">Modo de cumplimiento</p>
                    <div className="flex gap-2 flex-wrap">
                      <button
                        onClick={() => setManualStatus(cov, 'auto')}
                        disabled={savingAction === `${cov.id}:status`}
                        className={`px-3 py-1.5 rounded-lg text-xs font-black disabled:opacity-60 ${mode === 'auto' ? 'bg-indigo-600 text-white' : 'bg-white border border-slate-200 text-slate-600'}`}
                      >
                        Automático
                      </button>
                      {(['cumple', 'alerta', 'incumple'] as const).filter(opt => !cov.monitoringPaused && (monitored || opt === 'cumple')).map(s => (
                        <button
                          key={s}
                          onClick={() => setManualStatus(cov, s)}
                          disabled={savingAction === `${cov.id}:status`}
                          className={`px-3 py-1.5 rounded-lg text-xs font-black disabled:opacity-60 ${mode === 'manual' && status === s ? 'bg-slate-900 text-white' : 'bg-white border border-slate-200 text-slate-600'}`}
                        >
                          {s.toUpperCase()}
                        </button>
                      ))}
                    </div>
                  </div>
                  <div className="px-6 py-4">
                    <p className="text-xs font-black text-slate-500 uppercase tracking-widest mb-4 flex items-center gap-2">
                      <MessageCircle className="w-3.5 h-3.5" />Notas y Seguimiento
                    </p>
                    {covAnnotations.length === 0 ? (
                      <p className="text-xs text-slate-400 text-center py-4">Sin notas. Agrega la primera nota abajo.</p>
                    ) : (
                      <div className="space-y-3 mb-4 max-h-64 overflow-y-auto">
                        {covAnnotations.map(ann => {
                          const isMe = ann.userId === session.userId;
                          return (
                            <div key={ann.id} className={`flex gap-3 ${isMe ? 'flex-row-reverse' : ''}`}>
                              <div className={`w-7 h-7 rounded-full flex items-center justify-center flex-shrink-0 text-xs font-black ${isMe ? 'bg-indigo-600 text-white' : 'bg-slate-200 text-slate-700'}`}>
                                {ann.userName.charAt(0).toUpperCase()}
                              </div>
                              <div className={`max-w-[80%] ${isMe ? 'items-end' : 'items-start'} flex flex-col`}>
                                <div className={`px-4 py-2.5 rounded-2xl text-sm ${isMe ? 'bg-indigo-600 text-white rounded-tr-sm' : 'bg-white border border-slate-200 text-slate-800 rounded-tl-sm'}`}>
                                  {ann.text}
                                </div>
                                <p className="text-[10px] text-slate-400 mt-1 px-1">
                                  {ann.userName} · {new Date(ann.createdAt).toLocaleDateString('es-MX', { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' })}
                                  {ann.id.startsWith('pending:') ? ' · pendiente local' : ''}
                                </p>
                              </div>
                            </div>
                          );
                        })}
                        <div ref={notesEndRef} />
                      </div>
                    )}
                    <div className="flex gap-3">
                      <input
                        type="text"
                        value={noteText[cov.id] || ''}
                        onChange={e => setNoteText(prev => ({ ...prev, [cov.id]: e.target.value }))}
                        onKeyDown={e => e.key === 'Enter' && handleSendNote(cov as Covenant_DB & { virtual?: boolean })}
                        placeholder="Agregar nota..."
                        className="flex-1 bg-white border border-slate-200 text-slate-900 rounded-xl px-4 py-2.5 text-sm focus:outline-none focus:ring-2 focus:ring-indigo-400 transition-all"
                      />
                      <button onClick={() => handleSendNote(cov as Covenant_DB & { virtual?: boolean })} disabled={!noteText[cov.id]?.trim() || sendingNote === cov.id} className="bg-indigo-600 hover:bg-indigo-500 disabled:bg-indigo-300 text-white p-2.5 rounded-xl transition-all">
                        <Send className="w-4 h-4" />
                      </button>
                    </div>
                  </div>
                </div>
              )}
            </div>
          );
        })}
      </div>
    </div>
  ));
};

export default FinancialCovenantsPanel;
