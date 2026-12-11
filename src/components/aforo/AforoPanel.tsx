import { covenantStatusClass, covenantStatusTextClass, covenantStatusBarClass } from '../common/covenantStatusStyles';
import { decodeLoanTapeCsv } from '../../lib/loanTapeCsv';
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ResponsiveContainer, LineChart, Line, XAxis, YAxis, CartesianGrid, Tooltip } from 'recharts';
import { Scale, Upload, Save, Trash2, Download, AlertTriangle, CheckCircle2, XCircle } from 'lucide-react';
import { db, type Client, type LoanTape_DB, type Transaction, type Covenant_DB, type FinancialStatement_DB } from '../../db/index';
import type { Session } from '../../services/auth';
import type { StandardLoan } from '../../lib/loanTapeAnalytics';
import { MAPPING_OVERRIDES_KEY, type MappingOverrides } from '../../lib/loanTapeAnalytics';
import { importLoanTapeSheets } from '../../lib/loanTapeImport';
import { sheetToRows } from '../../lib/sheetRows';
import {
  type AforoCut, type AforoStore, type AforoTerms, mergeAforoMonthlyHistory, buildAforoSheets, compactLoans,
  aforoForMonitoring, aforoHeadroom, aforoRequirementLabel, defaultAforoTerms, loadAforo, parseRequiredRatio, saveAforo, validateAforoTerms,
} from '../../lib/aforo';
import { loadExportModule } from '../../lib/exportLoader';
import { reserveDownloadTarget } from '../../lib/browserDownload';
import { mergeCededFiles, type CededFile } from '../../lib/aforoCollateral';
import AforoPledgeBookEditor from './AforoPledgeBookEditor';
import AforoSubstitution from './AforoSubstitution';
import AforoPledgedProfile from './AforoPledgedProfile';
import AforoCriteriaEditor from './AforoCriteriaEditor';
import { aforoMonths, monthLabel } from '../../lib/aforoTimeline';
import type { EligibilityCriteria } from '../../lib/aforoEligibility';
import { aforoConditionText } from '../../lib/aforoPeriodRules';
import { activePledges, matchPledgeBook, pledgeBookFromLegacyCut, pledgedForCut, pledgedTapeSnapshot, pledgeStart, touchPledgeBook, type PledgeEntry } from '../../lib/aforoPledgeBook';
import { covenantGateForCut, GATE_LABEL, validateStrictRatio, type CovenantGate } from '../../lib/aforoTiers';
import { facilityDebtAt, withLiveDebt } from '../../lib/aforoDebt';
import type { FacilityDisposition } from '../../lib/facilityLife';
import { loadComplianceLog, type ComplianceLog } from '../../lib/covenantCompliance';
import { STATUS_LABEL, type AforoResult } from '../../lib/aforo';
import AforoPeriodRulesEditor from './AforoPeriodRulesEditor';
import { computeAforoForPeriod } from '../../lib/aforoPeriodRules';
import { isClientMonitored } from '../../lib/clientStatus';
import { availableAforoSources } from '../../lib/aforoSources';
import { eligibleAforoFacilities, aforoCovenantForFacility } from '../../lib/aforoFacilities';

const money = (v: number | null | undefined) => (v === null || v === undefined ? '—' : v.toLocaleString('es-MX', { style: 'currency', currency: 'MXN', maximumFractionDigits: 0 }));
const xS = (v: number | null) => (v === null ? 'N/D' : `${v.toFixed(2)}x`);
const inputClass = 'bg-slate-50 border border-slate-200 text-slate-900 rounded-lg px-2.5 py-1.5 text-sm focus:outline-none focus:ring-2 focus:ring-indigo-400 w-full';
const label = 'text-[10px] font-black text-slate-500 uppercase tracking-wider block mb-1';
const th = 'px-3 py-2 font-bold whitespace-nowrap';
const td = 'px-3 py-1.5 whitespace-nowrap tabular-nums';
const gateText = (g: CovenantGate | null | undefined) => !g ? 'Sin evaluar' : `${GATE_LABEL[g.status]}${g.source === 'manual' ? ' (fijado en el corte)' : ''}`;

interface Props {
  client: Client;
  transactions: Transaction[];
  session: Session;
  onClientUpdate: (updates: Partial<Client>) => Promise<void>;
  onConfigureFacilities?: () => void;
}

export default function AforoPanel({ client, transactions, session, onClientUpdate, onConfigureFacilities }: Props) {
  const [store, setStore] = useState<AforoStore>({ terms: {}, cuts: [] });
  const [tapes, setTapes] = useState<LoanTape_DB[]>([]);
  const [mappingOverrides, setMappingOverrides] = useState<MappingOverrides>({});
  const [facility, setFacility] = useState('');
  const [covenants, setCovenants] = useState<Covenant_DB[]>([]);
  const eligibleFacilities = useMemo(() => eligibleAforoFacilities(transactions, covenants, client.id), [transactions, covenants, client.id]);
  const selectedFacility = eligibleFacilities.find(tx => tx.id === facility);
  const aforoCovenant = aforoCovenantForFacility(covenants, client.id, facility);
  useEffect(() => {
    if (eligibleFacilities.some(tx => tx.id === facility)) return;
    setFacility(eligibleFacilities[0]?.id || '');
    setSelectedCut(''); setCededFiles([]);
    setForm(f => ({ ...f, debt: '', notes: '', tapeId: '' }));
  }, [eligibleFacilities, facility]);
  const [termsDraft, setTermsDraft] = useState({ required: '', strict: '', maxDpd: '90', excludeNotInTape: true });
  const [statements, setStatements] = useState<FinancialStatement_DB[]>([]);
  const [complianceLog, setComplianceLog] = useState<ComplianceLog>({});
  const [dispositions, setDispositions] = useState<FacilityDisposition[] | null>(null);
  const [gateOverride, setGateOverride] = useState<'' | 'cumplen' | 'incumplen'>('');
  const [form, setForm] = useState({ cutoff: '', debt: '', notes: '', tapeId: '' });
  const [cededFiles, setCededFiles] = useState<CededFile[]>([]);
  const [selectedCut, setSelectedCut] = useState<string>('');
  const [busy, setBusy] = useState('');
  const [msg, setMsg] = useState('');
  const [loading, setLoading] = useState(true);
  const [tapesLoading, setTapesLoading] = useState(true);
  const [tapesError, setTapesError] = useState('');
  const [rulesDirty, setRulesDirty] = useState(false);
  const [loadError, setLoadError] = useState('');
  const [reload, setReload] = useState(0);
  const [onlyIssues, setOnlyIssues] = useState(true);
  const [search, setSearch] = useState('');

  useEffect(() => {
    let active = true;
    setLoading(true); setLoadError(''); setRulesDirty(false); setCededFiles([]); setSelectedCut('');
    setFacility(''); setCovenants([]);
    setForm({ cutoff: '', debt: '', notes: '', tapeId: '' });
    setStore({ terms: {}, cuts: [] }); setTapes([]);
    void Promise.all([loadAforo(client.id), db.getClientSetting<MappingOverrides>(client.id, MAPPING_OVERRIDES_KEY, {}), db.getCovenants(client.id), db.getStatements(client.id).catch(() => [] as FinancialStatement_DB[]), loadComplianceLog(client.id).catch(() => ({}) as ComplianceLog)]).then(([saved, overrides, loadedCovenants, loadedStatements, log]) => {
      if (active) { setStore(saved); setMappingOverrides(overrides); setCovenants(loadedCovenants); setStatements(loadedStatements); setComplianceLog(log); }
    }).catch(() => { if (active) setLoadError('No se pudieron cargar los cortes y las fuentes. Vuelve a intentar la carga.'); })
      .finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [client.id, reload]);

  useEffect(() => {
    const controller = new AbortController();
    setTapesLoading(true); setTapesError('');
    void db.getLoanTapesForAforo(client.id, controller.signal).then(loaded => {
      if (!controller.signal.aborted) setTapes(loaded);
    }).catch(() => { if (!controller.signal.aborted) setTapesError('No se pudo cargar la cartera. Puedes revisar los límites, pero no evaluar ni guardar cortes hasta recuperar las fuentes.'); })
      .finally(() => { if (!controller.signal.aborted) setTapesLoading(false); });
    return () => controller.abort();
  }, [client.id, reload]);

  const availableSources = useMemo(() => availableAforoSources(tapes, client.id, mappingOverrides), [tapes, client.id, mappingOverrides]);
  // Disposiciones y pagos de capital viven en el titular de la facility (facilityLife R6, coBorrowers C1).
  const ownerId = selectedFacility?.clientId || client.id;
  useEffect(() => {
    let active = true;
    setDispositions(null);
    if (!facility) return;
    void db.getClientSetting<Record<string, FacilityDisposition[]>>(ownerId, `finmonitor_transaction_dispositions_${ownerId}`, {})
      .then(map => { if (active) setDispositions(map?.[facility] || []); })
      .catch(() => { if (active) setDispositions([]); });
    return () => { active = false; };
  }, [ownerId, facility, reload]);
  const gateFor = useCallback((cutoff: string) => covenantGateForCut({ covenants, statements, log: complianceLog, transactionId: facility, cutoff }), [covenants, statements, complianceLog, facility]);
  const historyRows = useMemo(() => availableSources.flatMap(t => t.rows), [availableSources]);
  const cutoffs = useMemo(() => [...new Set(availableSources.flatMap(t => t.cutoffs))].sort().reverse(), [availableSources]);
  const terms = useMemo<AforoTerms>(() => ({ ...defaultAforoTerms(), ...store.terms[facility], requiredOperator: aforoCovenant?.operator || 'gte', requiredRatio: aforoCovenant?.operator === 'none' ? null : parseRequiredRatio(aforoCovenant?.threshold || '') }), [store.terms, facility, aforoCovenant?.threshold, aforoCovenant?.operator]);
  useEffect(() => {
    setTermsDraft({ required: terms.requiredRatio === null ? '' : String(terms.requiredRatio), strict: terms.strictRatio == null ? '' : String(terms.strictRatio), maxDpd: String(terms.maxDpdEligible), excludeNotInTape: terms.excludeNotInTape });
  }, [facility, store.terms[facility], terms.requiredRatio]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { if (!form.cutoff && cutoffs[0]) setForm(f => ({ ...f, cutoff: cutoffs[0] })); }, [cutoffs]); // eslint-disable-line react-hooks/exhaustive-deps

  const facilityPaused = !isClientMonitored(client) || !!transactions.find(t => t.id === facility)?.monitoringPaused;
  const facilityCuts = useMemo(() => store.cuts.filter(c => c.transactionId === facility).sort((a, b) => a.cutoff.localeCompare(b.cutoff)), [store.cuts, facility]);
  const savedBook = store.books?.[facility];
  // Los cortes con cartera prendada se recalculan con la lista vigente (fechas de prenda y bajas por corte).
  // …y con la deuda vigente de las disposiciones y pagos capturados (aforoDebt D4).
  const withLiveBook = useCallback((cut: AforoCut): AforoCut => withLiveDebt(cut.pledged && savedBook ? { ...cut, pledged: savedBook } : cut, dispositions), [savedBook, dispositions]);
  const evaluateCuts = useCallback((cuts: AforoCut[], covenant: Covenant_DB | undefined) => cuts.map(original => {
    const cut = withLiveBook(original);
    if (cut.tapeSnapshot) return { cut: original, result: aforoForMonitoring(computeAforoForPeriod(cut, terms, [], covenant, gateFor(cut.cutoff)), facilityPaused) };
    const sources = availableSources.map(t => ({ ...t, rows: t.rows.filter(r => r.file_date === cut.cutoff) })).filter(t => t.rows.length);
    const source = cut.loanTapeId ? sources.find(t => t.id === cut.loanTapeId) : sources.length === 1 ? sources[0] : undefined;
    return { cut: original, result: aforoForMonitoring(computeAforoForPeriod(cut, terms, source?.rows || [], covenant, gateFor(cut.cutoff)), facilityPaused) };
  }), [withLiveBook, terms, gateFor, facilityPaused, availableSources]);
  const history = useMemo(() => evaluateCuts(facilityCuts, aforoCovenant), [evaluateCuts, facilityCuts, aforoCovenant]);
  const current = history.find(h => h.cut.id === selectedCut) || history.at(-1) || null;
  // Si cambió la deuda de las disposiciones (pagos capturados después del corte), se guardan los cortes con la deuda
  // vigente y se actualiza el historial del reporte de monitoreo. Solo escribe cuando hay diferencia.
  const debtSyncKey = useRef('');
  useEffect(() => {
    if (!dispositions?.length || busy || !history.length) return;
    const stale = facilityCuts.filter(c => withLiveDebt(c, dispositions) !== c);
    const key = `${facility}|${stale.map(c => `${c.id}:${c.debtBalance}`).join(',')}`;
    if (!stale.length || debtSyncKey.current === key) return;
    debtSyncKey.current = key;
    const byId = new Map<string, AforoResult>(history.map(h => [h.cut.id, h.result] as [string, AforoResult]));
    const next = store.cuts.map(c => {
      if (c.transactionId !== facility) return c;
      const live = withLiveDebt(c, dispositions);
      if (live === c) return c;
      const res = byId.get(c.id);
      return { ...live, snapshot: res ? { ratio: res.ratio, eligible: res.totals.eligible, required: res.required, status: res.status } : c.snapshot };
    });
    void persist({ ...store, cuts: next })
      .then(() => onClientUpdate({ aforoHistory: mergeAforoMonthlyHistory(client.aforoHistory || [], facility, history) }))
      .then(() => setMsg(`✓ Deuda actualizada con los pagos capturados en ${stale.length} corte(s).`))
      .catch((e: any) => setMsg(`No se pudo actualizar la deuda de los cortes: ${e?.message || e}`));
  }, [dispositions, history, facilityCuts, facility, busy]); // eslint-disable-line react-hooks/exhaustive-deps
  const facilityName = selectedFacility?.name || '';
  const sources = useMemo(() => availableSources.map(t => ({ ...t, rows: t.rows.filter(r => r.file_date === form.cutoff) })).filter(t => t.rows.length), [availableSources, form.cutoff]);
  const selectedSource = form.tapeId ? sources.find(t => t.id === form.tapeId) : sources.length === 1 ? sources[0] : undefined;
  const chosenFile = availableSources.find(t => t.id === form.tapeId);
  useEffect(() => { setGateOverride(''); }, [form.cutoff, facility, client.id]);
  // Cartera prendada: guardada por facility; la primera vez se toma de la selección del último corte que la tenga.
  const legacyCut = useMemo(() => [...facilityCuts].reverse().find(c => c.selectedLoanIndexes?.length && c.tapeSnapshot?.length), [facilityCuts]);
  const legacyBook = useMemo(() => pledgeBookFromLegacyCut(legacyCut), [legacyCut]);
  const book: PledgeEntry[] = savedBook ?? legacyBook;
  const activeBook = useMemo(() => activePledges(book, form.cutoff), [book, form.cutoff]);
  const debtInfo = useMemo(() => dispositions === null ? null : facilityDebtAt(dispositions, form.cutoff), [dispositions, form.cutoff]);
  const autoDebt = debtInfo?.debt ?? null;
  const draftGate = useMemo(() => form.cutoff && facility ? gateFor(form.cutoff) : null, [gateFor, form.cutoff, facility]);
  const mergedCeded = useMemo(() => mergeCededFiles(cededFiles, form.cutoff), [cededFiles, form.cutoff]);
  const ceded = useMemo(() => cededFiles.length ? { fileName: cededFiles.map(f => f.fileName).join(' + '), fileNames: cededFiles.map(f => f.fileName), rows: mergedCeded.rows, messages: cededFiles.flatMap(f => f.messages) } : null, [cededFiles, mergedCeded]);
  const debt = autoDebt !== null ? autoDebt : Number(form.debt.replace(/[$,\s]/g, ''));
  const usesBook = !ceded && activeBook.length > 0;
  const draftCut = useMemo<AforoCut>(() => ({ id: 'vista-previa', transactionId: facility, cutoff: form.cutoff, debtBalance: debt, createdAt: '', pledged: usesBook ? activeBook : undefined, covenantGateOverride: gateOverride || undefined, ceded: ceded ? { fileName: ceded.fileName, fileNames: ceded.fileNames, rows: compactLoans(ceded.rows) } : undefined }), [facility, form.cutoff, debt, usesBook, activeBook, gateOverride, ceded]);
  const preview = useMemo(() => computeAforoForPeriod(draftCut, terms, selectedSource?.rows || [], aforoCovenant, draftGate), [draftCut, terms, selectedSource, aforoCovenant, draftGate]);
  // Sustitución de prenda: mismo cálculo del corte con otra lista de créditos prendados.
  const computeForPledged = useCallback((pledged: PledgeEntry[]) => computeAforoForPeriod({ ...draftCut, pledged }, terms, selectedSource?.rows || [], aforoCovenant, draftGate), [draftCut, terms, selectedSource, aforoCovenant, draftGate]);
  const sourceRowsToCheck = useMemo(() => {
    if (!selectedSource) return [];
    if (!usesBook) return selectedSource.rows;
    const matched = new Set(matchPledgeBook(activeBook, selectedSource.rows).map(m => m.row));
    return selectedSource.rows.filter(r => matched.has(r));
  }, [selectedSource, usesBook, activeBook]);
  const sourceDuplicates = useMemo(() => selectedSource ? mergeCededFiles([{ fileName: selectedSource.name, rows: sourceRowsToCheck, messages: [] }], form.cutoff).errors : [], [selectedSource, sourceRowsToCheck, form.cutoff]);
  const sourceError = chosenFile && !selectedSource ? chosenFile.problem || 'El archivo seleccionado no contiene créditos del corte elegido. Selecciona uno de sus cortes disponibles.' : sources.length > 1 && !selectedSource ? 'Hay varios archivos para este corte. Selecciona uno para evitar sumar la cartera dos veces.' : sourceDuplicates[0] || '';
  const strictDraft = termsDraft.strict.trim() ? parseRequiredRatio(termsDraft.strict) : null;
  const termsError = validateAforoTerms(termsDraft.required, termsDraft.maxDpd) || (aforoCovenant?.operator !== 'none' && parseRequiredRatio(termsDraft.required) === null ? 'Captura un aforo base positivo, por ejemplo 1.3x o 130%.' : null)
    || (termsDraft.strict.trim() && strictDraft === null ? 'El aforo estricto debe ser positivo, por ejemplo 1.5x o 150%.' : null)
    || validateStrictRatio(parseRequiredRatio(termsDraft.required), strictDraft, aforoCovenant?.operator);
  const termsDirty = parseRequiredRatio(termsDraft.required) !== terms.requiredRatio || strictDraft !== (terms.strictRatio ?? null) || Number(termsDraft.maxDpd) !== terms.maxDpdEligible || termsDraft.excludeNotInTape !== terms.excludeNotInTape;
  const canSave = !tapesLoading && !tapesError && !termsDirty && !rulesDirty && !termsError && !!selectedFacility && !facilityPaused && !loading && !loadError && !busy && !sourceError && !mergedCeded.errors.length && !!form.cutoff && dispositions !== null && Number.isFinite(debt) && debt > 0 && preview.rows.length > 0;


  const persist = async (next: AforoStore) => { await saveAforo(client.id, next); setStore(next); };

  const saveTerms = async () => {
    if (!selectedFacility) { setMsg('Selecciona una facility con covenant financiero de aforo y límite.'); return; }
    const error = termsError;
    if (error) { setMsg(error); return; }
    const required = parseRequiredRatio(termsDraft.required);
    if (!aforoCovenant || (required === null && aforoCovenant.operator !== 'none')) { setMsg('Captura el límite base de aforo de esta facility.'); return; }
    setBusy('Guardando términos…');
    try {
      if (required !== null) {
        const updates = { threshold: String(required), operator: aforoCovenant.operator === 'none' ? 'gte' as const : aforoCovenant.operator };
        await db.updateCovenant(aforoCovenant.id, updates);
        setCovenants(old => old.map(cov => cov.id === aforoCovenant.id ? { ...cov, ...updates } : cov));
      }
      await persist({ ...store, terms: { ...store.terms, [facility]: { ...terms, requiredRatio: required, strictRatio: strictDraft, maxDpdEligible: Number(termsDraft.maxDpd), excludeNotInTape: termsDraft.excludeNotInTape } } });
      setMsg('✓ Términos guardados. Se aplicarán a los nuevos cortes; los cortes con términos guardados conservan su evaluación.');
    } catch (e: any) { setMsg(`No se pudieron guardar los términos: ${e?.message || e}`); }
    finally { setBusy(''); }
  };

  const saveAforoRules = async (formulaByPeriod: Record<string, string>) => {
    if (!aforoCovenant) throw new Error('Selecciona una facility con covenant de aforo.');
    if (tapesLoading || tapesError) throw new Error('Espera a que termine la carga de cartera o reintenta recuperar las fuentes antes de guardar.');
    if (termsDirty) throw new Error('Guarda primero los términos base pendientes.');
    const updated = { ...aforoCovenant, formulaByPeriod };
    setBusy('Guardando vigencias de aforo…');
    let saved = false;
    try {
      await db.updateCovenant(updated.id, { formulaByPeriod });
      saved = true;
      const evaluated = evaluateCuts(facilityCuts, updated);
      await onClientUpdate({ aforoHistory: mergeAforoMonthlyHistory(client.aforoHistory || [], facility, evaluated) });
      setCovenants(old => old.map(cov => cov.id === updated.id ? updated : cov));
      setMsg('✓ Vigencias guardadas y reporte de monitoreo actualizado.');
    } catch (error) {
      const message = `${saved ? 'Las vigencias quedaron guardadas, pero falta sincronizar el reporte. Guarda las vigencias de nuevo para reintentar: ' : ''}${error instanceof Error ? error.message : error}`;
      setMsg(message);
      throw new Error(message);
    } finally { setBusy(''); }
  };

  // Productos de todos los cortes cargados (un tape puede no traer la columna de producto).
  const products = useMemo(() => [...new Set(availableSources.flatMap(t => t.rows.map(r => String(r.loan_type ?? '').trim())).filter(Boolean))].sort(), [availableSources]);
  const saveCriteria = async (criteria: EligibilityCriteria) => {
    if (!selectedFacility) throw new Error('Selecciona una facility.');
    const nextTerms = { ...terms, criteria };
    setBusy('Guardando criterios…');
    try {
      await persist({ ...store, terms: { ...store.terms, [facility]: { ...(store.terms[facility] || defaultAforoTerms()), criteria } } });
      const evaluated = facilityCuts.map(original => {
        const cut = original.pledged && savedBook ? { ...original, pledged: savedBook } : original;
        const rows = cut.tapeSnapshot ? [] : availableSources.find(t => t.id === cut.loanTapeId)?.rows || [];
        return { cut: original, result: aforoForMonitoring(computeAforoForPeriod(cut, nextTerms, rows, aforoCovenant, gateFor(cut.cutoff)), facilityPaused) };
      });
      if (evaluated.length) await onClientUpdate({ aforoHistory: mergeAforoMonthlyHistory(client.aforoHistory || [], facility, evaluated) });
      setMsg('✓ Criterios guardados; cortes y reporte mensual recalculados.');
    } finally { setBusy(''); }
  };

  const saveBook = async (next: PledgeEntry[]) => {
    setMsg('');
    try { await persist({ ...store, books: { ...store.books, [facility]: next } }); }
    catch (e: any) { setMsg(`No se pudo guardar la cartera prendada: ${e?.message || e}`); throw e; }
    // Los cortes con cartera prendada cambian con la lista: el reporte mensual se actualiza.
    const affected = facilityCuts.filter(c => c.pledged);
    if (!affected.length) return;
    try {
      const evaluated = facilityCuts.map(original => {
        const cut = original.pledged ? { ...original, pledged: next } : original;
        const rows = cut.tapeSnapshot ? [] : availableSources.find(t => t.id === cut.loanTapeId)?.rows || [];
        return { cut: original, result: aforoForMonitoring(computeAforoForPeriod(cut, terms, rows, aforoCovenant, gateFor(cut.cutoff)), facilityPaused) };
      });
      await onClientUpdate({ aforoHistory: mergeAforoMonthlyHistory(client.aforoHistory || [], facility, evaluated) });
    } catch (e: any) { setMsg(`La cartera prendada se guardó, pero no se pudo actualizar el reporte mensual: ${e?.message || e}`); }
  };

  const readCeded = async (files: File[]) => {
    setBusy('Leyendo archivos de cartera cedida…'); setMsg('');
    try {
      const XLSX = await import('xlsx');
      const overrides = await db.getClientSetting<MappingOverrides>(client.id, MAPPING_OVERRIDES_KEY, {});
      const additions: CededFile[] = [];
      for (const file of files) {
        const bytes = new Uint8Array(await file.arrayBuffer());
        const wb = /\.csv$/i.test(file.name) ? XLSX.read(decodeLoanTapeCsv(bytes), { type: 'string' }) : XLSX.read(bytes, { type: 'array' });
        const sheets = wb.SheetNames.map((name, i) => ({ name, rows: sheetToRows<any[]>(XLSX, wb.Sheets[name], { header: 1, blankrows: false, defval: null }), hidden: Boolean(wb.Workbook?.Sheets?.[i]?.Hidden) }));
        const res = importLoanTapeSheets(sheets, file.name, { mappingOverrides: overrides });
        if (!res.standardized.length || res.reconciliation.severity === 'blocker' || res.standardized.some(r => r.source_granularity && r.source_granularity !== 'loan')) throw new Error(`«${file.name}»: se requiere cartera a nivel crédito con saldo válido. Revisa el mapeo del archivo.`);
        additions.push({ fileName: file.name, rows: res.standardized, messages: res.reconciliation.messages });
      }
      setCededFiles(previous => [...previous, ...additions]);
      const dates = [...new Set(additions.flatMap(f => f.rows.map(r => r.file_date)).filter(Boolean))];
      if (!form.cutoff && dates.length === 1) setForm(f => ({ ...f, cutoff: dates[0] as string, tapeId: '' }));
    } catch (e: any) { setMsg(`No se agregaron los archivos seleccionados: ${e?.message || e}`); }
    finally { setBusy(''); }
  };

  const addCut = async () => {
    if (mergedCeded.errors.length) { setMsg(mergedCeded.errors.join(' ')); return; }
    if (sourceError) { setMsg(sourceError); return; }
    if (!canSave) { setMsg('Completa la deuda y una fuente de colateral válida antes de guardar.'); return; }
    if (ceded?.rows.some(r => r.file_date && r.file_date !== form.cutoff)) { setMsg('La cartera cedida contiene fechas distintas al corte seleccionado. Carga un archivo del mismo corte.'); return; }
    if (!form.cutoff) { setMsg('Elige la fecha de corte.'); return; }
    if (!Number.isFinite(debt) || debt <= 0) { setMsg(autoDebt === null ? 'Captura el saldo de la deuda de la facility a esa fecha.' : 'El saldo de la deuda al corte, según disposiciones y pagos, es cero.'); return; }
    const cut: AforoCut = {
      pledged: usesBook ? pledgedForCut(activeBook) : undefined,
      covenantGateOverride: gateOverride || undefined, covenantGate: draftGate || undefined,
      debtSource: autoDebt !== null ? 'disposiciones' : 'manual', debtLines: autoDebt !== null ? debtInfo?.lines : undefined,
      id: `a${Date.now()}`, transactionId: facility, cutoff: form.cutoff, debtBalance: debt, notes: form.notes.trim() || undefined,
      ceded: ceded ? { fileName: ceded.fileName, fileNames: ceded.fileNames, rows: compactLoans(ceded.rows) } : undefined,
      createdAt: new Date().toISOString(), createdBy: session.userName,
      termsSnapshot: { ...terms }, loanTapeId: selectedSource?.id, loanTapeName: selectedSource?.name, tapeSnapshot: usesBook ? pledgedTapeSnapshot(activePledges(activeBook, form.cutoff), (selectedSource?.rows || []).filter(r => r.file_date === form.cutoff)) : selectedSource?.rows || [],
    };
    const result = computeAforoForPeriod(cut, terms, selectedSource?.rows || [], aforoCovenant, draftGate);
    cut.snapshot = { ratio: result.ratio, eligible: result.totals.eligible, required: result.required, status: result.status };
    setBusy('Guardando corte…');
    let cutSaved = false;
    try {
      const nextBooks = usesBook || savedBook ? { ...store.books, [facility]: usesBook && selectedSource ? touchPledgeBook(book, matchPledgeBook(activeBook, selectedSource.rows), cut.cutoff) : book } : store.books;
      await persist({ ...store, books: nextBooks, cuts: [...store.cuts.filter(c => !(c.transactionId === facility && c.cutoff === cut.cutoff)), cut] });
      cutSaved = true;
      // El reporte de monitoreo toma el aforo de aquí.
      const evaluated = [...history.filter(h => h.cut.cutoff !== cut.cutoff), { cut, result }];
      await onClientUpdate({ aforoHistory: mergeAforoMonthlyHistory(client.aforoHistory || [], facility, evaluated) });
      setSelectedCut(cut.id); setCededFiles([]); setGateOverride(''); setForm(f => ({ ...f, debt: '', notes: '' }));
      setMsg(`✓ Corte ${cut.cutoff} calculado: aforo ${xS(result.ratio)}${result.required !== null ? ` vs. ${xS(result.required)} requerido${result.tier?.strict != null ? ` (nivel ${result.tier.applied})` : ''}` : ''}.`);
    } catch (e: any) {
      setMsg(`${cutSaved ? 'El corte quedó guardado, pero no se pudo actualizar el reporte de monitoreo. Vuelve a guardar para reintentar' : 'No se pudo guardar el corte'}: ${e?.message || e}`);
    } finally { setBusy(''); }
  };

  // Meses desde el inicio de la prenda (o el primer corte / disposición) hasta el último loan tape o corte.
  const timeline = useMemo(() => aforoMonths(
    [...book.filter(e => !e.removedAt).map(e => pledgeStart(e)), ...(dispositions || []).map(d => d.date)],
    facilityCuts.map(c => ({ id: c.id, cutoff: c.cutoff })), cutoffs), [book, dispositions, facilityCuts, cutoffs]);
  const pendingMonths = timeline.filter(m => m.status === 'pendiente');

  // Calcula y guarda los cortes de los meses con loan tape y sin corte, con la cartera prendada a cada fecha.
  const calculatePending = async () => {
    if (!selectedFacility || !pendingMonths.length || dispositions === null) return;
    if (termsDirty || rulesDirty) { setMsg('Guarda primero los términos o vigencias pendientes.'); return; }
    const created: AforoCut[] = []; const skipped: string[] = [];
    let nextBook = book;
    for (const m of pendingMonths) {
      const cutoff = m.tapeCutoff!;
      const candidates = availableSources.filter(t => t.cutoffs.includes(cutoff));
      if (candidates.length !== 1) { skipped.push(`${monthLabel(m.month)}: ${candidates.length ? 'varios archivos del mismo corte' : 'sin archivo'}`); continue; }
      const source = candidates[0]; const rows = source.rows.filter(r => r.file_date === cutoff);
      const debtAt = facilityDebtAt(dispositions, cutoff);
      if (!debtAt.debt || debtAt.debt <= 0) { skipped.push(`${monthLabel(m.month)}: sin deuda dispuesta a esa fecha`); continue; }
      const pledgedAt = activePledges(book, cutoff);
      if (book.length && !pledgedAt.length) { skipped.push(`${monthLabel(m.month)}: aún no había cartera prendada`); continue; }
      const gate = gateFor(cutoff);
      const cut: AforoCut = {
        id: `a${Date.now()}${created.length}`, transactionId: facility, cutoff, debtBalance: debtAt.debt, debtSource: 'disposiciones', debtLines: debtAt.lines,
        pledged: pledgedAt.length ? pledgedForCut(pledgedAt) : undefined, covenantGate: gate, createdAt: new Date().toISOString(), createdBy: session.userName,
        termsSnapshot: { ...terms }, loanTapeId: source.id, loanTapeName: source.name, tapeSnapshot: pledgedAt.length ? pledgedTapeSnapshot(pledgedAt, rows) : rows, notes: 'Calculado automáticamente desde la línea de tiempo.',
      };
      const result = computeAforoForPeriod(cut, terms, rows, aforoCovenant, gate);
      cut.snapshot = { ratio: result.ratio, eligible: result.totals.eligible, required: result.required, status: result.status };
      if (pledgedAt.length) nextBook = touchPledgeBook(nextBook, matchPledgeBook(pledgedAt, rows), cutoff);
      created.push(cut);
    }
    if (!created.length) { setMsg(`No se calculó ningún mes. ${skipped.join(' · ')}`); return; }
    setBusy(`Calculando ${created.length} mes(es)…`);
    try {
      const nextStore = { ...store, books: book.length ? { ...store.books, [facility]: nextBook } : store.books, cuts: [...store.cuts, ...created] };
      await persist(nextStore);
      const allCuts = [...facilityCuts, ...created].sort((a, b) => a.cutoff.localeCompare(b.cutoff));
      await onClientUpdate({ aforoHistory: mergeAforoMonthlyHistory(client.aforoHistory || [], facility, evaluateCuts(allCuts, aforoCovenant)) });
      setSelectedCut(created.at(-1)!.id);
      setMsg(`✓ ${created.length} mes(es) calculados: ${created.map(c => monthLabel(c.cutoff.slice(0, 7))).join(', ')}.${skipped.length ? ` Sin calcular: ${skipped.join(' · ')}.` : ''}`);
    } catch (e: any) { setMsg(`No se pudieron guardar los meses: ${e?.message || e}`); }
    finally { setBusy(''); }
  };

  const deleteCut = async (id: string) => {
    if (!confirm('¿Eliminar este corte de aforo?')) return;
    setBusy('Eliminando corte…');
    let deleted = false;
    try {
      await persist({ ...store, cuts: store.cuts.filter(c => c.id !== id) });
      deleted = true;
      await onClientUpdate({ aforoHistory: mergeAforoMonthlyHistory(client.aforoHistory || [], facility, history.filter(h => h.cut.id !== id), history.map(h => h.cut.cutoff.slice(0, 7))) });
      setMsg('✓ Corte eliminado y reporte mensual actualizado.');
    } catch (e: any) { setMsg(`${deleted ? 'El corte se eliminó, pero no se pudo sincronizar el reporte mensual' : 'No se pudo eliminar el corte'}: ${e?.message || e}`); }
    finally { setBusy(''); }
  };

  const exportExcel = async () => {
    if (!current) return;
    const target = reserveDownloadTarget();
    const { exportToExcel } = await loadExportModule();
    await exportToExcel(buildAforoSheets(client.name, facilityName, current.cut, terms, current.result, history), `Aforo_${client.name}_${current.cut.cutoff}`, target);
  };

  const r = current?.result;
  const headroom = r ? aforoHeadroom(r) : null;
  const currentTerms = current?.cut.termsSnapshot ?? terms;
  const statusTone = covenantStatusClass(facilityPaused ? 'pausado' : r?.status);

  if (loading) return <p role="status" className="p-6 text-sm text-slate-600">Cargando aforo y fuentes de cartera…</p>;
  if (loadError) return <div role="alert" className="p-6 text-sm text-slate-600"><p>{loadError}</p><button className="mt-2 font-bold text-indigo-600 underline" onClick={() => setReload(n => n + 1)}>Reintentar carga</button></div>;

  if (!selectedFacility) return <div className="rounded-2xl border border-slate-200 bg-white p-6 space-y-2"><h2 className="text-lg font-black text-slate-900">Cobertura y aforo</h2><p className="text-sm text-slate-600">No hay facilities con un covenant financiero de aforo y límite capturado. Configúralo en Indicadores Financieros y asígnalo a una transacción de este cliente.</p><p className="text-xs text-slate-500">Las líneas de Pasivos Institucionales y los indicadores generales del cliente no habilitan una facility de aforo. Los cortes guardados se conservan.</p>{onConfigureFacilities && <button type="button" onClick={onConfigureFacilities} className="rounded-lg bg-indigo-600 px-4 py-2 text-sm font-bold text-white">Configurar aforo en Transacciones</button>}</div>;

  return (
    <div className="space-y-5">
      {facilityPaused && <p className="rounded-xl bg-slate-100 px-4 py-3 text-sm text-slate-600">Línea sin monitoreo. Puedes consultar sus cortes anteriores; no genera incumplimientos vigentes.</p>}
      <div className="flex items-start justify-between gap-3 flex-wrap">
        <div>
          <h2 className="text-lg font-black text-slate-900 flex items-center gap-2"><Scale className="w-5 h-5 text-indigo-600" />Cobertura y aforo</h2>
          <p className="text-sm text-slate-500 mt-0.5">Colateral elegible ÷ deuda. Si hay reporte de cartera cedida se cruza crédito por crédito contra el loan tape del mismo corte; si no, elige toda la cartera o una selección del loan tape.</p>
        </div>
        <label className="text-xs font-bold text-slate-600 flex items-center gap-2">Facility con aforo contractual
          <select aria-label="Facility con aforo contractual" disabled={!!busy} value={facility} onChange={e => { setFacility(e.target.value); setSelectedCut(''); setCededFiles([]); setForm(f => ({ ...f, debt: '', notes: '', tapeId: '' })); }} className="border border-slate-200 rounded-lg px-2 py-1.5 text-sm">
            {eligibleFacilities.map(t => <option key={t.id} value={t.id}>{t.name}</option>)}
          </select>
        </label>
      </div>
      {msg && <p className={`text-xs font-semibold ${msg.startsWith('✓') ? 'text-emerald-700' : 'text-rose-600'}`}>{msg}</p>}
      {busy && <p className="text-xs font-semibold text-indigo-600">{busy}</p>}
      {tapesLoading && <p role="status" className="text-xs text-slate-500">Cargando fuentes de cartera… Ya puedes revisar y preparar los límites.</p>}
      {tapesError && <div role="alert" className="text-xs text-rose-700">{tapesError} <button type="button" className="font-bold underline" onClick={() => setReload(n => n + 1)}>Reintentar fuentes</button></div>}

      <div className="grid grid-cols-1 xl:grid-cols-[minmax(260px,0.65fr)_minmax(0,1.35fr)] items-start gap-4">
        <div className="bg-white border border-slate-200 rounded-2xl p-4 space-y-3">
          <p className="text-xs font-black text-slate-700 uppercase tracking-widest">Términos del aforo — {facilityName}</p>
          <div className="grid grid-cols-1 sm:grid-cols-3 xl:grid-cols-1 gap-3">
            <div><span className={label}>Aforo laxo (covenants en cumplimiento)</span><input aria-label="Aforo requerido" className={inputClass} value={termsDraft.required} onChange={e => setTermsDraft({ ...termsDraft, required: e.target.value })} placeholder="1.2x o 120%" /></div>
            <div><span className={label}>Aforo estricto (algún covenant incumple)</span><input aria-label="Aforo estricto" className={inputClass} value={termsDraft.strict} onChange={e => setTermsDraft({ ...termsDraft, strict: e.target.value })} placeholder="Opcional, p. ej. 1.5x" /></div>
            <div><span className={label}>Elegible hasta (días atraso)</span><input aria-label="Días máximos de atraso elegible" className={inputClass} inputMode="numeric" value={termsDraft.maxDpd} onChange={e => setTermsDraft({ ...termsDraft, maxDpd: e.target.value })} /></div>
            <label className="flex items-end gap-2 text-xs font-semibold text-slate-600 pb-1.5"><input type="checkbox" checked={termsDraft.excludeNotInTape} onChange={e => setTermsDraft({ ...termsDraft, excludeNotInTape: e.target.checked })} />Excluir créditos que no están en el loan tape</label>
          </div>
          <p className="text-[11px] text-slate-500">Regla contractual de elegibilidad; no modifica la clasificación de cartera ni el IMOR. Con aforo estricto, el laxo solo se concede si los demás covenants de la facility están confirmados en cumplimiento al corte; si alguno incumple o no hay dato, se exige el estricto. Las vigencias por fecha cambian el nivel laxo.</p>
          {termsError && <p role="alert" className="text-xs font-semibold text-rose-700">{termsError}</p>}
          {termsDirty && <p className="text-xs font-semibold text-amber-700">Hay términos sin guardar. La evaluación usa los últimos términos guardados; guárdalos antes de calcular otro corte.</p>}
          <button onClick={saveTerms} disabled={!!busy || !!termsError} className="flex items-center gap-1.5 text-xs bg-indigo-600 text-white px-3 py-1.5 rounded-lg font-bold"><Save className="w-3.5 h-3.5" />Guardar términos</button>
          <AforoCriteriaEditor key={`${facility}:${JSON.stringify(terms.criteria || {})}`} criteria={terms.criteria} products={products} disabled={!!busy || loading} onSave={saveCriteria} />
          {aforoCovenant && <AforoPeriodRulesEditor key={`${aforoCovenant.id}:${JSON.stringify(aforoCovenant.formulaByPeriod)}`} covenant={aforoCovenant} disabled={!!busy} saveDisabled={tapesLoading || !!tapesError || termsDirty} onDirtyChange={setRulesDirty} onSave={saveAforoRules} />}
        </div>

        <div className="bg-white border border-slate-200 rounded-2xl p-4 space-y-3">
          <p className="text-xs font-black text-slate-700 uppercase tracking-widest">Nuevo corte</p>
          <div className="grid grid-cols-2 gap-3">
            <div><span className={label}>Fecha de corte (loan tape)</span>
              <input aria-label="Fecha de corte" type="date" list="aforo-cutoffs" className={inputClass} value={form.cutoff} onChange={e => setForm({ ...form, cutoff: e.target.value, tapeId: '' })} />
              <datalist id="aforo-cutoffs">{cutoffs.map(c => <option key={c} value={c} />)}</datalist>
            </div>
            <div><span className={label}>Saldo de la deuda a esa fecha</span>
              {dispositions === null ? <p className="py-1.5 text-sm text-slate-500">Calculando…</p>
                : autoDebt !== null ? <p aria-label="Saldo de la deuda" className="py-1.5 text-sm font-black text-slate-900 tabular-nums">{money(autoDebt)} <span className="text-[11px] font-semibold text-slate-500">disposiciones − pagos de capital</span></p>
                : <input aria-label="Saldo de la deuda" className={inputClass} inputMode="decimal" value={form.debt} onChange={e => setForm({ ...form, debt: e.target.value })} placeholder="$ (sin disposiciones capturadas)" />}
            </div>
          </div>
          {debtInfo && <details className="rounded-lg border border-slate-100 px-3 py-2 text-xs">
            <summary className="cursor-pointer font-bold text-slate-600">{autoDebt !== null ? `Saldo calculado de ${debtInfo.lines.length} disposición(es) al ${form.cutoff || 'corte'}` : 'Sin saldo automático: captura las disposiciones y pagos en Transacciones'}{debtInfo.warnings.length ? ` · ${debtInfo.warnings.length} aviso(s)` : ''}</summary>
            {debtInfo.lines.length > 0 && <table className="mt-2 w-full text-xs"><thead className="text-slate-500"><tr><th className={`${th} text-left`}>Disposición</th><th className={`${th} text-right`}>Monto</th><th className={`${th} text-right`}>Capital pagado</th><th className={`${th} text-right`}>Saldo al corte</th><th className={`${th} text-left`}>Nota</th></tr></thead>
              <tbody>{debtInfo.lines.map(l => <tr key={l.id} className="border-t border-slate-100"><td className={td}>{l.date}</td><td className={`${td} text-right`}>{money(l.amount)}</td><td className={`${td} text-right`}>{money(l.paid)}</td><td className={`${td} text-right font-semibold`}>{money(l.balance)}</td><td className="px-3 py-1.5 text-slate-500">{l.note || ''}</td></tr>)}</tbody></table>}
            {debtInfo.warnings.map((w, i) => <p key={i} className="mt-1 text-[11px] text-amber-700">{w}</p>)}
          </details>}
          <div><label className={label} htmlFor="aforo-source">Loan tape del corte</label>
            <select id="aforo-source" className={inputClass} value={form.tapeId || selectedSource?.id || ''} onChange={e => {
              const source = availableSources.find(t => t.id === e.target.value);
              setForm({ ...form, tapeId: e.target.value, cutoff: source?.cutoffs.includes(form.cutoff) ? form.cutoff : source?.cutoffs.at(-1) || form.cutoff });
            }}>
              <option value="">{availableSources.length ? 'Selecciona un archivo cargado' : 'Este cliente no tiene loan tapes cargados'}</option>
              {availableSources.map(t => <option key={t.id} value={t.id}>{t.fileName} · {t.cutoffs.join(', ') || 'Sin corte'} · {t.rows.length} créditos{t.problem ? ' · Revisar' : ''}</option>)}
            </select>
            <p className="mt-1 text-[11px] text-slate-500">{availableSources.length} archivo(s) cargado(s) para este cliente. Al elegir un archivo se selecciona su corte disponible.</p>
            {sourceError && <p role="alert" className="mt-1 text-xs text-amber-700">{sourceError}</p>}
          </div>
          <div className="flex items-center gap-2 flex-wrap">
            <label className="flex items-center gap-1.5 text-xs font-bold text-slate-700 bg-white border border-slate-200 hover:border-indigo-300 px-3 py-1.5 rounded-lg cursor-pointer">
              <Upload className="w-3.5 h-3.5" />{ceded ? 'Agregar archivos de cartera cedida' : 'Subir cartera cedida (opcional)'}
              <input type="file" multiple disabled={!!busy} accept=".xlsx,.xls,.csv" className="hidden" onChange={e => { const files = Array.from(e.target.files || []) as File[]; if (files.length) void readCeded(files); e.target.value = ''; }} />
            </label>
            {cededFiles.map((file, i) => <span key={i} className="text-xs text-slate-600">{file.fileName}: {file.rows.length} créditos <button disabled={!!busy} onClick={() => setCededFiles(files => files.filter((_, j) => j !== i))} className="text-rose-500 ml-1">Quitar archivo</button></span>)}
          </div>
          {mergedCeded.errors.map((error, i) => <p key={i} role="alert" className="text-xs text-rose-700">{error}</p>)}
          {!ceded && <AforoPledgeBookEditor book={book} cutRows={selectedSource?.rows || []} cutoff={form.cutoff} legacyFrom={!savedBook && legacyBook.length ? legacyCut?.cutoff : null} disabled={!!busy || loading} onChange={saveBook} />}
          {usesBook && selectedSource && <AforoSubstitution book={book} active={activeBook} cutRows={selectedSource.rows} cutoff={form.cutoff} current={preview} computeFor={computeForPledged} clientName={client.name} facilityName={facilityName} disabled={!!busy || loading} onApply={saveBook} />}
          {ceded && <p className="text-xs text-slate-500">Los {ceded.rows.length} créditos de los archivos cedidos definen el colateral; se cruzan contra el loan tape seleccionado. Quita los archivos para usar la cartera prendada guardada.</p>}
          {!selectedSource && !sourceError && <p className="text-[11px] text-amber-700 font-semibold">No hay un loan tape seleccionado para este corte: el aforo se calculará solo con la cartera cedida, sin validar contra el loan tape.</p>}
          <input aria-label="Notas del corte" className={inputClass} value={form.notes} onChange={e => setForm({ ...form, notes: e.target.value })} placeholder="Notas del corte (opcional)" />
          {ceded?.messages.map((message, i) => <p key={i} className="text-[11px] text-slate-500">{message}</p>)}
          {terms.strictRatio != null && <div className="rounded-xl border border-slate-200 p-3 space-y-1.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <p className="text-xs font-bold text-slate-700">Covenants de la facility al corte: <span className={draftGate?.status === 'cumplen' ? 'text-emerald-700' : draftGate?.status === 'incumplen' ? 'text-rose-700' : 'text-amber-700'}>{gateText(draftGate)}</span></p>
              <label className="text-xs text-slate-600 flex items-center gap-1.5">Resultado para el aforo
                <select aria-label="Resultado de covenants para el aforo" value={gateOverride} onChange={e => setGateOverride(e.target.value as typeof gateOverride)} className="rounded-md border border-slate-200 px-2 py-1 text-xs">
                  <option value="">Automático</option><option value="cumplen">Cumplen (laxo)</option><option value="incumplen">Incumplen (estricto)</option>
                </select></label>
            </div>
            <p className="text-[11px] text-slate-500">{draftGate?.statementDate ? `Estado financiero usado: ${draftGate.statementDate}. ` : 'Sin estado financiero a la fecha del corte. '}{draftGate?.failing.length ? `Incumplen: ${draftGate.failing.join(', ')}. ` : ''}{draftGate?.missing.length ? `Sin dato: ${draftGate.missing.length} (${draftGate.missing.slice(0, 3).join(', ')}${draftGate.missing.length > 3 ? '…' : ''}). ` : ''}{draftGate?.passing.length ? `Cumplen: ${draftGate.passing.length}.` : ''}</p>
          </div>}
          <div className="rounded-xl bg-indigo-50 border border-indigo-100 p-3">
            <p className="text-[10px] font-black uppercase text-indigo-700">Vista previa · límite según fecha de corte{preview.tier?.strict != null ? ` · nivel ${preview.tier.applied}` : ''}</p>
            <div className="flex justify-between gap-3 mt-1"><span className="text-2xl font-black text-indigo-950">{tapesLoading || tapesError || sourceError || mergedCeded.errors.length ? 'N/D' : xS(preview.ratio)}</span><span className="text-xs text-indigo-900">Elegible: {tapesLoading || tapesError || sourceError || mergedCeded.errors.length ? '—' : money(preview.totals.eligible)}<br />Límite: {aforoRequirementLabel(preview)}{preview.tier?.strict != null ? ` (laxo ${xS(preview.tier.lax)} / estricto ${xS(preview.tier.strict)})` : ''}<br />Requerido: {money(preview.requiredCollateral)}{preview.totals.missing ? <><br /><span className="font-bold text-rose-700">{preview.totals.missing} prendado(s) no aparecen</span></> : null}{preview.eligibilityChecks?.some(c => !c.ok) ? <><br /><span className="font-bold text-rose-700">{preview.eligibilityChecks.filter(c => !c.ok).length} criterio(s) no se cumplen · {money((preview.totals.ineligibleCriteria ?? 0) + (preview.totals.concentrationExcess ?? 0))} descontado</span></> : null}</span></div>
            <p className="text-xs text-indigo-800 mt-1">{tapesLoading || tapesError || preview.excess === null || sourceError || mergedCeded.errors.length ? 'Completa las fuentes y la deuda para evaluar.' : `Holgura de aforo: ${xS(aforoHeadroom(preview).ratio)} · ${money(aforoHeadroom(preview).collateral)} frente al límite`}</p>
          </div>
          {ceded && selectedSource && !sourceError && !mergedCeded.errors.length && <details className="rounded-xl border border-slate-200 p-3" open>
            <summary className="text-xs font-bold text-slate-700">Cruce previo: {preview.matched} de {preview.totals.loans} encontrados · {preview.totals.balanceDiffs} diferencias de saldo{preview.matchedByFingerprint > 0 ? ` · ${preview.matchedByFingerprint} por huella` : ''}</summary>
            <div className="max-h-56 overflow-auto mt-2"><table className="w-full text-xs"><thead className="sticky top-0 bg-white text-slate-500"><tr><th className={`${th} text-left`}>Crédito</th><th className={`${th} text-right`}>Cedido</th><th className={`${th} text-right`}>Loan tape</th><th className={`${th} text-left`}>Resultado</th></tr></thead><tbody>{preview.rows.slice(0, 100).map((row, i) => <tr key={i} className="border-t border-slate-100"><td className={`${td} font-mono`}>{row.loanId}</td><td className={`${td} text-right`}>{money(row.cededBalance)}</td><td className={`${td} text-right`}>{money(row.tapeBalance)}</td><td className="px-3 py-1.5">{row.tapeBalance === null ? 'No encontrado / sin saldo' : row.flagBalance ? 'Diferencia de saldo' : 'Saldo coincide'}{row.status === 'no_elegible_mora' ? ' · no elegible por mora' : ''}</td></tr>)}</tbody></table></div>
            {preview.rows.length > 100 && <p className="text-[11px] text-slate-500 mt-1">Primeros 100 créditos; el cálculo incluye todos.</p>}
          </details>}
          <button onClick={addCut} disabled={!canSave} className="flex items-center gap-1.5 text-xs bg-slate-900 text-white px-3 py-2 rounded-lg font-bold disabled:opacity-40"><Scale className="w-3.5 h-3.5" />Calcular y guardar corte</button>
        </div>
      </div>

      {timeline.length > 0 && !tapesLoading && !tapesError && <div className="bg-white border border-slate-200 rounded-2xl p-4 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <p className="text-xs font-black text-slate-700 uppercase tracking-widest">Aforo mes a mes · {facilityName}</p>
          {pendingMonths.length > 0 && <button type="button" disabled={!!busy || dispositions === null} onClick={() => void calculatePending()} className="rounded-lg bg-indigo-600 px-3 py-1.5 text-xs font-bold text-white disabled:opacity-40">Calcular {pendingMonths.length} mes(es) pendiente(s)</button>}
        </div>
        <div className="flex gap-2 overflow-x-auto pb-1">
          {timeline.map(m => {
            const h = m.cutId ? history.find(x => x.cut.id === m.cutId) : undefined;
            const selected = !!h && current?.cut.id === h.cut.id;
            const tone = !h ? '' : h.result.status === 'cumple' ? 'border-emerald-200 bg-emerald-50' : h.result.status === 'incumple' ? 'border-rose-200 bg-rose-50' : 'border-slate-200 bg-slate-50';
            return <button key={m.month} type="button" title={m.status === 'sin_tape' ? 'No hay loan tape de este mes: carga la cartera en Loan Tape para medirlo.' : m.status === 'pendiente' ? `Hay loan tape (${m.tapeCutoff}) pero no se ha calculado.` : `Corte ${m.cutoff}${h?.result.condition ? ` · ${aforoConditionText(h.result.condition)}` : ''}`}
              onClick={() => { if (h) setSelectedCut(h.cut.id); else if (m.tapeCutoff) setForm(f => ({ ...f, cutoff: m.tapeCutoff!, tapeId: '' })); }}
              className={`min-w-[92px] shrink-0 rounded-xl border px-3 py-2 text-left ${h ? tone : m.status === 'pendiente' ? 'border-dashed border-indigo-300 bg-white' : 'border-dashed border-slate-200 bg-white'} ${selected ? 'ring-2 ring-indigo-500' : ''}`}>
              <p className="text-[10px] font-black uppercase tracking-wider text-slate-500">{monthLabel(m.month)}</p>
              {h ? <><p className="text-base font-black tabular-nums text-slate-900">{xS(h.result.ratio)}</p><p className={`text-[10px] font-bold ${h.result.status === 'cumple' ? 'text-emerald-700' : h.result.status === 'incumple' ? 'text-rose-700' : 'text-slate-500'}`}>{h.result.status === 'cumple' ? 'Cumple' : h.result.status === 'incumple' ? 'Incumple' : 'Sin evaluar'} · {aforoRequirementLabel(h.result)}</p></>
                : m.status === 'pendiente' ? <><p className="text-sm font-bold text-indigo-700">Por calcular</p><p className="text-[10px] text-slate-500">Hay loan tape</p></>
                : <><p className="text-sm font-bold text-slate-400">Sin dato</p><p className="text-[10px] text-slate-400">Sin loan tape</p></>}
            </button>;
          })}
        </div>
        {timeline.some(m => m.status === 'sin_tape') && <p className="text-[11px] text-slate-500">Los meses «Sin dato» no tienen loan tape cargado; súbelo en la pestaña Loan Tape y aparecerá aquí para calcularse.</p>}
      </div>}

      {r && current && !tapesLoading && !tapesError && (
        <div className="space-y-4">
          <div className="rounded-2xl border border-slate-200 bg-white p-5 text-slate-900">
            <p className="text-xs text-slate-500">Corte guardado · {current.cut.cutoff} · {facilityName}</p>
            <p className="mt-1 text-3xl font-black">{xS(r.ratio)} <span className="text-sm font-medium text-slate-500">/ {aforoRequirementLabel(r)} exigido</span></p>
            <p className="mt-2 text-xs text-slate-500">Fuente: {current.cut.ceded?.fileName || current.cut.loanTapeName || 'Loan tape del corte'} · {current.cut.pledged ? `cartera prendada (${current.cut.pledged.length} créditos)` : current.cut.selectedLoanIndexes ? 'selección del loan tape' : current.cut.ceded ? 'cartera cedida' : 'loan tape completo'} · deuda {current.cut.debtSource === 'disposiciones' ? 'de disposiciones y pagos' : 'capturada'} · {current.cut.termsSnapshot ? 'cartera y elegibilidad conservadas; límite según vigencia' : 'corte anterior: evaluación con términos disponibles'}</p>
            {r.reported && <div className="mt-2 rounded-lg border border-indigo-200 bg-indigo-50 p-3 text-xs text-slate-700">
              <p className="font-bold text-indigo-800">Aforo oficial: {r.reported.source} · {r.reported.fileName} ({r.reported.reportDate})</p>
              {r.reported.components?.length ? <table className="mt-1 w-full"><tbody>
                {r.reported.components.map(c => <tr key={c.label}><td className="py-0.5">{c.sign < 0 ? '− ' : '+ '}{c.label}</td><td className="text-right font-mono">{money(c.value)}</td></tr>)}
                <tr className="border-t border-indigo-200 font-bold"><td className="py-0.5">= Colateral del aforo</td><td className="text-right font-mono">{money(r.reported.collateral)}</td></tr>
                <tr className="font-bold"><td className="py-0.5">÷ Saldo de la deuda {r.debtUsed !== undefined && Math.abs(r.debtUsed - r.reported.principal) >= 0.5 ? '(FinMonitor: disposiciones y pagos)' : '(reporte)'}</td><td className="text-right font-mono">{money(r.debtUsed ?? r.reported.principal)}</td></tr>
              </tbody></table> : null}
              {r.trusteeRatio != null && r.debtUsed !== undefined && Math.abs(r.debtUsed - r.reported.principal) >= 0.5 && <p className="mt-1 text-slate-600">Razón del fiduciario con su saldo de principal ({money(r.reported.principal)}): {xS(r.trusteeRatio)}</p>}
              {r.computedRatio != null && <p className="mt-1 text-slate-500">Cálculo de FinMonitor con la cartera prendada y el loan tape (referencia): {xS(r.computedRatio)}{r.computedEligible != null ? ` · colateral ${money(r.computedEligible)}` : ''}</p>}
              {r.reported.notes && <p className="mt-1 text-amber-700">{r.reported.notes}</p>}
            </div>}
            {r.condition && <p className="mt-1 text-xs font-semibold text-slate-700">{aforoConditionText(r.condition)}</p>}
            {r.tier?.strict != null && <p className="mt-1 text-xs font-semibold text-slate-700">Nivel exigido: <span className={r.tier.applied === 'estricto' ? 'text-rose-700' : 'text-emerald-700'}>{r.tier.applied === 'estricto' ? 'estricto' : 'laxo'} {xS(r.required)}</span> · laxo {xS(r.tier.lax)} / estricto {xS(r.tier.strict)} · {gateText(r.tier.gate)}{r.tier.gate?.failing.length ? ` (incumplen: ${r.tier.gate.failing.join(', ')})` : ''}</p>}
            {!headroom?.upper && r.requiredCollateral !== null && r.requiredCollateral > 0 && r.ratio !== null && <><div className="mt-3 h-2 rounded-full bg-slate-100 overflow-hidden"><div className={`h-full ${covenantStatusBarClass(r.status)}`} style={{ width: `${Math.min(100, r.totals.eligible / r.requiredCollateral * 100)}%` }} /></div><p className="mt-1 text-xs text-slate-500">{(r.totals.eligible / r.requiredCollateral * 100).toFixed(2)}% del colateral requerido cubierto</p></>}
            {current.cut.notes && <p className="mt-2 text-xs">{current.cut.notes}</p>}
          </div>
          {r.rows.some(x => x.dpd === null) && <p className="text-xs text-amber-700"><AlertTriangle className="inline w-4 h-4 mr-1" />Hay {r.rows.filter(x => x.dpd === null).length} créditos sin días de atraso. La elegibilidad por mora requiere revisión.</p>}
          <div className="grid grid-cols-2 md:grid-cols-3 xl:grid-cols-6 gap-3">
            {[
              { k: 'Aforo', v: xS(r.ratio), d: r.required !== null ? `Límite ${aforoRequirementLabel(r)}` : 'Sin requerido' },
              { k: 'Colateral elegible', v: money(r.totals.eligible), d: `${r.rows.filter(x => x.status === 'elegible').length} créditos` },
              { k: 'Deuda', v: money(current.cut.debtBalance), d: `Corte ${current.cut.cutoff}` },
              { k: 'Holgura de aforo', v: xS(headroom?.ratio ?? null), d: headroom?.ratio === null ? 'Sin datos para medir el margen' : `${money(headroom?.collateral)} frente al ${headroom?.upper ? 'máximo' : 'mínimo'}` },
              { k: 'No elegible por mora', v: money(r.totals.ineligibleDpd), d: `> ${currentTerms.maxDpdEligible} días` },
              r.mode === 'seleccion' && current.cut.pledged
                ? { k: 'Prendados sin saldo', v: String((r.totals.missing ?? 0) + r.rows.filter(x => x.status === 'sin_saldo').length), d: `${r.totals.missing ?? 0} no aparecen en el tape` }
                : { k: 'No están en loan tape', v: money(r.totals.notInTape), d: r.mode === 'cedida' ? `${r.matched}/${r.totals.loans} cruzados` : 'Sin cartera cedida' },
            ].map(t => (
              <div key={t.k} className={`border rounded-xl p-3 ${t.k === 'Holgura de aforo' ? statusTone : 'bg-white border-slate-200'}`}>
                <p className="text-[10px] font-black uppercase tracking-wider text-slate-500">{t.k}</p>
                <p className={`text-lg font-black mt-0.5 tabular-nums ${t.k === 'Holgura de aforo' ? covenantStatusTextClass(r.status) : 'text-slate-900'}`}>{t.v}</p>
                <p className="text-[11px] font-semibold text-slate-400 mt-0.5">{t.d}</p>
              </div>
            ))}
          </div>
          <div className={`flex items-center justify-between gap-3 border rounded-xl px-4 py-3 text-sm font-bold ${statusTone}`}>
            <span className="flex items-center gap-2">
              {r.status === 'cumple' ? <CheckCircle2 className="w-4 h-4" /> : r.status === 'incumple' ? <XCircle className="w-4 h-4" /> : <AlertTriangle className="w-4 h-4" />}
              {r.status === 'no_aplica' ? 'El aforo no aplica en la fecha de este corte' : r.status === 'pausado' ? 'Sin monitoreo: se conservan los valores históricos de esta línea' : r.status === 'cumple' ? 'Cumple el aforo requerido' : r.status === 'incumple' ? `Incumple${r.breachLevel ? ` · nivel ${r.breachLevel}` : ''} el ${headroom?.upper ? 'máximo' : 'mínimo'} de aforo: holgura ${xS(headroom?.ratio ?? null)} (${money(headroom?.collateral)})` : r.status === 'sin_deuda' ? 'Sin deuda válida para evaluar' : r.status === 'sin_colateral' ? 'Sin colateral del corte para evaluar' : 'Captura el aforo requerido en los términos para evaluar cumplimiento'}
              {r.mode === 'cedida' && !r.tapeAvailable && ' · sin loan tape de ese corte para validar la cartera cedida'}
            </span>
            <button onClick={exportExcel} className="flex items-center gap-1.5 text-xs bg-white border border-slate-200 text-slate-700 px-3 py-1.5 rounded-lg font-bold"><Download className="w-3.5 h-3.5" />Excel</button>
          </div>

          {r.eligibilityChecks && r.eligibilityChecks.length > 0 && <div className="bg-white border border-slate-200 rounded-2xl p-4">
            <div className="flex flex-wrap items-baseline justify-between gap-2 mb-2">
              <p className="text-xs font-black text-slate-700 uppercase tracking-widest">Criterios de elegibilidad · {r.eligibilityChecks.filter(c => c.ok && !c.unknown).length} de {r.eligibilityChecks.length} se cumplen{r.eligibilityChecks.some(c => c.unknown) ? ` · ${r.eligibilityChecks.filter(c => c.unknown).length} sin dato` : ''}</p>
              <p className="text-xs text-slate-500 tabular-nums">Descontado: {money((r.totals.ineligibleCriteria ?? 0) + (r.totals.concentrationExcess ?? 0))}</p>
            </div>
            <div className="overflow-x-auto"><table className="w-full text-xs">
              <thead className="text-slate-500"><tr><th className={`${th} text-left`}>Criterio</th><th className={`${th} text-left`}>Límite</th><th className={`${th} text-left`}>Observado</th><th className={`${th} text-right`}>Descontado</th><th className={`${th} text-left`}>Resultado</th></tr></thead>
              <tbody>{r.eligibilityChecks.map(c => <tr key={c.id} className="border-t border-slate-100">
                <td className="px-3 py-1.5 font-semibold text-slate-800">{c.label}</td><td className="px-3 py-1.5 text-slate-600">{c.limit}</td>
                <td className="px-3 py-1.5 text-slate-600">{c.observed}</td><td className={`${td} text-right`}>{money(c.excluded)}</td>
                <td className="px-3 py-1.5">{c.unknown ? <span className="inline-flex items-center gap-1 rounded-md border border-slate-200 bg-slate-50 px-2 py-0.5 text-[10px] font-bold text-slate-600"><AlertTriangle className="w-3 h-3" />Sin dato</span> : <span className={`inline-flex items-center gap-1 rounded-md border px-2 py-0.5 text-[10px] font-bold ${c.ok ? 'border-emerald-200 bg-emerald-50 text-emerald-700' : 'border-rose-200 bg-rose-50 text-rose-700'}`}>{c.ok ? <CheckCircle2 className="w-3 h-3" /> : <XCircle className="w-3 h-3" />}{c.ok ? 'Cumple' : 'No cumple'}</span>}</td>
              </tr>)}</tbody>
            </table></div>
          </div>}

          {(() => {
            const filtered = r.rows.filter(x => (!onlyIssues || x.status !== 'elegible' || x.flagBalance || x.dpd === null || !!x.concentrationHaircut || x.pledgedPct != null || x.pledgedAmount != null) && `${x.loanId} ${x.client}`.toLocaleLowerCase('es-MX').includes(search.toLocaleLowerCase('es-MX')));
            const issues = filtered.slice(0, 100);
            return (
              <div className="bg-white border border-slate-200 rounded-2xl p-4">
                <div className="flex items-center justify-between flex-wrap gap-2 mb-3"><p className="text-xs font-black text-slate-700 uppercase tracking-widest">Detalle del colateral · {filtered.length} créditos</p><label className="text-xs text-slate-600"><input type="checkbox" checked={onlyIssues} onChange={e => setOnlyIssues(e.target.checked)} /> Solo por revisar</label></div>
                <input aria-label="Buscar crédito o cliente" className={`${inputClass} mb-3`} placeholder="Buscar crédito o cliente" value={search} onChange={e => setSearch(e.target.value)} />
                {!issues.length && <p className="text-xs text-slate-500 py-3">No hay créditos con estos filtros.</p>}
                {filtered.length > 100 && <p className="text-xs text-slate-500 mb-2">Se muestran 100 de {filtered.length}. Exporta Excel para consultar el detalle completo.</p>}
                <div className="max-h-80 overflow-auto">
                  <table className="w-full text-xs">
                    <thead className="sticky top-0 bg-slate-50"><tr className="text-left text-slate-500"><th className={th}>Crédito</th><th className={th}>Cliente</th>{r.mode === 'cedida' && <th className={`${th} text-right`}>Saldo cedido</th>}<th className={`${th} text-right`}>Saldo loan tape</th><th className={`${th} text-right`}>Prenda</th><th className={`${th} text-right`}>Colateral</th><th className={`${th} text-right`}>Días atraso</th><th className={th}>Motivo</th></tr></thead>
                    <tbody>{issues.map((x, i) => (
                      <tr key={i} className="border-t border-slate-100">
                        <td className={`${td} font-mono`}>{x.loanId}</td><td className="px-3 py-1.5 max-w-[240px] truncate" title={x.client}>{x.client}</td>
                        {r.mode === 'cedida' && <td className={`${td} text-right`}>{money(x.cededBalance)}</td>}<td className={`${td} text-right`}>{money(x.tapeBalance)}</td>
                        <td className={`${td} text-right`}>{x.pledgedAmount != null ? `hasta ${money(x.pledgedAmount)}` : x.pledgedPct != null ? `${(x.pledgedPct * 100).toFixed(2)}%` : '100.00%'}</td>
                        <td className={`${td} text-right font-semibold`}>{money(x.collateral)}</td>
                        <td className={`${td} text-right`}>{x.dpd ?? '—'}</td>
                        <td className={`px-3 py-1.5 font-semibold ${x.status === 'elegible' && !x.flagBalance && x.dpd !== null ? 'text-slate-600' : 'text-rose-700'}`}>{x.status === 'no_elegible_criterio' ? x.reason || STATUS_LABEL[x.status] : x.status !== 'elegible' ? STATUS_LABEL[x.status] : x.concentrationHaircut ? `Exceso de concentración: ${money(x.concentrationHaircut)} no elegible` : x.flagBalance ? 'Saldo cedido ≠ loan tape' : x.dpd === null ? 'Sin dato de mora' : x.pledgedPct != null || x.pledgedAmount != null ? 'Elegible · prenda parcial' : 'Elegible'}</td>
                      </tr>
                    ))}</tbody>
                  </table>
                </div>
              </div>
            );
          })()}
          <AforoPledgedProfile result={r} cutoff={current.cut.cutoff} historyRows={historyRows} book={current.cut.pledged ? savedBook || current.cut.pledged : undefined} />
        </div>
      )}

      {history.length > 0 && (
        <div className="grid grid-cols-1 xl:grid-cols-2 gap-4">
          <div className="bg-white border border-slate-200 rounded-2xl p-4">
            <p className="text-xs font-black text-slate-700 uppercase tracking-widest mb-2">Histórico de aforo</p>
            <ResponsiveContainer width="100%" height={220}>
              <LineChart data={history.map(h => ({ corte: h.cut.cutoff, aforo: h.result.ratio, requerido: h.result.required }))}>
                <CartesianGrid strokeDasharray="3 3" vertical={false} />
                <XAxis dataKey="corte" fontSize={10} />
                <YAxis fontSize={10} tickFormatter={(v: number) => `${v.toFixed(2)}x`} width={40} />
                <Tooltip formatter={(v: number) => xS(v)} />
                <Line name="Requerido" dataKey="requerido" stroke="#ef4444" strokeDasharray="4 4" dot={false} />
                <Line name="Aforo" dataKey="aforo" stroke="#4f46e5" strokeWidth={2} dot={{ r: 3 }} />
              </LineChart>
            </ResponsiveContainer>
          </div>
          <div className="bg-white border border-slate-200 rounded-2xl p-4">
            <p className="text-xs font-black text-slate-700 uppercase tracking-widest mb-2">Cortes</p>
            <div className="overflow-x-auto"><table className="w-full text-xs">
              <thead><tr className="text-left text-slate-500"><th className={th}>Corte</th><th className={th}>Colateral</th><th className={`${th} text-right`}>Deuda</th><th className={`${th} text-right`}>Aforo</th><th className={`${th} text-right`}>Límite</th><th className={`${th} text-right`}>Holgura</th><th className={th}>Estatus</th><th className={th} /></tr></thead>
              <tbody>{[...history].reverse().map(h => (
                <tr key={h.cut.id} onClick={() => setSelectedCut(h.cut.id)} className={`border-t border-slate-100 cursor-pointer ${current?.cut.id === h.cut.id ? 'bg-indigo-50' : 'hover:bg-slate-50'}`}>
                  <td className={`${td} font-bold`}>{h.cut.cutoff}</td>
                  <td className={td}>{h.result.mode === 'cedida' ? 'Cartera cedida' : h.cut.pledged ? 'Cartera prendada' : h.result.mode === 'seleccion' ? 'Selección del tape' : 'Loan tape'}</td>
                  <td className={`${td} text-right`}>{money(h.cut.debtBalance)}</td>
                  <td className={`${td} text-right font-black`}>{xS(h.result.ratio)}</td>
                  <td className={`${td} text-right`}>{aforoRequirementLabel(h.result)}{h.result.tier?.strict != null && <span className="block text-[10px] text-slate-400">{h.result.tier.applied}</span>}</td>
                  <td className={`${td} text-right`}>{xS(aforoHeadroom(h.result).ratio)}</td>
                  <td className="px-3 py-1.5"><span className={`inline-flex rounded-lg border px-2.5 py-1.5 text-[10px] font-black ${covenantStatusClass(h.result.status, 'period')}`}>{h.result.status === 'no_aplica' ? 'No aplica' : h.result.status === 'pausado' ? 'Sin monitoreo' : h.result.status === 'cumple' ? 'Cumple' : h.result.status === 'incumple' ? `Incumple${h.result.breachLevel ? ` · nivel ${h.result.breachLevel}` : ''}` : h.result.status === 'sin_deuda' ? 'Sin deuda' : h.result.status === 'sin_colateral' ? 'Sin colateral' : 'Sin requerido'}</span></td>
                  <td className="px-3 py-1.5 text-right"><button aria-label={`Eliminar corte ${h.cut.cutoff}`} disabled={!!busy} onClick={e => { e.stopPropagation(); void deleteCut(h.cut.id); }} className="text-slate-300 hover:text-rose-500"><Trash2 className="w-3.5 h-3.5" /></button></td>
                </tr>
              ))}</tbody>
            </table></div>
          </div>
        </div>
      )}
    </div>
  );
}
