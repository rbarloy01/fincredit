import { consolidateStatementVersions } from '../lib/statementVersions';
// FinMonitor DB — Supabase backend
import { supabase } from '../lib/supabase';
import { normalizeFinancialNumberString, parseFinancialNumber } from '../lib/numberParsing';
import { logDiag } from '../lib/telemetry';
import { withHierarchySections } from '../lib/accountClassification';
import { transactionPipelineKey, withCovenantMonitoring, withTransactionMonitoring, type TransactionMonitoringMap } from '../lib/transactionMonitoring';
import { summarizeLifecycleLoanTape, type LifecycleLoanTape } from '../lib/lifecycleLoanTape';
import { concurrentReads } from '../lib/concurrentReads';
import { indexRowsFromTape, mergeLoanIndex, staleTapes, tapeCutoffOf, type LoanIndex, type LoanIndexTape } from '../lib/loanIndex';
import { gunzipText, gzipText } from '../lib/gzipText';
import { COVENANT_RULES_KEY } from '../lib/covenantPeriodRules';
import { EXTERNAL_COVENANT_KEY } from '../lib/externalCovenants';
import { connectCrmTransactions, transactionDispositionsKey, type CrmTransactionMeta } from '../lib/crmTransactionLinks';
import type { MasterOrgPipelineMeta } from '../lib/pipelineAnalytics';
import type { FacilityDisposition } from '../lib/facilityLife';

export type Role = 'manager' | 'analyst' | 'pending';
export type ActiveRole = Exclude<Role, 'pending'>;

export interface User {
  id: string;
  name: string;
  email: string;
  role: Role;
  createdAt: string;
}

export type ClientStatus = 'activo' | 'dormant' | 'cerrado';

export interface Client {
  id: string;
  orgId?: string;
  status?: ClientStatus;
  name: string;
  taxId: string;
  industry: string;
  score: string;
  currency: 'MXN' | 'USD' | 'EUR';
  totalCreditValue: number;
  creditType: string[];
  contractName: string;
  analystName: string;
  createdBy: string;
  createdAt: string;
  paymentHistory: Array<{
    month: string;
    // late = pagó, pero con atraso (amarillo «!»); unpaid = no pagó / vencido.
    principalStatus: 'paid' | 'late' | 'unpaid' | 'none';
    interestStatus: 'paid' | 'late' | 'unpaid' | 'none';
    principalAmount?: string;
    interestAmount?: string;
    transactionId?: string;
  }>;
  currentDue: number;
  maxDefaultDays: number;
  maxDefaultAmount: number;
  defaultFrequency12m: number;
  opinion: string;
  aforoRequerido: string;
  aforoHistory: Array<{ month: string; value: string; status: 'good' | 'warning' | 'bad'; transactionId?: string; evaluated?: boolean; missingAsBreach?: boolean }>;
  documentation: Array<{ id: string; name: string; date: string; periodicity: string; isCompliant: boolean; comments: string }>;
  reportDate: string;
  frequency: 'mensual' | 'trimestral';
  lastPeriod: string;
  logoLeft?: string;
  logoRight?: string;
  eligibilityCriteria: Array<{ id: string; label: string; metric: string; operator: '<=' | '>=' | '<' | '>' | '='; threshold: number; unit?: '%' | 'x' | '' }>;
  fiscalBuroStatus: {
    satAlCorriente?: boolean | null;
    satNotes?: string;
    buroScore?: number | null;
    buroFechaConsulta?: string;
    buroDocumentoId?: string;
  };
  operationsNotes: string;
}

export interface CustomField {
  id: string;
  clientId: string;
  label: string;
  value: string;
  fieldType: 'text' | 'number' | 'date';
}

export type CrmInfluence = 'low' | 'medium' | 'high' | 'decision_maker';
export type CrmRelationship = 'champion' | 'neutral' | 'risk';
export type CrmActivityType = 'call' | 'meeting' | 'email' | 'task' | 'note' | 'review';
export type CrmActivityStatus = 'planned' | 'done' | 'canceled';
export type CrmPriority = 'low' | 'normal' | 'high';

export interface CrmContact {
  id: string;
  clientId: string;
  name: string;
  title: string;
  department: string;
  email: string;
  phone: string;
  influence: CrmInfluence;
  relationship: CrmRelationship;
  isPrimary: boolean;
  notes: string;
  createdBy: string;
  createdAt: string;
  updatedAt: string;
}

export interface CrmActivity {
  id: string;
  clientId: string;
  contactId?: string;
  type: CrmActivityType;
  phase: string;
  recordType: string;
  nextStage: string;
  contactName: string;
  analystName: string;
  subject: string;
  quickNote: string;
  nextStep: string;
  detail: string;
  status: CrmActivityStatus;
  priority: CrmPriority;
  dueAt?: string;
  completedAt?: string;
  ownerId?: string;
  createdBy: string;
  createdAt: string;
  updatedAt: string;
}

export interface CrmTimelineItem {
  id: string;
  kind: 'contact' | 'activity';
  title: string;
  detail: string;
  at: string;
  status?: string;
}

export interface Transaction {
  monitoringPaused?: boolean;
  id: string;
  clientId: string;
  name: string;
  description: string;
  date: string;
  creditType: string;
  originalAmount: number;
  currency: string;
  signedAt: string;
  maturityAt: string;
  createdBy: string;
  createdAt: string;
}

export interface ContractFile {
  id: string;
  transactionId: string;
  clientId: string;
  sourceDocumentId?: string;
  originalName: string;
  mimeType: string;
  base64Data: string;
  uploadedAt: string;
  extractionStatus: 'pending' | 'processing' | 'done' | 'error';
  extractedCovenants?: any;
}

export interface Covenant_DB {
  monitoringPaused?: boolean;
  id: string;
  clientId: string;
  transactionId?: string;
  name: string;
  type: 'financial' | 'hacer' | 'noHacer' | 'externo';
  formula: string;
  threshold: string;
  operator: 'gt' | 'lt' | 'gte' | 'lte' | 'none';
  description: string;
  complianceStatus?: string;
  formulaByPeriod?: Record<string, string>;
  isCustom: boolean;
  extractedFrom?: string;
  createdAt: string;
}

export interface CovenantAnnotation {
  id: string;
  covenantId: string;
  userId: string;
  userName: string;
  text: string;
  createdAt: string;
}

export interface FinancialStatement_DB {
  id: string;
  clientId: string;
  sourceDocumentId?: string;
  sourceCompanyName?: string;
  documentType?: string;
  period: string;
  periodDate: string;
  uploadDate: string;
  fileName: string;
  rawLineItems: Array<{ name: string; value: number; source?: string; sectionPath?: string | null; statementType?: 'balance_general' | 'estado_resultados' | 'flujo_efectivo' | 'otro'; role?: 'detail' | 'subtotal' | 'total'; parent?: string | null }>;
  mappedData: {
    revenue: number; cogs: number; operatingExpenses: number; ebitda: number;
    interestExpense: number; netIncome: number; currentAssets: number;
    currentLiabilities: number; totalDebt: number; totalAssets: number; equity: number;
    [key: string]: number;
  };
  extraAccounts: Array<{ key: string; label: string; value: number }>;
}

const EMPTY_MAPPED_DATA: FinancialStatement_DB['mappedData'] = {
  revenue: 0,
  cogs: 0,
  operatingExpenses: 0,
  ebitda: 0,
  interestExpense: 0,
  netIncome: 0,
  currentAssets: 0,
  currentLiabilities: 0,
  totalDebt: 0,
  totalAssets: 0,
  equity: 0,
};

export interface LoanTape_DB {
  id: string;
  clientId: string;
  sourceDocumentId?: string;
  name: string;
  uploadDate: string;
  editedAt?: string;   // extracted_data._editedAt: última edición del contenido (el índice de créditos lo compara)
  fileName: string;
  tapeType: 'credito' | 'factoraje' | 'otro';
  extractedData: any;
  analystState?: {
    workspaceBlocks?: any[];
    qa?: {
      draft?: string;
      question?: string;
      answer?: string;
      updatedAt?: string;
    };
    updatedAt?: string;
  };
}

export interface SourceDocument {
  id: string;
  orgId: string;
  clientId?: string;
  sourceKind: 'upload' | 'drive' | 'external';
  fileName: string;
  mimeType: string;
  sizeBytes: number;
  documentType: 'financial_statement' | 'loan_tape' | 'institutional_liability' | 'contract' | 'other' | 'unknown';
  storageBucket?: string;
  storagePath?: string;
  extractionStatus: string;
  uploadedBy?: string;
  createdAt: string;
}

// Pasivos Institucionales — the mirror of LoanTape_DB for the other side of the
// balance sheet: who is lending money TO the client, not who the client lends to.
// One row per facility/credit line rather than one row per uploaded file, since
// a client's institutional funding sources are a short, human-scale list.
export interface InstitutionalLiability_DB {
  id: string;
  clientId: string;
  sourceDocumentId?: string;
  lenderName: string;
  liabilityType: 'linea_credito' | 'prestamo_simple' | 'bono' | 'otro';
  originalAmount: number | null;
  currentBalance: number | null;
  currency: string;
  interestRate: number | null; // all-in annual rate as a decimal (0.12 = 12%)
  rateDescription?: string; // human-readable formula, e.g. "TIIE + 350 pb"
  originationDate?: string;
  maturityDate?: string;
  amortization?: string;
  guarantee?: string;
  notes?: string;
  createdAt: string;
  updatedAt: string;
}

// Company-level (not facility/transaction-level) default risk assessment.
// zScore/classification are entered manually — no calculation formula is
// implemented yet.
export interface CompanyDefaultAssessment_DB {
  id: string;
  clientId: string;
  zScore: number | null;
  classification?: string;
  isDefault: boolean;
  defaultDate?: string;
  notes?: string;
  createdAt: string;
  updatedAt: string;
}

export type RolloutGuardFeature = 'crm' | 'lifecycle';

export interface RolloutMigrationStatus {
  file: string;
  reason: string;
}

export interface RolloutGuardResult {
  missing: RolloutMigrationStatus[];
  unverified: RolloutMigrationStatus[];
}

const FINANCIAL_DOCUMENT_BUCKET = 'financial-documents';

// ── Row mappers ───────────────────────────────────────────────────────────────

const FINANCIAL_KEYS = new Set([
  'amount', 'original_amount', 'originalAmount', 'outstanding_balance', 'outstandingBalance',
  'balance', 'current_due', 'currentDue', 'max_default_amount', 'maxDefaultAmount',
  'total_credit_value', 'totalCreditValue', 'revenue', 'cogs', 'operatingExpenses',
  'operating_expenses', 'ebitda', 'interestExpense', 'interest_expense', 'netIncome',
  'net_income', 'currentAssets', 'current_assets', 'currentLiabilities',
  'current_liabilities', 'totalDebt', 'total_debt', 'totalAssets', 'total_assets',
  'equity', 'value', 'pct', 'percentage', 'rate', 'interest_rate', 'avg_interest_rate',
  'days_overdue', 'avg_days_overdue', 'count', 'riskScore',
]);

export function normalizeFinancialWriteValue(value: unknown): number {
  return parseFinancialNumber(value, 0);
}

function normalizeFinancialObject<T extends Record<string, any>>(obj: T, preserveNullish = false): T {
  return Object.fromEntries(
    Object.entries(obj || {}).map(([key, value]) => [
      key,
      FINANCIAL_KEYS.has(key) && (!preserveNullish || (value !== null && value !== undefined && value !== ''))
        ? normalizeFinancialWriteValue(value)
        : value,
    ]),
  ) as T;
}

function normalizeRawLineItems(items: FinancialStatement_DB['rawLineItems'] = []) {
  return items.map(item => ({
    ...item,
    name: String(item.name || '').trim(),
    value: normalizeFinancialWriteValue(item.value),
    sectionPath: item.sectionPath ?? null,
    statementType: item.statementType || 'otro',
  }));
}

function normalizeExtraAccounts(accounts: FinancialStatement_DB['extraAccounts'] = []) {
  return accounts.map(account => ({
    ...account,
    key: String(account.key || '').trim(),
    label: String(account.label || '').trim(),
    value: normalizeFinancialWriteValue(account.value),
  }));
}

function normalizeMappedData(mappedData: FinancialStatement_DB['mappedData']) {
  return normalizeFinancialObject({ ...mappedData });
}

function normalizeLoanTapeData(data: any): any {
  if (!data || typeof data !== 'object') return data;
  if (Array.isArray(data)) return data;
  const next = { ...data };
  if (Array.isArray(next._standardized)) {
    next._standardized = next._standardized.map((row: any) => normalizeFinancialObject({ ...row }, true));
  }
  if (next._analysis && typeof next._analysis === 'object') {
    next._analysis = normalizeKnownFinancialJson(next._analysis);
  }
  return next;
}

function normalizeKnownFinancialJson(value: any): any {
  if (Array.isArray(value)) return value.map(normalizeKnownFinancialJson);
  if (!value || typeof value !== 'object') return value;
  return Object.fromEntries(
    Object.entries(value).map(([key, item]) => {
      if (FINANCIAL_KEYS.has(key)) return [key, item === null || item === undefined || item === '' ? item : normalizeFinancialWriteValue(item)];
      if (Array.isArray(item) || (item && typeof item === 'object')) return [key, normalizeKnownFinancialJson(item)];
      return [key, item];
    }),
  );
}

function normalizeAforoHistory(value: any): Client['aforoHistory'] {
  if (!Array.isArray(value)) return [];
  return value.map(item => {
    if (!item || typeof item !== 'object') return item;
    const transactionId = item.transactionId || item.transaction_id || undefined;
    const normalized = { ...item, transactionId };
    delete normalized.transaction_id;
    if (!normalized.transactionId) delete normalized.transactionId;
    return normalized;
  });
}

function normalizePaymentHistory(value: any): Client['paymentHistory'] {
  if (!Array.isArray(value)) return [];
  return value.map(item => {
    if (!item || typeof item !== 'object') return item;
    const transactionId = item.transactionId || item.transaction_id || undefined;
    const normalized = { ...item, transactionId };
    delete normalized.transaction_id;
    if (!normalized.transactionId) delete normalized.transactionId;
    return normalized;
  });
}

function toClient(r: any): Client {
  return {
    id: r.id, orgId: r.org_id || '', status: (r.status as ClientStatus) || 'activo', name: r.name, taxId: r.tax_id || '', industry: r.industry || '',
    score: r.score || '', currency: r.currency || 'MXN',
    totalCreditValue: normalizeFinancialWriteValue(r.total_credit_value), creditType: r.credit_type || [],
    contractName: r.contract_name || '', analystName: r.analyst_name || '',
    createdBy: r.created_by || '', createdAt: r.created_at,
    paymentHistory: normalizePaymentHistory(r.payment_history), currentDue: normalizeFinancialWriteValue(r.current_due),
    maxDefaultDays: normalizeFinancialWriteValue(r.max_default_days), maxDefaultAmount: normalizeFinancialWriteValue(r.max_default_amount),
    defaultFrequency12m: normalizeFinancialWriteValue(r.default_frequency_12m), opinion: r.opinion || '',
    aforoRequerido: r.aforo_requerido || '', aforoHistory: normalizeAforoHistory(r.aforo_history),
    documentation: r.documentation || [], reportDate: r.report_date || '',
    frequency: r.frequency || 'mensual', lastPeriod: r.last_period || '',
    logoLeft: r.logo_left, logoRight: r.logo_right,
    eligibilityCriteria: r.eligibility_criteria || [], fiscalBuroStatus: r.fiscal_buro_status || {},
    operationsNotes: r.operations_notes || '',
  };
}

function fromClient(c: Omit<Client, 'id' | 'createdAt'>): any {
  return {
    ...(c.orgId ? { org_id: c.orgId } : {}),
    status: c.status || 'activo',
    name: c.name, tax_id: c.taxId, industry: c.industry, score: c.score,
    currency: c.currency, total_credit_value: normalizeFinancialWriteValue(c.totalCreditValue), credit_type: c.creditType,
    contract_name: c.contractName, analyst_name: c.analystName, created_by: c.createdBy || null,
    payment_history: c.paymentHistory, current_due: normalizeFinancialWriteValue(c.currentDue),
    max_default_days: normalizeFinancialWriteValue(c.maxDefaultDays), max_default_amount: normalizeFinancialWriteValue(c.maxDefaultAmount),
    default_frequency_12m: c.defaultFrequency12m, opinion: c.opinion,
    aforo_requerido: c.aforoRequerido, aforo_history: c.aforoHistory,
    documentation: c.documentation, report_date: c.reportDate,
    frequency: c.frequency, last_period: c.lastPeriod,
    logo_left: c.logoLeft || null, logo_right: c.logoRight || null,
    eligibility_criteria: c.eligibilityCriteria, fiscal_buro_status: c.fiscalBuroStatus,
    operations_notes: c.operationsNotes,
  };
}

function toTransaction(r: any): Transaction {
  return {
    id: r.id, clientId: r.client_id, name: r.name, description: r.description || '',
    date: r.date || '', creditType: r.credit_type || '', originalAmount: normalizeFinancialWriteValue(r.original_amount),
    currency: r.currency || 'MXN', signedAt: r.signed_at || '', maturityAt: r.maturity_at || '',
    createdBy: r.created_by || '', createdAt: r.created_at,
  };
}

function toContractFile(r: any): ContractFile {
  return {
    id: r.id, transactionId: r.transaction_id, clientId: r.client_id,
    sourceDocumentId: r.source_document_id || undefined,
    originalName: r.original_name, mimeType: r.mime_type || '',
    base64Data: r.base64_data || '', uploadedAt: r.uploaded_at,
    extractionStatus: r.extraction_status || 'pending',
    extractedCovenants: r.extracted_covenants,
  };
}

function toCovenant(r: any): Covenant_DB {
  return {
    id: r.id, clientId: r.client_id, transactionId: r.transaction_id,
    name: r.name, type: r.formula_by_period?.[EXTERNAL_COVENANT_KEY] ? 'externo' : r.type, formula: r.formula || '', threshold: normalizeFinancialNumberString(r.threshold),
    operator: r.operator || 'none', description: r.description || '',
    complianceStatus: r.compliance_status || 'pendiente',
    formulaByPeriod: r.formula_by_period || {},
    isCustom: r.is_custom ?? true, extractedFrom: r.extracted_from, createdAt: r.created_at,
  };
}

function toAnnotation(r: any): CovenantAnnotation {
  return {
    id: r.id, covenantId: r.covenant_id, userId: r.user_id || '',
    userName: r.user_name, text: r.text, createdAt: r.created_at,
  };
}

function toCrmContact(r: any): CrmContact {
  return {
    id: r.id,
    clientId: r.client_id,
    name: r.name,
    title: r.title || '',
    department: r.department || '',
    email: r.email || '',
    phone: r.phone || '',
    influence: r.influence || 'medium',
    relationship: r.relationship || 'neutral',
    isPrimary: Boolean(r.is_primary),
    notes: r.notes || '',
    createdBy: r.created_by || '',
    createdAt: r.created_at,
    updatedAt: r.updated_at || r.created_at,
  };
}

function fromCrmContact(contact: Omit<CrmContact, 'id' | 'createdAt' | 'updatedAt'> | Partial<CrmContact>): any {
  const row: any = {};
  if (contact.clientId !== undefined) row.client_id = contact.clientId;
  if (contact.name !== undefined) row.name = contact.name;
  if (contact.title !== undefined) row.title = contact.title;
  if (contact.department !== undefined) row.department = contact.department;
  if (contact.email !== undefined) row.email = contact.email;
  if (contact.phone !== undefined) row.phone = contact.phone;
  if (contact.influence !== undefined) row.influence = contact.influence;
  if (contact.relationship !== undefined) row.relationship = contact.relationship;
  if (contact.isPrimary !== undefined) row.is_primary = contact.isPrimary;
  if (contact.notes !== undefined) row.notes = contact.notes;
  if (contact.createdBy !== undefined) row.created_by = contact.createdBy || null;
  row.updated_at = new Date().toISOString();
  return row;
}

function toCrmActivity(r: any): CrmActivity {
  return {
    id: r.id,
    clientId: r.client_id,
    contactId: r.contact_id || undefined,
    type: r.type || 'task',
    phase: r.phase || '',
    recordType: r.record_type || '',
    nextStage: r.next_stage || '',
    contactName: r.contact_name || '',
    analystName: r.analyst_name || '',
    subject: r.subject,
    quickNote: r.quick_note || '',
    nextStep: r.next_step || '',
    detail: r.detail || '',
    status: r.status || 'planned',
    priority: r.priority || 'normal',
    dueAt: r.due_at || undefined,
    completedAt: r.completed_at || undefined,
    ownerId: r.owner_id || undefined,
    createdBy: r.created_by || '',
    createdAt: r.created_at,
    updatedAt: r.updated_at || r.created_at,
  };
}

function fromCrmActivity(activity: Omit<CrmActivity, 'id' | 'createdAt' | 'updatedAt'> | Partial<CrmActivity>): any {
  const row: any = {};
  if (activity.clientId !== undefined) row.client_id = activity.clientId;
  if (activity.contactId !== undefined) row.contact_id = activity.contactId || null;
  if (activity.type !== undefined) row.type = activity.type;
  if (activity.phase !== undefined) row.phase = activity.phase;
  if (activity.recordType !== undefined) row.record_type = activity.recordType;
  if (activity.nextStage !== undefined) row.next_stage = activity.nextStage;
  if (activity.contactName !== undefined) row.contact_name = activity.contactName;
  if (activity.analystName !== undefined) row.analyst_name = activity.analystName;
  if (activity.subject !== undefined) row.subject = activity.subject;
  if (activity.quickNote !== undefined) row.quick_note = activity.quickNote;
  if (activity.nextStep !== undefined) row.next_step = activity.nextStep;
  if (activity.detail !== undefined) row.detail = activity.detail;
  if (activity.status !== undefined) row.status = activity.status;
  if (activity.priority !== undefined) row.priority = activity.priority;
  if (activity.dueAt !== undefined) row.due_at = activity.dueAt || null;
  if (activity.completedAt !== undefined) row.completed_at = activity.completedAt || null;
  if (activity.ownerId !== undefined) row.owner_id = activity.ownerId || null;
  if (activity.createdBy !== undefined) row.created_by = activity.createdBy || null;
  row.updated_at = new Date().toISOString();
  return row;
}

function jsonArray(value: any) {
  if (Array.isArray(value)) return value;
  if (typeof value === 'string') {
    try {
      const parsed = JSON.parse(value);
      return Array.isArray(parsed) ? parsed : [];
    } catch {
      return [];
    }
  }
  return [];
}

function jsonObject(value: any) {
  if (value && typeof value === 'object' && !Array.isArray(value)) return value;
  if (typeof value === 'string') {
    try {
      const parsed = JSON.parse(value);
      return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
    } catch {
      return {};
    }
  }
  return {};
}

function toStatement(r: any): FinancialStatement_DB {
  return {
    id: r.id, clientId: r.client_id, sourceDocumentId: r.source_document_id || undefined,
    sourceCompanyName: r.source_company_name,
    documentType: r.document_type, period: r.period, periodDate: r.period_date,
    uploadDate: r.upload_date, fileName: r.file_name || '',
    rawLineItems: withHierarchySections(jsonArray(r.raw_line_items)), mappedData: jsonObject(r.mapped_data) as FinancialStatement_DB['mappedData'],
    extraAccounts: jsonArray(r.extra_accounts),
  };
}

function joinStatementValues(values: Array<string | null | undefined>) {
  return Array.from(new Set(values.flatMap(value => String(value || '').split(',')).map(value => value.trim()).filter(Boolean))).join(', ');
}

function normalizedStatementAccountName(value: unknown) {
  return String(value || '')
    .trim()
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]/g, '');
}

const mergeStatementRows = consolidateStatementVersions;

// Regla de negocio (2026-12-07): créditos en USD dentro de una cartera en pesos se guardan en MXN con el FIX de Banxico
// del corte (último dato publicado en o antes de la fecha). Si Banxico no responde se guarda como venía, con el aviso
// del importador ("están en dólares"), y el analista puede reintentar.
async function withUsdConverted(extractedData: any): Promise<any> {
  // Import dinámico: loanTapeAnalytics importa este módulo y un import estático cerraría el ciclo.
  const { needsUsdConversion, applyUsdConversion } = await import('../lib/loanTapeImport');
  const cutoff = needsUsdConversion(extractedData);
  if (!cutoff) return extractedData;
  try {
    const { data: { session } } = await supabase.auth.getSession();
    if (!session?.access_token) return extractedData;
    const from = new Date(Date.parse(`${cutoff}T00:00:00Z`) - 10 * 86400000).toISOString().slice(0, 10);
    const r = await fetch('/api/banxico', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${session.access_token}` },
      body: JSON.stringify({ series: 'usd_fix', from, to: cutoff }),
    });
    if (!r.ok) return extractedData;
    const json = await r.json();
    const last = (json.points || []).at(-1);
    if (!last?.endOfMonth || !(last.endOfMonth > 0)) return extractedData;
    return applyUsdConversion(extractedData, last.endOfMonth, last.lastDate || cutoff);
  } catch {
    return extractedData;
  }
}

// Tapes enormes (Factor Cargo: 40k+ facturas) guardan sus filas en Storage: meter decenas de MB en la fila de Postgres
// rebasa el statement timeout y tumba la API. extracted_data conserva los metadatos (_import, _cutoff, totales) y
// _externalized/_dataStorageBucket/_dataStoragePath dicen dónde están _standardized, _mappingReport y _source.
const EXTERNALIZED_TAPE_KEYS = ['_standardized', '_mappingReport', '_source', '_import'];

async function hydrateExternalizedTape(tape: LoanTape_DB, signal?: AbortSignal): Promise<LoanTape_DB> {
  const meta: any = tape.extractedData;
  if (!meta?._externalized || !meta._dataStoragePath) return tape;
  signal?.throwIfAborted();
  const { data, error } = await supabase.storage.from(meta._dataStorageBucket || FINANCIAL_DOCUMENT_BUCKET).download(meta._dataStoragePath);
  if (error || !data) throw new Error(`No se pudieron leer las filas del archivo «${tape.fileName || tape.name}»: ${error?.message || 'sin datos'}.`);
  const body = JSON.parse(meta._dataCompression === 'gzip' ? await gunzipText(data) : await data.text());
  // Las filas vienen de Storage; los metadatos de la fila (más recientes si el analista los editó) mandan.
  const { _standardizedPreview, ...rest } = meta;
  return { ...tape, extractedData: { ...body, ...rest, _standardized: body._standardized, _mappingReport: body._mappingReport ?? rest._mappingReport } };
}

// Al editar un tape externalizado, las filas se reescriben en Storage y la fila de Postgres solo lleva metadatos.
// El bucket solo admite text/plain (no application/json) y 50 MB por archivo.
async function externalizeLoanTapeUpdate(extractedData: any): Promise<any> {
  if (!extractedData?._externalized || !extractedData._dataStoragePath || !Array.isArray(extractedData._standardized)) return extractedData;
  const heavy: any = {}; const inline: any = {};
  for (const [k, v] of Object.entries(extractedData)) (EXTERNALIZED_TAPE_KEYS.includes(k) ? heavy : inline)[k] = v;
  const stored = await tapeRowsBody(heavy, extractedData._dataCompression === 'gzip');
  const { error } = await supabase.storage.from(extractedData._dataStorageBucket || FINANCIAL_DOCUMENT_BUCKET)
    .upload(extractedData._dataStoragePath, stored.blob, { upsert: true, contentType: 'text/plain' });
  if (error) throw new Error(`No se pudieron guardar las filas del tape en Storage: ${error.message}`);
  return { ...inline, _import: extractedData._import, _rowCount: extractedData._standardized.length, _dataCompression: stored.compression || undefined };
}

// ── Tapes muy grandes (VEXI dic-25: 295k créditos, ~140 MB de JSON) ─────────────────────────────────────────────────
// El bucket acepta 50 MB por archivo y solo text/plain: arriba de ~40 MB las filas se guardan comprimidas (gzip; el
// JSON de un tape comprime ~10:1) y `_dataCompression` lo dice. Un tape nuevo de más de ~8 MB ya no va inline en
// Postgres (rebasa el statement timeout): nace externalizado.
const TAPE_GZIP_BYTES = 40 * 1024 * 1024;
const STORAGE_FILE_LIMIT_BYTES = 49 * 1024 * 1024;
const TAPE_INLINE_MAX_CHARS = 8 * 1024 * 1024;

async function tapeRowsBody(heavy: any, forceGzip = false): Promise<{ blob: Blob; compression: 'gzip' | null }> {
  const text = JSON.stringify(heavy);
  if (!forceGzip && text.length < TAPE_GZIP_BYTES) return { blob: new Blob([text], { type: 'text/plain' }), compression: null };
  return { blob: await gzipText(text), compression: 'gzip' };
}

// Tape nuevo demasiado grande para la fila de Postgres: filas a Storage, metadatos inline (mismo formato que los
// externalizados por ops: _cutoff, _rowCount, _totalBalance para listar y graficar sin bajar las filas).
async function externalizeNewLoanTape(clientId: string, fileName: string, extractedData: any): Promise<any> {
  if (!extractedData || typeof extractedData !== 'object' || !Array.isArray(extractedData._standardized)) return extractedData;
  const heavy: any = {}; const inline: any = {};
  for (const [k, v] of Object.entries(extractedData)) (EXTERNALIZED_TAPE_KEYS.includes(k) ? heavy : inline)[k] = v;
  const approx = JSON.stringify(heavy._standardized).length;
  if (approx < TAPE_INLINE_MAX_CHARS) return extractedData;
  const authUser = await currentAuthUser();
  const orgId = authUser?.id ? await resolveOrgId(authUser.id) : null;
  if (!orgId) throw new Error('No se pudo resolver la organización para guardar las filas del tape.');
  const path = `${orgId}/${clientId}/loan_tape_data/${crypto.randomUUID()}/${safeFileName(fileName)}.json`;
  let stored = await tapeRowsBody(heavy);
  const messages: string[] = [];
  if (stored.blob.size > STORAGE_FILE_LIMIT_BYTES && heavy._source) {
    // La copia de columnas originales es lo prescindible: el archivo original queda en documentos.
    delete heavy._source;
    stored = await tapeRowsBody(heavy, true);
    messages.push('Archivo muy grande: no se guardó la copia de columnas originales dentro del tape (el original sigue en documentos).');
  }
  if (stored.blob.size > STORAGE_FILE_LIMIT_BYTES) throw new Error(`El tape es demasiado grande para guardarse (${(stored.blob.size / 1048576).toFixed(2)} MB comprimido; máximo 49 MB). Divídelo por producto o por fecha.`);
  const { error } = await supabase.storage.from(FINANCIAL_DOCUMENT_BUCKET).upload(path, stored.blob, { upsert: true, contentType: 'text/plain' });
  if (error) throw new Error(`No se pudieron guardar las filas del tape en Storage: ${error.message}`);
  const rows: any[] = extractedData._standardized;
  const cutoff = [...new Set(rows.map(r => r?.file_date).filter(Boolean) as string[])].sort().at(-1) || inline._cutoff || null;
  const imp = extractedData._import ? { ...extractedData._import, messages: [...(extractedData._import.messages || []), ...messages] } : extractedData._import;
  return {
    ...inline, _import: imp, _mappingReport: extractedData._mappingReport,
    _cutoff: cutoff, _rowCount: rows.length, _totalBalance: rows.reduce((a, r) => a + (Number(r?.outstanding_balance) || 0), 0),
    _externalized: true, _dataStorageBucket: FINANCIAL_DOCUMENT_BUCKET, _dataStoragePath: path,
    ...(stored.compression ? { _dataCompression: stored.compression } : {}),
  };
}

function toLoanTape(r: any): LoanTape_DB {
  return {
    id: r.id, clientId: r.client_id, sourceDocumentId: r.source_document_id || undefined,
    name: r.name,
    uploadDate: r.upload_date, editedAt: r.edited_at || r.extracted_data?._editedAt || undefined, fileName: r.file_name || '',
    tapeType: r.tape_type || 'credito', extractedData: r.extracted_data,
    analystState: r.analyst_state || undefined,
  };
}

function toInstitutionalLiability(r: any): InstitutionalLiability_DB {
  return {
    id: r.id, clientId: r.client_id, sourceDocumentId: r.source_document_id || undefined,
    lenderName: r.lender_name,
    liabilityType: r.liability_type || 'linea_credito',
    originalAmount: r.original_amount === null || r.original_amount === undefined ? null : Number(r.original_amount),
    currentBalance: r.current_balance === null || r.current_balance === undefined ? null : Number(r.current_balance),
    currency: r.currency || 'MXN',
    interestRate: r.interest_rate === null || r.interest_rate === undefined ? null : Number(r.interest_rate),
    rateDescription: r.rate_description || undefined,
    originationDate: r.origination_date || undefined,
    maturityDate: r.maturity_date || undefined,
    amortization: r.amortization || undefined,
    guarantee: r.guarantee || undefined,
    notes: r.notes || undefined,
    createdAt: r.created_at,
    updatedAt: r.updated_at,
  };
}

function toCompanyDefaultAssessment(r: any): CompanyDefaultAssessment_DB {
  return {
    id: r.id,
    clientId: r.client_id,
    zScore: r.z_score === null || r.z_score === undefined ? null : Number(r.z_score),
    classification: r.classification || undefined,
    isDefault: Boolean(r.is_default),
    defaultDate: r.default_date || undefined,
    notes: r.notes || undefined,
    createdAt: r.created_at,
    updatedAt: r.updated_at,
  };
}

function toSourceDocument(r: any): SourceDocument {
  return {
    id: r.id,
    orgId: r.org_id,
    clientId: r.client_id || undefined,
    sourceKind: r.source_kind || 'external',
    fileName: r.file_name,
    mimeType: r.mime_type || '',
    sizeBytes: Number(r.size_bytes || 0),
    documentType: r.document_type || 'unknown',
    storageBucket: r.storage_bucket || undefined,
    storagePath: r.storage_path || undefined,
    extractionStatus: r.extraction_status || 'pending',
    uploadedBy: r.uploaded_by || undefined,
    createdAt: r.created_at,
  };
}

// Lectura cancelada a propósito (el usuario salió de la pantalla antes de que terminara): no es una falla y no se registra.
export const isAbortError = (e: any) => e?.name === 'AbortError' || /AbortError|signal is aborted/i.test(String(e?.message || e || ''));

function err(label: string, e: any): never {
  if (isAbortError(e)) throw Object.assign(new Error(`${label}: lectura cancelada`), { name: 'AbortError' });
  try { logDiag('query', `${label}: ${e?.message || e}`, e?.details || e?.hint || undefined, label); } catch { /* noop */ }
  throw new Error(`${label}: ${e?.message || e}`);
}

function isMissingSchemaError(error: any, name?: string) {
  const message = String(error?.message || error || '');
  return /schema cache|could not find|does not exist|column .* does not exist/i.test(message)
    && (!name || message.includes(name));
}

// Columns added by later migrations. A deployment that has not applied a migration yet must still be able to create/read
// clients, so a missing optional column is dropped from the write instead of failing the whole operation.
const OPTIONAL_CLIENT_COLUMNS = ['status', 'eligibility_criteria', 'fiscal_buro_status', 'operations_notes'] as const;
const REPORT_REVAMP_COLUMNS = ['eligibility_criteria', 'fiscal_buro_status', 'operations_notes'] as const;
export function dropMissingClientColumns(payload: Record<string, any>, error: any): string[] {
  const message = String(error?.message || error || '');
  if (!isMissingSchemaError(error)) return [];
  // exact column name: 'status' must not match inside 'fiscal_buro_status'
  const dropped = OPTIONAL_CLIENT_COLUMNS.filter(col => new RegExp(`(^|[^a-z0-9_])${col}([^a-z0-9_]|$)`, 'i').test(message) && col in payload);
  dropped.forEach(col => delete payload[col]);
  return dropped;
}
export const REPORT_REVAMP_MIGRATION = '20261001_report_revamp_fields.sql';

function uniqueMigrationStatuses(items: RolloutMigrationStatus[]) {
  const seen = new Set<string>();
  return items.filter(item => {
    if (seen.has(item.file)) return false;
    seen.add(item.file);
    return true;
  });
}

const ROLLOUT_MIGRATIONS = {
  crmRelationship: {
    version: '20260706',
    file: 'database/20260706_crm_relationship_layer.sql',
    reason: 'Crea crm_contacts, crm_activities y sus políticas RLS.',
  },
  crmSheetFields: {
    version: '20260706',
    file: 'database/20260706_crm_sheet_fields.sql',
    reason: 'Agrega phase, record_type, next_stage, contact_name, analyst_name, quick_note y next_step a crm_activities.',
  },
  facilityAforoHistory: {
    version: '20260701',
    file: 'database/20260701_facility_specific_aforo_history.sql',
    reason: 'Etiqueta el aforo histórico legacy con transactionId cuando el cliente tiene una sola facility.',
  },
} as const;

async function readAppliedMigrationVersions(): Promise<Set<string> | null> {
  try {
    const client = (supabase as any).schema?.('supabase_migrations') || supabase;
    const { data, error } = await client
      .from('schema_migrations')
      .select('version')
      .in('version', [ROLLOUT_MIGRATIONS.facilityAforoHistory.version]);
    if (error) return null;
    return new Set((data || []).map((row: any) => String(row.version || '')));
  } catch {
    return null;
  }
}

async function probeSelect(table: string, columns: string) {
  return supabase.from(table).select(columns).limit(1);
}

async function findMissingLifecycleDataMigration(): Promise<RolloutMigrationStatus[]> {
  const [clients, transactions] = await Promise.all([
    supabase.from('clients').select('id,aforo_history'),
    supabase.from('transactions').select('id,client_id'),
  ]);
  if (clients.error || transactions.error) return [];

  const transactionCountByClient = new Map<string, number>();
  for (const transaction of transactions.data || []) {
    const clientId = String((transaction as any).client_id || '');
    if (!clientId) continue;
    transactionCountByClient.set(clientId, (transactionCountByClient.get(clientId) || 0) + 1);
  }

  const hasUntaggedSingleFacilityAforo = (clients.data || []).some((client: any) => {
    if ((transactionCountByClient.get(client.id) || 0) !== 1) return false;
    const history = Array.isArray(client.aforo_history) ? client.aforo_history : [];
    return history.some((item: any) => item && typeof item === 'object' && !item.transactionId && !item.transaction_id);
  });

  return hasUntaggedSingleFacilityAforo ? [ROLLOUT_MIGRATIONS.facilityAforoHistory] : [];
}

async function findMissingRolloutSchema(feature: RolloutGuardFeature): Promise<RolloutMigrationStatus[]> {
  const missing: RolloutMigrationStatus[] = [];

  if (feature === 'crm') {
    const [contacts, activities] = await Promise.all([
      probeSelect('crm_contacts', 'id'),
      probeSelect('crm_activities', 'id,client_id,subject,status,due_at,created_at'),
    ]);
    if (contacts.error && isMissingSchemaError(contacts.error, 'crm_contacts')) {
      missing.push(ROLLOUT_MIGRATIONS.crmRelationship);
    }
    if (activities.error && isMissingSchemaError(activities.error, 'crm_activities')) {
      missing.push(ROLLOUT_MIGRATIONS.crmRelationship);
    }
    if (!activities.error) {
      const sheetFields = await probeSelect('crm_activities', 'phase,record_type,next_stage,contact_name,analyst_name,quick_note,next_step');
      if (sheetFields.error && isMissingSchemaError(sheetFields.error)) {
        missing.push(ROLLOUT_MIGRATIONS.crmSheetFields);
      }
    }
  }

  const transactions = await probeSelect('transactions', 'id,client_id,name,signed_at,maturity_at');
  if (transactions.error && isMissingSchemaError(transactions.error)) {
    missing.push({
      file: 'database/schema.sql',
      reason: 'La vista necesita la tabla transactions con signed_at y maturity_at.',
    });
  }

  if (feature === 'lifecycle') {
    missing.push(...await findMissingLifecycleDataMigration());
  }

  return uniqueMigrationStatuses(missing);
}

async function currentAuthUser() {
  const { data } = await supabase.auth.getUser();
  return data.user;
}

async function resolveOrgId(userId?: string): Promise<string | null> {
  if (!userId) return null;
  const authUser = await currentAuthUser();
  if (!authUser || authUser.id !== userId) return null;

  const { data: profile, error: profileError } = await supabase.from('profiles').select('org_id').eq('id', userId).maybeSingle();
  if (profileError && !/column .*org_id|org_id.*column|schema cache/i.test(profileError.message || '')) {
    err('resolveOrgId', profileError);
  }
  if (profile?.org_id) return profile.org_id;

  try {
    const { data: { session } } = await supabase.auth.getSession();
    const response = await fetch('/api/admin/org/ensure', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...(session?.access_token ? { Authorization: `Bearer ${session.access_token}` } : {}),
      },
      body: JSON.stringify({}),
    });
    const json = await response.json().catch(() => ({}));
    if (response.ok && json.orgId) return json.orgId;
  } catch {
    // The server endpoint is authoritative for assigning organizations.
  }
  return null;
}

function legacyLocalValue<T>(key: string, fallback: T): T {
  try {
    const raw = localStorage.getItem(key);
    return raw ? JSON.parse(raw) as T : fallback;
  } catch {
    return fallback;
  }
}

function safeFileName(name: string): string {
  const cleaned = name.normalize('NFKD')
    .replace(/[^\w.\-]+/g, '_')
    .replace(/_+/g, '_')
    .replace(/^_+|_+$/g, '');
  return cleaned || `document_${Date.now()}`;
}

function documentStoragePath(orgId: string, clientId: string, documentType: SourceDocument['documentType'], fileName: string): string {
  const id = crypto.randomUUID();
  return `${orgId}/${clientId}/${documentType}/${id}/${safeFileName(fileName)}`;
}

// ── DB object ────────────────────────────────────────────────────────────────
// PostgREST devuelve máximo 1,000 filas por request: las consultas "de todos los clientes"
// se piden por páginas (orden estable por id como desempate) para no truncar en silencio.
const PAGE_SIZE = 1000;
async function fetchAllRows(build: (from: number, to: number) => PromiseLike<{ data: any[] | null; error: any }>, label: string): Promise<any[]> {
  const rows: any[] = [];
  for (let from = 0; ; from += PAGE_SIZE) {
    const { data, error } = await build(from, from + PAGE_SIZE - 1);
    if (error) err(label, error);
    rows.push(...(data || []));
    if (!data || data.length < PAGE_SIZE) return rows;
  }
}

export const db = {
  async checkRolloutMigrations(feature: RolloutGuardFeature): Promise<RolloutGuardResult> {
    const [appliedVersions, missingSchema] = await Promise.all([
      readAppliedMigrationVersions(),
      findMissingRolloutSchema(feature),
    ]);
    const missing = [...missingSchema];
    const unverified: RolloutMigrationStatus[] = [];

    if (feature === 'lifecycle') {
      const migration = ROLLOUT_MIGRATIONS.facilityAforoHistory;
      if (appliedVersions?.has(migration.version) === false) {
        missing.push(migration);
      } else if (appliedVersions === null) {
        unverified.push(migration);
      }
    }

    return {
      missing: uniqueMigrationStatuses(missing),
      unverified: uniqueMigrationStatuses(unverified),
    };
  },

  // ── Users ──────────────────────────────────────────────────────────────────
  async getUsers(): Promise<User[]> {
    const { data, error } = await supabase.from('profiles').select('*').order('created_at');
    if (error) err('getUsers', error);
    return (data || []).map(r => ({ id: r.id, name: r.name, email: r.email || '', role: r.role, createdAt: r.created_at }));
  },

  async getUserByEmail(email: string): Promise<User | undefined> {
    const { data, error } = await supabase.from('profiles').select('*').eq('email', email.toLowerCase()).maybeSingle();
    if (error) err('getUserByEmail', error);
    if (!data) return undefined;
    return { id: data.id, name: data.name, email: data.email || '', role: data.role, createdAt: data.created_at };
  },

  async createUser(data: { name: string; email: string; password: string; role: ActiveRole }): Promise<User> {
    const { data: authData } = await supabase.auth.getSession();
    const res = await fetch('/api/admin/users/create', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...(authData.session?.access_token ? { Authorization: `Bearer ${authData.session.access_token}` } : {}),
      },
      body: JSON.stringify(data),
    });
    const json = await res.json();
    if (!res.ok) throw new Error(json.error || 'Error al crear usuario');
    return json;
  },

  async updateUser(id: string, updates: Partial<User>): Promise<void> {
    const row: any = {};
    if (updates.name) row.name = updates.name;
    if (updates.role) row.role = updates.role;
    if (updates.email) row.email = updates.email;
    const { error } = await supabase.from('profiles').update(row).eq('id', id);
    if (error) err('updateUser', error);
  },

  async deleteUser(id: string): Promise<void> {
    const { data: authData } = await supabase.auth.getSession();
    const res = await fetch('/api/admin/users/delete', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...(authData.session?.access_token ? { Authorization: `Bearer ${authData.session.access_token}` } : {}),
      },
      body: JSON.stringify({ userId: id }),
    });
    if (!res.ok) { const j = await res.json(); throw new Error(j.error || 'Error al eliminar usuario'); }
  },

  // ── Clients ────────────────────────────────────────────────────────────────
  async createClient(data: Omit<Client, 'id' | 'createdAt'>): Promise<Client> {
    const payload = fromClient(data);
    const authUser = await currentAuthUser();
    if (!authUser?.id) throw new Error('No se pudo identificar al usuario autenticado.');
    payload.created_by = authUser.id;
    const orgId = await resolveOrgId(authUser.id);
    if (!orgId) throw new Error('No se pudo preparar la organización del usuario. Intenta cerrar sesión e iniciar con Google nuevamente.');
    payload.org_id = orgId;
    let { data: row, error } = await supabase.from('clients').insert(payload).select().single();
    if (error && /org_id|organización|organization/i.test(error.message || '')) {
      const ensuredOrgId = await resolveOrgId(authUser.id);
      if (ensuredOrgId) {
        const retry = await supabase.from('clients').insert({ ...payload, org_id: ensuredOrgId }).select().single();
        row = retry.data;
        error = retry.error;
      }
    }
    for (let attempt = 0; error && attempt < OPTIONAL_CLIENT_COLUMNS.length; attempt++) {
      const dropped = dropMissingClientColumns(payload, error);
      if (!dropped.length) break;
      console.warn(`createClient: la base no tiene ${dropped.join(', ')}; se omite (aplica la migración pendiente).`);
      const retry = await supabase.from('clients').insert(payload).select().single();
      row = retry.data;
      error = retry.error;
    }
    if (error) err('createClient', error);
    return toClient(row);
  },

  async getClients(): Promise<Client[]> {
    const { data, error } = await supabase.from('clients').select('*').order('created_at', { ascending: false });
    if (error) err('getClients', error);
    return (data || []).map(toClient);
  },

  // Light list read for grids/dashboard: omits the heavy JSON blobs (payment_history,
  // aforo_history, opinion, logos) that list views never render. Keeps `documentation`
  // (dashboard "docs pendientes" needs it). ClientDetail still loads the full client.
  async getClientsLight(): Promise<Client[]> {
    const cols = 'id,org_id,status,name,tax_id,industry,score,currency,total_credit_value,credit_type,contract_name,analyst_name,created_by,created_at,current_due,max_default_days,max_default_amount,default_frequency_12m,report_date,frequency,last_period,documentation';
    const run = (sel: string) => supabase.from('clients').select(sel).order('created_at', { ascending: false });
    let res: any = await run(cols);
    if (res.error && isMissingSchemaError(res.error, 'status')) res = await run(cols.replace('status,', ''));
    if (res.error) err('getClientsLight', res.error);
    return (res.data || []).map(toClient);
  },

  async getClientById(id: string): Promise<Client | undefined> {
    const { data, error } = await supabase.from('clients').select('*').eq('id', id).maybeSingle();
    if (error) err('getClientById', error);
    return data ? toClient(data) : undefined;
  },

  async updateClient(id: string, updates: Partial<Client>): Promise<void> {
    const row: any = {};
    if (updates.name !== undefined) row.name = updates.name;
    if (updates.taxId !== undefined) row.tax_id = updates.taxId;
    if (updates.industry !== undefined) row.industry = updates.industry;
    if (updates.score !== undefined) row.score = updates.score;
    if (updates.currency !== undefined) row.currency = updates.currency;
    if (updates.totalCreditValue !== undefined) row.total_credit_value = normalizeFinancialWriteValue(updates.totalCreditValue);
    if (updates.creditType !== undefined) row.credit_type = updates.creditType;
    if (updates.contractName !== undefined) row.contract_name = updates.contractName;
    if (updates.analystName !== undefined) row.analyst_name = updates.analystName;
    if (updates.paymentHistory !== undefined) row.payment_history = updates.paymentHistory;
    if (updates.currentDue !== undefined) row.current_due = normalizeFinancialWriteValue(updates.currentDue);
    if (updates.maxDefaultDays !== undefined) row.max_default_days = normalizeFinancialWriteValue(updates.maxDefaultDays);
    if (updates.maxDefaultAmount !== undefined) row.max_default_amount = normalizeFinancialWriteValue(updates.maxDefaultAmount);
    if (updates.defaultFrequency12m !== undefined) row.default_frequency_12m = updates.defaultFrequency12m;
    if (updates.opinion !== undefined) row.opinion = updates.opinion;
    if (updates.aforoRequerido !== undefined) row.aforo_requerido = updates.aforoRequerido;
    if (updates.aforoHistory !== undefined) row.aforo_history = updates.aforoHistory;
    if (updates.documentation !== undefined) row.documentation = updates.documentation;
    if (updates.reportDate !== undefined) row.report_date = updates.reportDate;
    if (updates.frequency !== undefined) row.frequency = updates.frequency;
    if (updates.lastPeriod !== undefined) row.last_period = updates.lastPeriod;
    if (updates.logoLeft !== undefined) row.logo_left = updates.logoLeft;
    if (updates.logoRight !== undefined) row.logo_right = updates.logoRight;
    if (updates.status !== undefined) row.status = updates.status;
    if (updates.eligibilityCriteria !== undefined) row.eligibility_criteria = updates.eligibilityCriteria;
    if (updates.fiscalBuroStatus !== undefined) row.fiscal_buro_status = updates.fiscalBuroStatus;
    if (updates.operationsNotes !== undefined) row.operations_notes = updates.operationsNotes;
    let { error } = await supabase.from('clients').update(row).eq('id', id);
    for (let attempt = 0; error && attempt < OPTIONAL_CLIENT_COLUMNS.length; attempt++) {
      const dropped = dropMissingClientColumns(row, error);
      if (!dropped.length) break;
      // Dropping 'status' is harmless; dropping report data would silently lose what the analyst typed, so say it out loud.
      const lost = dropped.filter(col => (REPORT_REVAMP_COLUMNS as readonly string[]).includes(col));
      if (lost.length) throw new Error(`No se pudo guardar (${lost.join(', ')}): falta aplicar la migración ${REPORT_REVAMP_MIGRATION} en Supabase.`);
      if (Object.keys(row).length === 0) return;
      const retry = await supabase.from('clients').update(row).eq('id', id);
      error = retry.error;
    }
    if (error) err('updateClient', error);
  },

  async deleteClient(id: string): Promise<void> {
    const { error } = await supabase.from('clients').delete().eq('id', id);
    if (error) err('deleteClient', error);
  },

  // Business rule (2026-10-20): a client setting belongs to ONE client. The browser cache used to be keyed only by `key`, and a
  // client without a row inherited (and SAVED) the last client's value: Altea got Red Girasol's liability history. The cache is
  // now per client and is never used to create a row for another client.
  async getClientSetting<T>(clientId: string, key: string, fallback: T, options: { strict?: boolean } = {}): Promise<T> {
    const cacheKey = `${key}::${clientId}`;
    const { data, error } = await supabase
      .from('client_settings')
      .select('value')
      .eq('client_id', clientId)
      .eq('key', key)
      .maybeSingle();
    if (error || data?.value === undefined || data?.value === null) {
      const legacy = await supabase
        .from('custom_fields')
        .select('value')
        .eq('client_id', clientId)
        .eq('label', `__setting:${key}`)
        .maybeSingle();
      if (!legacy.error && legacy.data?.value) {
        try {
          const value = JSON.parse(legacy.data.value) as T;
          try { localStorage.setItem(cacheKey, JSON.stringify(value)); } catch {}
          return value;
        } catch { if (options.strict) throw new Error('El dato guardado no tiene un formato válido.'); }
      }
      // En conciliaciones, una falla de lectura no demuestra que la fuente esté vacía.
      if (options.strict && (error || legacy.error)) err('getClientSetting', error || legacy.error);
      if (error || legacy.error) {
        try { const cached = localStorage.getItem(cacheKey); if (cached !== null) return JSON.parse(cached) as T; } catch {}
      }
      try { localStorage.setItem(cacheKey, JSON.stringify(fallback)); } catch {}
      return fallback;
    }
    try { localStorage.setItem(cacheKey, JSON.stringify(data.value)); } catch {}
    return data.value as T;
  },

  // Un ajuste cuya clave incluye el id del cliente (p. ej. finmonitor_account_feedback_<id>) para muchos clientes a la vez.
  async getPerClientSettings<T>(clientIds: string[], keyFor: (clientId: string) => string): Promise<Record<string, T>> {
    if (!clientIds.length) return {};
    const byKey = new Map(clientIds.map(id => [keyFor(id), id]));
    const rows = await fetchAllRows((from, to) => supabase.from('client_settings').select('client_id,key,value')
      .in('client_id', clientIds).in('key', [...byKey.keys()]).order('client_id').range(from, to), 'getPerClientSettings');
    return rows.reduce((acc, row) => {
      if (byKey.get(row.key) === row.client_id) acc[row.client_id] = row.value as T;
      return acc;
    }, {} as Record<string, T>);
  },

  async getClientSettingsForClients<T>(clientIds: string[], key: string): Promise<Record<string, T>> {
    if (!clientIds.length) return {};
    const { data, error } = await supabase
      .from('client_settings')
      .select('client_id,value')
      .eq('key', key)
      .in('client_id', clientIds);
    if (error) { console.warn('getClientSettingsForClients', error.message); return {}; }
    return (data || []).reduce((acc, row) => {
      acc[row.client_id] = row.value as T;
      return acc;
    }, {} as Record<string, T>);
  },

  async getCrmPipelinesForClients(clientIds: string[], transactionsByClient?: Record<string, Transaction[]>): Promise<Record<string, MasterOrgPipelineMeta>> {
    if (!clientIds.length) return {};
    if (clientIds.length > 25) {
      const batches = Array.from({ length: Math.ceil(clientIds.length / 25) }, (_, i) => clientIds.slice(i * 25, (i + 1) * 25));
      const results = await concurrentReads(batches, ids => this.getCrmPipelinesForClients(ids, transactionsByClient), 3);
      return Object.assign({}, ...results);
    }
    const keys = ['master_org_pipeline', ...clientIds.flatMap(id => [transactionPipelineKey(id), transactionDispositionsKey(id)])];
    const [transactions, rows] = await Promise.all([
      transactionsByClient || this.getTransactionsForClients(clientIds),
      fetchAllRows((from, to) => supabase.from('client_settings').select('client_id,key,value')
        .in('client_id', clientIds).in('key', keys).order('client_id').order('key').range(from, to), 'getCrmPipelinesForClients'),
    ]);
    const settings = new Map(rows.map(row => [`${row.client_id}::${row.key}`, row.value]));
    const read = <T>(id: string, key: string, fallback: T): T => settings.has(`${id}::${key}`)
      ? (settings.get(`${id}::${key}`) ?? fallback) as T : fallback;
    return Object.fromEntries(clientIds.map(id => [id, connectCrmTransactions(id,
      read<MasterOrgPipelineMeta>(id, 'master_org_pipeline', { underwriting: null, monitoring: [], historial: [] }),
      transactions[id] || [],
      read<Record<string, CrmTransactionMeta>>(id, transactionPipelineKey(id), {}),
      read<Record<string, FacilityDisposition[]>>(id, transactionDispositionsKey(id), {}),
    )]));
  },

  // Regla (2026-12-01): un guardado que falla en client_settings (p. ej. tiempo agotado con un valor de varios MB) no puede
  // dejar el valor viejo ahí: getClientSetting lo lee primero e ignoraba el respaldo en custom_fields, así que el cambio se
  // perdía sin aviso (aforo de Red Girasol). Se reintenta una vez; si sigue fallando, se guarda el respaldo, se borra la fila
  // vieja para que la lectura caiga al respaldo y, si eso tampoco se puede, se avisa y se lanza el error.
  async setClientSetting<T>(clientId: string, key: string, value: T): Promise<void> {
    const upsert = () => supabase
      .from('client_settings')
      .upsert({ client_id: clientId, key, value, updated_at: new Date().toISOString() }, { onConflict: 'client_id,key' });
    let { error } = await upsert();
    if (error) ({ error } = await upsert());
    if (error) {
      console.warn('setClientSetting: client_settings falló, se usa el respaldo', key, error.message);
      // Actualizar el respaldo existente: borrar antes de insertar podía perder el ajuste anterior.
      const existing = await supabase.from('custom_fields').select('id').eq('client_id', clientId).eq('label', `__setting:${key}`).maybeSingle();
      const row = { client_id: clientId, label: `__setting:${key}`, value: JSON.stringify(value), field_type: 'setting' };
      const legacy = existing.error ? existing : existing.data?.id
        ? await supabase.from('custom_fields').update(row).eq('id', existing.data.id).eq('client_id', clientId)
        : await supabase.from('custom_fields').insert(row);
      if (legacy.error) {
        if (typeof window !== 'undefined') window.dispatchEvent(new CustomEvent('finmonitor-setting-save-failed'));
        err('setClientSetting', legacy.error);
      }
      // El respaldo ya quedó guardado; si la fila vieja no se puede borrar (tabla caída), se avisa en pantalla.
      const stale = await supabase.from('client_settings').delete().eq('client_id', clientId).eq('key', key);
      if (stale.error) {
        console.warn('setClientSetting: no se pudo borrar el valor anterior de client_settings', key, stale.error.message);
        if (typeof window !== 'undefined') window.dispatchEvent(new CustomEvent('finmonitor-setting-save-failed'));
      }
    }
    try { localStorage.setItem(`${key}::${clientId}`, JSON.stringify(value)); } catch {}
  },

  async getOrgSetting<T>(userId: string, key: string, fallback: T): Promise<T> {
    const orgId = await resolveOrgId(userId);
    const localFallback = () => legacyLocalValue(key, fallback);
    if (!orgId) return localFallback();
    const { data, error } = await supabase
      .from('org_settings')
      .select('value')
      .eq('org_id', orgId)
      .eq('key', key)
      .maybeSingle();
    if (error) {
      const value = localFallback();
      if (value !== fallback) void this.setOrgSetting(userId, key, value);
      return value;
    }
    if (data?.value === undefined || data?.value === null) {
      const value = localFallback();
      if (value !== fallback) void this.setOrgSetting(userId, key, value);
      return value;
    }
    return data.value as T;
  },

  async setOrgSetting<T>(userId: string, key: string, value: T): Promise<void> {
    const orgId = await resolveOrgId(userId);
    if (!orgId) {
      localStorage.setItem(key, JSON.stringify(value));
      return;
    }
    const { error } = await supabase
      .from('org_settings')
      .upsert({ org_id: orgId, key, value, updated_at: new Date().toISOString() }, { onConflict: 'org_id,key' });
    if (error) {
      console.warn(`setOrgSetting fallback local (${key}):`, error.message);
      localStorage.setItem(key, JSON.stringify(value));
    }
  },

  // ── Custom Fields ──────────────────────────────────────────────────────────
  async setCustomFields(clientId: string, fields: CustomField[]): Promise<void> {
    await supabase.from('custom_fields').delete().eq('client_id', clientId).not('label', 'like', '__setting:%');
    const cleanFields = fields.filter(f => f.label.trim() && !f.label.startsWith('__setting:'));
    if (cleanFields.length > 0) {
      const rows = cleanFields.map(f => ({
        ...(f.id && f.id.length === 36 ? { id: f.id } : {}),
        client_id: clientId,
        label: f.label,
        value: f.value,
        field_type: f.fieldType,
      }));
      const { error } = await supabase.from('custom_fields').insert(rows);
      if (error) err('setCustomFields', error);
    }
  },

  async getCustomFields(clientId: string): Promise<CustomField[]> {
    const { data, error } = await supabase.from('custom_fields').select('*').eq('client_id', clientId);
    if (error) err('getCustomFields', error);
    return (data || [])
      .filter(r => !String(r.label || '').startsWith('__setting:'))
      .map(r => ({ id: r.id, clientId: r.client_id, label: r.label, value: r.value || '', fieldType: r.field_type as any }));
  },

  async getCustomFieldsForClients(clientIds: string[]): Promise<Record<string, CustomField[]>> {
    if (!clientIds.length) return {};
    const data = await fetchAllRows((from, to) => supabase.from('custom_fields').select('*').in('client_id', clientIds).order('id').range(from, to), 'getCustomFieldsForClients');
    return data
      .filter(r => !String(r.label || '').startsWith('__setting:'))
      .reduce((acc, r) => {
        const clientId = r.client_id;
        (acc[clientId] ||= []).push({ id: r.id, clientId, label: r.label, value: r.value || '', fieldType: r.field_type as any });
        return acc;
      }, {} as Record<string, CustomField[]>);
  },

  // ── CRM ────────────────────────────────────────────────────────────────────
  async createCrmContact(data: Omit<CrmContact, 'id' | 'createdAt' | 'updatedAt'>): Promise<CrmContact> {
    const { data: row, error } = await supabase.from('crm_contacts').insert(fromCrmContact(data)).select().single();
    if (error && isMissingSchemaError(error, 'crm_contacts')) {
      throw new Error('Falta aplicar la migración CRM en Supabase: database/20260706_crm_relationship_layer.sql');
    }
    if (error) err('createCrmContact', error);
    return toCrmContact(row);
  },

  async getCrmContacts(clientId: string): Promise<CrmContact[]> {
    const { data, error } = await supabase
      .from('crm_contacts')
      .select('*')
      .eq('client_id', clientId)
      .order('is_primary', { ascending: false })
      .order('created_at', { ascending: false });
    if (error && isMissingSchemaError(error, 'crm_contacts')) return [];
    if (error) err('getCrmContacts', error);
    return (data || []).map(toCrmContact);
  },

  async updateCrmContact(id: string, updates: Partial<CrmContact>): Promise<void> {
    const { error } = await supabase.from('crm_contacts').update(fromCrmContact(updates)).eq('id', id);
    if (error && isMissingSchemaError(error, 'crm_contacts')) {
      throw new Error('Falta aplicar la migración CRM en Supabase: database/20260706_crm_relationship_layer.sql');
    }
    if (error) err('updateCrmContact', error);
  },

  async deleteCrmContact(id: string): Promise<void> {
    const { error } = await supabase.from('crm_contacts').delete().eq('id', id);
    if (error && isMissingSchemaError(error, 'crm_contacts')) {
      throw new Error('Falta aplicar la migración CRM en Supabase: database/20260706_crm_relationship_layer.sql');
    }
    if (error) err('deleteCrmContact', error);
  },

  async createCrmActivity(data: Omit<CrmActivity, 'id' | 'createdAt' | 'updatedAt'>): Promise<CrmActivity> {
    const { data: row, error } = await supabase.from('crm_activities').insert(fromCrmActivity(data)).select().single();
    if (error && isMissingSchemaError(error, 'crm_activities')) {
      throw new Error('Falta aplicar la migración CRM en Supabase: database/20260706_crm_relationship_layer.sql');
    }
    if (error && isMissingSchemaError(error)) {
      throw new Error('Falta aplicar la migración de campos del tracker: database/20260706_crm_sheet_fields.sql');
    }
    if (error) err('createCrmActivity', error);
    return toCrmActivity(row);
  },

  async getCrmActivities(clientId: string): Promise<CrmActivity[]> {
    const { data, error } = await supabase
      .from('crm_activities')
      .select('*')
      .eq('client_id', clientId)
      .order('due_at', { ascending: true, nullsFirst: false })
      .order('created_at', { ascending: false });
    if (error && isMissingSchemaError(error, 'crm_activities')) return [];
    if (error) err('getCrmActivities', error);
    return (data || []).map(toCrmActivity);
  },

  async getCrmActivitiesForClients(clientIds: string[]): Promise<Record<string, CrmActivity[]>> {
    if (!clientIds.length) return {};
    const { data, error } = await supabase
      .from('crm_activities')
      .select('*')
      .in('client_id', clientIds)
      .order('due_at', { ascending: false, nullsFirst: false })
      .order('created_at', { ascending: false });
    if (error && isMissingSchemaError(error, 'crm_activities')) return {};
    if (error) err('getCrmActivitiesForClients', error);
    return (data || []).map(toCrmActivity).reduce((acc, activity) => {
      (acc[activity.clientId] ||= []).push(activity);
      return acc;
    }, {} as Record<string, CrmActivity[]>);
  },

  async updateCrmActivity(id: string, updates: Partial<CrmActivity>): Promise<void> {
    const { error } = await supabase.from('crm_activities').update(fromCrmActivity(updates)).eq('id', id);
    if (error && isMissingSchemaError(error, 'crm_activities')) {
      throw new Error('Falta aplicar la migración CRM en Supabase: database/20260706_crm_relationship_layer.sql');
    }
    if (error) err('updateCrmActivity', error);
  },

  async deleteCrmActivity(id: string): Promise<void> {
    const { error } = await supabase.from('crm_activities').delete().eq('id', id);
    if (error && isMissingSchemaError(error, 'crm_activities')) {
      throw new Error('Falta aplicar la migración CRM en Supabase: database/20260706_crm_relationship_layer.sql');
    }
    if (error) err('deleteCrmActivity', error);
  },

  async getCrmTimeline(clientId: string): Promise<CrmTimelineItem[]> {
    const [contacts, activities] = await Promise.all([
      this.getCrmContacts(clientId),
      this.getCrmActivities(clientId),
    ]);
    return [
      ...contacts.map(contact => ({
        id: contact.id,
        kind: 'contact' as const,
        title: `Contacto agregado: ${contact.name}`,
        detail: [contact.title, contact.department, contact.email].filter(Boolean).join(' · '),
        at: contact.createdAt,
        status: contact.relationship,
      })),
      ...activities.map(activity => ({
        id: activity.id,
        kind: 'activity' as const,
        title: activity.subject,
        detail: [activity.phase, activity.recordType, activity.quickNote || activity.detail, activity.nextStep].filter(Boolean).join(' · ') || activity.type,
        at: activity.completedAt || activity.dueAt || activity.createdAt,
        status: activity.status,
      })),
    ].sort((a, b) => new Date(b.at).getTime() - new Date(a.at).getTime());
  },

  // ── Transactions ───────────────────────────────────────────────────────────
  async getTransactionMonitoringForClients(clientIds: string[]): Promise<Record<string, TransactionMonitoringMap>> {
    if (!clientIds.length) return {};
    const { data, error } = await supabase.from('client_settings').select('client_id,key,value')
      .in('client_id', clientIds).in('key', clientIds.map(transactionPipelineKey));
    const result: Record<string, TransactionMonitoringMap> = {};
    for (const row of data || []) {
      if (row.key === transactionPipelineKey(row.client_id)) result[row.client_id] = row.value || {};
    }
    // Compatibilidad con los estados guardados antes en ajustes locales o custom_fields.
    await Promise.all(clientIds.filter(id => error || !result[id]).map(async id => {
      result[id] = error ? await this.getClientSetting(id, transactionPipelineKey(id), {} as TransactionMonitoringMap)
        : legacyLocalValue(transactionPipelineKey(id), {} as TransactionMonitoringMap);
    }));
    return result;
  },

  async createTransaction(data: Omit<Transaction, 'id' | 'createdAt'>): Promise<Transaction> {
    const { data: row, error } = await supabase.from('transactions').insert({
      client_id: data.clientId, name: data.name, description: data.description,
      date: data.date, credit_type: data.creditType, original_amount: normalizeFinancialWriteValue(data.originalAmount),
      currency: data.currency, signed_at: data.signedAt, maturity_at: data.maturityAt,
      created_by: data.createdBy || null,
    }).select().single();
    if (error) err('createTransaction', error);
    return toTransaction(row);
  },

  async getTransactions(clientId: string): Promise<Transaction[]> {
    const { data, error } = await supabase.from('transactions').select('*').eq('client_id', clientId).order('created_at', { ascending: false });
    if (error) err('getTransactions', error);
    const meta = await this.getTransactionMonitoringForClients([clientId]);
    return (data || []).map(toTransaction).map(tx => withTransactionMonitoring(tx, meta[clientId] || {}));
  },

  async getTransactionsForClients(clientIds: string[]): Promise<Record<string, Transaction[]>> {
    if (!clientIds.length) return {};
    const data = await fetchAllRows((from, to) => supabase.from('transactions').select('*').in('client_id', clientIds).order('created_at', { ascending: false }).order('id').range(from, to), 'getTransactionsForClients');
    const meta = await this.getTransactionMonitoringForClients(clientIds);
    return data.map(toTransaction).reduce((acc, transaction) => {
      (acc[transaction.clientId] ||= []).push(withTransactionMonitoring(transaction, meta[transaction.clientId] || {}));
      return acc;
    }, {} as Record<string, Transaction[]>);
  },

  async getTransactionById(id: string): Promise<Transaction | undefined> {
    const { data, error } = await supabase.from('transactions').select('*').eq('id', id).maybeSingle();
    if (error) err('getTransactionById', error);
    if (!data) return undefined;
    const meta = await this.getTransactionMonitoringForClients([data.client_id]);
    return withTransactionMonitoring(toTransaction(data), meta[data.client_id] || {});
  },

  async updateTransaction(id: string, updates: Partial<Transaction>): Promise<void> {
    const row: any = {};
    if (updates.name !== undefined) row.name = updates.name;
    if (updates.description !== undefined) row.description = updates.description;
    if (updates.date !== undefined) row.date = updates.date;
    if (updates.creditType !== undefined) row.credit_type = updates.creditType;
    if (updates.originalAmount !== undefined) row.original_amount = normalizeFinancialWriteValue(updates.originalAmount);
    if (updates.currency !== undefined) row.currency = updates.currency;
    if (updates.signedAt !== undefined) row.signed_at = updates.signedAt;
    if (updates.maturityAt !== undefined) row.maturity_at = updates.maturityAt;
    const { error } = await supabase.from('transactions').update(row).eq('id', id);
    if (error) err('updateTransaction', error);
  },

  async deleteTransaction(id: string): Promise<void> {
    const { error } = await supabase.from('transactions').delete().eq('id', id);
    if (error) err('deleteTransaction', error);
  },

  // ── Contract Files ─────────────────────────────────────────────────────────
  async addContractFile(data: Omit<ContractFile, 'id' | 'uploadedAt'>): Promise<ContractFile> {
    const payload = {
      transaction_id: data.transactionId, client_id: data.clientId,
      source_document_id: data.sourceDocumentId || null,
      original_name: data.originalName, mime_type: data.mimeType,
      base64_data: data.base64Data, extraction_status: data.extractionStatus,
      extracted_covenants: data.extractedCovenants || null,
    };
    let { data: row, error } = await supabase.from('contract_files').insert(payload).select().single();
    if (error && isMissingSchemaError(error, 'source_document_id')) {
      const { source_document_id, ...fallbackPayload } = payload;
      const retry = await supabase.from('contract_files').insert(fallbackPayload).select().single();
      row = retry.data;
      error = retry.error;
    }
    if (error) err('addContractFile', error);
    return toContractFile(row);
  },

  async getContractFiles(transactionId: string): Promise<ContractFile[]> {
    const { data, error } = await supabase.from('contract_files').select('*').eq('transaction_id', transactionId).order('uploaded_at');
    if (error) err('getContractFiles', error);
    return (data || []).map(toContractFile);
  },

  async getContractFilesForTransactions(transactionIds: string[]): Promise<Record<string, ContractFile[]>> {
    if (!transactionIds.length) return {};
    const { data, error } = await supabase
      .from('contract_files')
      .select('*')
      .in('transaction_id', transactionIds)
      .order('uploaded_at', { ascending: false });
    if (error) err('getContractFilesForTransactions', error);
    return (data || []).map(toContractFile).reduce((acc, file) => {
      (acc[file.transactionId] ||= []).push(file);
      return acc;
    }, {} as Record<string, ContractFile[]>);
  },

  // Lista sin base64_data (puede pesar MB por archivo); el contenido se pide solo al abrir.
  async getContractFilesMetaForTransactions(transactionIds: string[]): Promise<Record<string, ContractFile[]>> {
    if (!transactionIds.length) return {};
    const columns = 'id,transaction_id,client_id,source_document_id,original_name,mime_type,uploaded_at,extraction_status';
    const run = (sel: string) => supabase.from('contract_files').select(sel).in('transaction_id', transactionIds).order('uploaded_at', { ascending: false });
    let res: any = await run(columns);
    if (res.error && isMissingSchemaError(res.error, 'source_document_id')) res = await run(columns.replace('source_document_id,', ''));
    if (res.error) err('getContractFilesMetaForTransactions', res.error);
    return (res.data || []).map(toContractFile).reduce((acc: Record<string, ContractFile[]>, file: ContractFile) => {
      (acc[file.transactionId] ||= []).push(file);
      return acc;
    }, {} as Record<string, ContractFile[]>);
  },

  async getContractFileData(id: string): Promise<string> {
    const { data, error } = await supabase.from('contract_files').select('base64_data').eq('id', id).maybeSingle();
    if (error) err('getContractFileData', error);
    return (data as any)?.base64_data || '';
  },

  async updateContractFile(id: string, updates: Partial<ContractFile>): Promise<void> {
    const row: any = {};
    if (updates.extractionStatus !== undefined) row.extraction_status = updates.extractionStatus;
    if (updates.extractedCovenants !== undefined) row.extracted_covenants = updates.extractedCovenants;
    const { error } = await supabase.from('contract_files').update(row).eq('id', id);
    if (error) err('updateContractFile', error);
  },

  async deleteContractFile(id: string): Promise<void> {
    const { error } = await supabase.from('contract_files').delete().eq('id', id);
    if (error) err('deleteContractFile', error);
  },

  // ── Covenants ──────────────────────────────────────────────────────────────
  async createCovenant(data: Omit<Covenant_DB, 'id' | 'createdAt'>): Promise<Covenant_DB> {
    const payload: any = {
      client_id: data.clientId, transaction_id: data.transactionId || null,
      name: data.name, type: data.type, formula: data.formula, threshold: normalizeFinancialNumberString(data.threshold),
      operator: data.operator, description: data.description,
      compliance_status: data.complianceStatus || 'pendiente',
      formula_by_period: data.formulaByPeriod || {},
      is_custom: data.isCustom, extracted_from: data.extractedFrom || null,
    };
    let { data: row, error } = await supabase.from('covenants').insert(payload).select().single();
    // Covenant externo: si la base aún tiene el CHECK viejo de tipo, se guarda como 'hacer' y se reconoce por su regla.
    if (error && data.type === 'externo' && /check|covenants_type/i.test(String(error.message || ''))) {
      payload.type = 'hacer';
      const retry = await supabase.from('covenants').insert(payload).select().single();
      row = retry.data;
      error = retry.error;
    }
    if (error && String(error.message || '').includes('formula_by_period')) {
      if (data.type === 'externo') err('createCovenant', error);
      if (data.formulaByPeriod?.[COVENANT_RULES_KEY]) err('createCovenant', error);
      delete payload.formula_by_period;
      const retry = await supabase.from('covenants').insert(payload).select().single();
      row = retry.data;
      error = retry.error;
    }
    if (error) err('createCovenant', error);
    return toCovenant(row);
  },

  async getCovenants(clientId: string): Promise<Covenant_DB[]> {
    const { data, error } = await supabase.from('covenants').select('*').eq('client_id', clientId).order('created_at');
    if (error) err('getCovenants', error);
    const meta = await this.getTransactionMonitoringForClients([clientId]);
    return (data || []).map(toCovenant).map(cov => withCovenantMonitoring(cov, meta[clientId] || {}));
  },

  async getCovenantsForClients(clientIds: string[]): Promise<Record<string, Covenant_DB[]>> {
    if (!clientIds.length) return {};
    const { data, error } = await supabase.from('covenants').select('*').in('client_id', clientIds).order('created_at');
    if (error) err('getCovenantsForClients', error);
    const meta = await this.getTransactionMonitoringForClients(clientIds);
    return (data || []).map(toCovenant).reduce((acc, covenant) => {
      (acc[covenant.clientId] ||= []).push(withCovenantMonitoring(covenant, meta[covenant.clientId] || {}));
      return acc;
    }, {} as Record<string, Covenant_DB[]>);
  },

  async getCovenantById(id: string): Promise<Covenant_DB | undefined> {
    const { data, error } = await supabase.from('covenants').select('*').eq('id', id).maybeSingle();
    if (error) err('getCovenantById', error);
    if (!data) return undefined;
    const meta = await this.getTransactionMonitoringForClients([data.client_id]);
    return withCovenantMonitoring(toCovenant(data), meta[data.client_id] || {});
  },

  async updateCovenant(id: string, updates: Partial<Covenant_DB>): Promise<void> {
    const row: any = {};
    if (updates.transactionId !== undefined) row.transaction_id = updates.transactionId || null;
    if (updates.name !== undefined) row.name = updates.name;
    if (updates.formula !== undefined) row.formula = updates.formula;
    if (updates.threshold !== undefined) row.threshold = normalizeFinancialNumberString(updates.threshold);
    if (updates.operator !== undefined) row.operator = updates.operator;
    if (updates.description !== undefined) row.description = updates.description;
    if (updates.formulaByPeriod !== undefined) row.formula_by_period = updates.formulaByPeriod;
    if ((updates as any).complianceStatus !== undefined) row.compliance_status = (updates as any).complianceStatus;
    let { error } = await supabase.from('covenants').update(row).eq('id', id);
    if (error && String(error.message || '').includes('formula_by_period')) {
      if (updates.formulaByPeriod?.[COVENANT_RULES_KEY] || updates.formulaByPeriod?.[EXTERNAL_COVENANT_KEY]) err('updateCovenant', error);
      delete row.formula_by_period;
      if (Object.keys(row).length === 0) return;
      const retry = await supabase.from('covenants').update(row).eq('id', id);
      error = retry.error;
    }
    if (error) err('updateCovenant', error);
  },

  async deleteCovenant(id: string): Promise<void> {
    const { error } = await supabase.from('covenants').delete().eq('id', id);
    if (error) err('deleteCovenant', error);
  },

  // ── Covenant Annotations ───────────────────────────────────────────────────
  async addAnnotation(data: Omit<CovenantAnnotation, 'id' | 'createdAt'>): Promise<CovenantAnnotation> {
    const userId = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(data.userId || '')
      ? data.userId
      : null;
    const { data: row, error } = await supabase.from('covenant_annotations').insert({
      covenant_id: data.covenantId, user_id: userId,
      user_name: data.userName, text: data.text,
    }).select().single();
    if (error) err('addAnnotation', error);
    return toAnnotation(row);
  },

  async getAnnotations(covenantId: string): Promise<CovenantAnnotation[]> {
    const { data, error } = await supabase.from('covenant_annotations').select('*').eq('covenant_id', covenantId).order('created_at');
    if (error) err('getAnnotations', error);
    return (data || []).map(toAnnotation);
  },

  async getAnnotationsForCovenants(covenantIds: string[]): Promise<Record<string, CovenantAnnotation[]>> {
    const grouped: Record<string, CovenantAnnotation[]> = {};
    for (let offset = 0; offset < covenantIds.length; offset += 200) {
      const ids = covenantIds.slice(offset, offset + 200);
      const rows = await fetchAllRows((from, to) => supabase.from('covenant_annotations').select('*').in('covenant_id', ids).order('created_at').order('id').range(from, to), 'getAnnotationsForCovenants');
      for (const row of rows) {
        const note = toAnnotation(row);
        (grouped[note.covenantId] ||= []).push(note);
      }
    }
    return grouped;
  },

  // ── Private Source Documents ───────────────────────────────────────────────
  async uploadClientDocument(
    clientId: string,
    file: File,
    documentType: SourceDocument['documentType'],
    metadata: Record<string, any> = {},
  ): Promise<SourceDocument> {
    const authUser = await currentAuthUser();
    if (!authUser?.id) throw new Error('No se pudo identificar al usuario autenticado.');
    const orgId = await resolveOrgId(authUser.id);
    if (!orgId) throw new Error('No se pudo resolver la organización para guardar el archivo.');

    let storagePath = documentStoragePath(orgId, clientId, documentType, file.name);
    let storageBucket: string | null = FINANCIAL_DOCUMENT_BUCKET;
    let storageWarning = '';
    const mimeType = file.type || 'application/octet-stream';
    // Originales de más de 49 MB (límite del bucket) se guardan comprimidos: «.gz» al final de la ruta;
    // downloadSourceDocument los descomprime.
    const compressOriginal = file.size > STORAGE_FILE_LIMIT_BYTES;
    if (compressOriginal) storagePath = `${storagePath}.gz`;
    const body: Blob = compressOriginal ? await gzipText(file) : file;
    const uploaded = await supabase.storage
      .from(FINANCIAL_DOCUMENT_BUCKET)
      .upload(storagePath, body, {
        contentType: compressOriginal ? 'text/plain' : mimeType,
        cacheControl: '3600',
        upsert: false,
      });
    if (uploaded.error) {
      storageWarning = `No se guardó el original en Supabase Storage: ${uploaded.error.message || 'error de almacenamiento'}.`;
      storagePath = '';
      storageBucket = null;
    }

    const { data: row, error } = await supabase.from('documents').insert({
      org_id: orgId,
      client_id: clientId,
      source_kind: 'upload',
      source_uri: storageBucket ? `supabase://${storageBucket}/${storagePath}` : `upload://${safeFileName(file.name)}`,
      storage_bucket: storageBucket,
      storage_path: storagePath || null,
      file_name: file.name,
      mime_type: mimeType,
      size_bytes: file.size,
      document_type: documentType,
      extraction_status: 'uploaded',
      raw_metadata: storageWarning ? { ...metadata, storageWarning } : metadata,
      uploaded_by: authUser.id,
    }).select().single();

    if (error) {
      if (storageBucket && storagePath) await supabase.storage.from(FINANCIAL_DOCUMENT_BUCKET).remove([storagePath]);
      if (isMissingSchemaError(error, 'documents')) {
        return {
          id: '',
          orgId,
          clientId,
          sourceKind: 'upload',
          fileName: file.name,
          mimeType,
          sizeBytes: file.size,
          documentType,
          extractionStatus: 'uploaded',
          uploadedBy: authUser.id,
          createdAt: new Date().toISOString(),
        };
      }
      err('uploadClientDocument.record', error);
    }
    return toSourceDocument(row);
  },

  async getSourceDocument(id: string): Promise<SourceDocument | undefined> {
    const { data, error } = await supabase.from('documents').select('*').eq('id', id).maybeSingle();
    if (error) err('getSourceDocument', error);
    return data ? toSourceDocument(data) : undefined;
  },

  async createSignedDocumentUrl(id: string, expiresIn = 60): Promise<string> {
    const doc = await this.getSourceDocument(id);
    if (!doc?.storageBucket || !doc.storagePath) throw new Error('El documento no tiene archivo privado asociado.');
    const { data, error } = await supabase.storage.from(doc.storageBucket).createSignedUrl(doc.storagePath, expiresIn);
    if (error) err('createSignedDocumentUrl', error);
    return data.signedUrl;
  },

  async downloadSourceDocument(id: string): Promise<Blob> {
    const url = await this.createSignedDocumentUrl(id, 180);
    const response = await fetch(url);
    if (!response.ok) throw new Error('No se pudo descargar el documento original.');
    const blob = await response.blob();
    // Original guardado comprimido (más de 49 MB): se entrega tal como se subió.
    return /\.gz$/.test(new URL(url).pathname) ? new Response(blob.stream().pipeThrough(new DecompressionStream('gzip'))).blob() : blob;
  },

  // ── Financial Statements ───────────────────────────────────────────────────
  async createStatement(data: Omit<FinancialStatement_DB, 'id' | 'uploadDate'>): Promise<FinancialStatement_DB> {
    const payload = {
      client_id: data.clientId, source_document_id: data.sourceDocumentId || null,
      source_company_name: data.sourceCompanyName || null,
      document_type: data.documentType || null, period: data.period, period_date: data.periodDate,
      file_name: data.fileName, raw_line_items: normalizeRawLineItems(data.rawLineItems),
      mapped_data: normalizeMappedData(data.mappedData), extra_accounts: normalizeExtraAccounts(data.extraAccounts),
    };
    let { data: row, error } = await supabase.from('financial_statements').insert(payload).select().single();
    if (error && isMissingSchemaError(error, 'source_document_id')) {
      const { source_document_id, ...fallbackPayload } = payload;
      const retry = await supabase.from('financial_statements').insert(fallbackPayload).select().single();
      row = retry.data;
      error = retry.error;
    }
    if (error) err('createStatement', error);
    return toStatement(row);
  },

  async getStatements(clientId: string, options: { consolidate?: boolean } = {}): Promise<FinancialStatement_DB[]> {
    const { data, error } = await supabase.from('financial_statements').select('*').eq('client_id', clientId).order('period_date');
    if (error) err('getStatements', error);
    const statements = (data || []).map(toStatement);
    return options.consolidate === false ? statements : mergeStatementRows(statements);
  },

  async getStatementsForClients(clientIds: string[]): Promise<Record<string, FinancialStatement_DB[]>> {
    if (!clientIds.length) return {};
    const data = await fetchAllRows((from, to) => supabase.from('financial_statements').select('*').in('client_id', clientIds).order('period_date').order('id').range(from, to), 'getStatementsForClients');
    return mergeStatementRows(data.map(toStatement)).reduce((acc, statement) => {
      (acc[statement.clientId] ||= []).push(statement);
      return acc;
    }, {} as Record<string, FinancialStatement_DB[]>);
  },

  async getDashboardStatementsForClients(clientIds: string[]): Promise<Record<string, FinancialStatement_DB[]>> {
    if (!clientIds.length) return {};
    const columns = 'id,client_id,source_document_id,source_company_name,document_type,period,period_date,upload_date,file_name,mapped_data';
    const primary = await supabase.from('financial_statements').select(columns).in('client_id', clientIds).order('period_date');
    let data: any[] | null = primary.data as any[] | null;
    let error = primary.error;
    if (error && isMissingSchemaError(error, 'source_document_id')) {
      const fallbackColumns = columns.replace('source_document_id,', '');
      const retry = await supabase.from('financial_statements').select(fallbackColumns).in('client_id', clientIds).order('period_date');
      data = retry.data as any[] | null;
      error = retry.error;
    }
    if (error) err('getDashboardStatementsForClients', error);
    return mergeStatementRows((data || []).map(toStatement)).reduce((acc, statement) => {
      (acc[statement.clientId] ||= []).push(statement);
      return acc;
    }, {} as Record<string, FinancialStatement_DB[]>);
  },

  async getStatementById(id: string): Promise<FinancialStatement_DB | undefined> {
    const { data, error } = await supabase.from('financial_statements').select('*').eq('id', id).maybeSingle();
    if (error) err('getStatementById', error);
    return data ? toStatement(data) : undefined;
  },

  async updateStatement(id: string, updates: Partial<FinancialStatement_DB>): Promise<void> {
    const row: any = {};
    if (updates.mappedData !== undefined) row.mapped_data = normalizeMappedData(updates.mappedData);
    if (updates.rawLineItems !== undefined) row.raw_line_items = normalizeRawLineItems(updates.rawLineItems);
    if (updates.extraAccounts !== undefined) row.extra_accounts = normalizeExtraAccounts(updates.extraAccounts);
    if (updates.sourceDocumentId !== undefined) row.source_document_id = updates.sourceDocumentId || null;
    if (updates.sourceCompanyName !== undefined) row.source_company_name = updates.sourceCompanyName || null;
    if (updates.documentType !== undefined) row.document_type = updates.documentType || null;
    if (updates.fileName !== undefined) row.file_name = updates.fileName;
    if (updates.period !== undefined) row.period = updates.period;
    if (updates.periodDate !== undefined) row.period_date = updates.periodDate;
    const { error } = await supabase.from('financial_statements').update(row).eq('id', id);
    if (error) err('updateStatement', error);
  },

  async deleteStatement(id: string): Promise<void> {
    const { error } = await supabase.from('financial_statements').delete().eq('id', id);
    if (error) err('deleteStatement', error);
  },

  // ── Loan Tapes ─────────────────────────────────────────────────────────────
  async createLoanTape(data: Omit<LoanTape_DB, 'id' | 'uploadDate'>): Promise<LoanTape_DB> {
    const payload: any = {
      client_id: data.clientId, source_document_id: data.sourceDocumentId || null,
      name: data.name, file_name: data.fileName,
      tape_type: data.tapeType, extracted_data: await externalizeNewLoanTape(data.clientId, data.fileName || data.name, normalizeLoanTapeData(await withUsdConverted(data.extractedData))),
      analyst_state: data.analystState || {},
    };
    let insertPayload = { ...payload };
    let { data: row, error } = await supabase.from('loan_tapes').insert(insertPayload).select().single();
    for (let attempt = 0; error && attempt < 2; attempt += 1) {
      if (isMissingSchemaError(error, 'source_document_id')) delete insertPayload.source_document_id;
      else if (isMissingSchemaError(error, 'analyst_state')) delete insertPayload.analyst_state;
      else break;
      const retry = await supabase.from('loan_tapes').insert(insertPayload).select().single();
      row = retry.data;
      error = retry.error;
    }
    if (error) err('createLoanTape', error);
    return toLoanTape(row);
  },

  async getLoanTapes(clientId: string, options: { signal?: AbortSignal; onProgress?: (completed: number, total: number) => void } = {}): Promise<LoanTape_DB[]> {
    options.signal?.throwIfAborted();
    const metadata = await db.getLoanTapeMetadata(clientId, options.signal);
    let completed = 0;
    options.onProgress?.(0, metadata.length);
    // Cada JSON sigue en su propia consulta; hasta tres avanzan a la vez para no serializar toda la cartera.
    return concurrentReads(metadata, async item => {
      const tape = await db.getLoanTapeById(item.id, clientId, options.signal);
      if (!tape) throw new Error(`No se pudo cargar el archivo «${item.fileName || item.name}». Vuelve a intentar.`);
      options.onProgress?.(++completed, metadata.length);
      return tape;
    }, 3, options.signal);
  },

  // Aforo sólo necesita las filas estándar; evita descargar análisis, editor y tablas originales duplicadas.
  async getLoanTapesForAforo(clientId: string, signal?: AbortSignal): Promise<LoanTape_DB[]> {
    signal?.throwIfAborted();
    const metadata: LoanTape_DB[] = await db.getLoanTapeMetadata(clientId, signal);
    return concurrentReads(metadata, async tape => {
      let query = supabase.from('loan_tapes').select('standardized:extracted_data->_standardized,cutoff:extracted_data->>_cutoff')
        .eq('client_id', clientId).eq('id', tape.id);
      if (signal) query = query.abortSignal(signal);
      const { data, error } = await query.maybeSingle();
      if (error) err('getLoanTapesForAforo', error);
      if (Array.isArray(data?.standardized) && data.standardized.length) return { ...tape, extractedData: { _standardized: data.standardized, ...(typeof data.cutoff === 'string' ? { _cutoff: data.cutoff } : {}) } };
      const legacy = await db.getLoanTapeById(tape.id, clientId, signal);
      if (!legacy) throw new Error(`No se pudo cargar el archivo «${tape.fileName || tape.name}».`);
      return legacy;
    }, 3, signal);
  },

  async getLoanTapesForLifecycle(clientId: string): Promise<LifecycleLoanTape[]> {
    const metadata = await db.getLoanTapeMetadata(clientId);
    const tapes: LifecycleLoanTape[] = [];
    for (const tape of metadata) {
      // Un solo archivo por consulta; omite filas originales, análisis y estado del editor duplicados.
      const { data, error } = await supabase.from('loan_tapes')
        .select('standardized:extracted_data->_standardized,summary:extracted_data->_analysis->summary')
        .eq('client_id', clientId).eq('id', tape.id).maybeSingle();
      if (error) err('getLoanTapesForLifecycle', error);
      if (!data) throw new Error(`No se pudo cargar el archivo «${tape.fileName || tape.name}».`);
      if (Array.isArray(data.standardized)) {
        tapes.push(summarizeLifecycleLoanTape({ ...tape, extractedData: { _standardized: data.standardized, _analysis: { summary: data.summary } } }));
      } else {
        // Los archivos antiguos aún no tienen filas estandarizadas; se leen individualmente.
        const legacy = await db.getLoanTapeById(tape.id, clientId);
        if (!legacy) throw new Error(`No se pudo cargar el archivo «${tape.fileName || tape.name}».`);
        tapes.push(summarizeLifecycleLoanTape(legacy));
      }
    }
    return tapes;
  },

  async getLoanTapeMetadata(clientId: string, signal?: AbortSignal): Promise<LoanTape_DB[]> {
    const tapes: LoanTape_DB[] = [];
    const pageSize = 200;
    for (let offset = 0; ; offset += pageSize) {
      let query = supabase.from('loan_tapes')
        .select('id,client_id,name,upload_date,file_name,tape_type,edited_at:extracted_data->>_editedAt')
        .eq('client_id', clientId).order('upload_date', { ascending: false }).order('id')
        .range(offset, offset + pageSize - 1);
      if (signal) query = query.abortSignal(signal);
      const { data, error } = await query;
      if (error) err('getLoanTapeMetadata', error);
      tapes.push(...(data || []).map(toLoanTape));
      if ((data || []).length < pageSize) return tapes;
    }
  },

  // Which of these clients have at least one loan tape — one tiny query, no extracted_data.
  async getLoanTapeClientIds(clientIds: string[]): Promise<Set<string>> {
    if (!clientIds.length) return new Set();
    const { data, error } = await supabase.from('loan_tapes').select('client_id').in('client_id', clientIds);
    if (error) err('getLoanTapeClientIds', error);
    return new Set((data || []).map((r: any) => r.client_id));
  },

  // For ClientDetail: metadata for all tapes (count/dates) + the LATEST tape's full
  // extracted_data (its _analysis feeds monitor/report). Avoids pulling every tape's
  // MB-scale JSON on client open — the Loan Tape tab still loads full tapes on demand.
  async getLoanTapesForDetail(clientId: string): Promise<LoanTape_DB[]> {
    // Metadatos de todos los tapes + su fecha de corte (sin el JSON pesado); los DOS cortes más recientes se traen
    // completos (Underwriting / reporte usan el corte actual y lo comparan contra el anterior). Antes se traía el
    // último archivo SUBIDO, que no siempre es el corte más reciente → Underwriting quedaba vacío.
    const metas = await db.getLoanTapeMetadata(clientId);
    // La extracción de una fecha del JSON también lee el documento: se acota a un archivo por consulta.
    await concurrentReads(metas, async tape => {
      const { data, error } = await supabase.from('loan_tapes')
        .select('cutoff:extracted_data->_standardized->0->>file_date,stored:extracted_data->>_cutoff')
        .eq('client_id', clientId).eq('id', tape.id).maybeSingle();
      if (error) err('getLoanTapesForDetail', error);
      const cutoff = data?.cutoff || data?.stored;
      tape.extractedData = cutoff ? { _cutoff: cutoff } : null;
    });
    if (metas.length === 0) return metas;
    const byCutoff = [...metas].sort((a, b) => String(b.extractedData?._cutoff || b.uploadDate).localeCompare(String(a.extractedData?._cutoff || a.uploadDate)));
    const fullIds = byCutoff.slice(0, 2).map(t => t.id);
    const fullById = new Map<string, LoanTape_DB>();
    for (const id of fullIds) {
      const full = await db.getLoanTapeById(id, clientId);
      if (!full) throw new Error('No se pudo cargar uno de los cortes de cartera. Vuelve a intentar.');
      fullById.set(id, full);
    }
    return metas.map(t => fullById.get(t.id) || t);
  },

  async getLoanTapesForClients(clientIds: string[]): Promise<Record<string, LoanTape_DB[]>> {
    if (!clientIds.length) return {};
    const { data, error } = await supabase
      .from('loan_tapes')
      .select('*')
      .in('client_id', clientIds)
      .order('upload_date', { ascending: false });
    if (error) err('getLoanTapesForClients', error);
    const hydrated = await concurrentReads((data || []).map(toLoanTape), tape => hydrateExternalizedTape(tape), 3);
    return hydrated.reduce((acc, tape) => {
      (acc[tape.clientId] ||= []).push(tape);
      return acc;
    }, {} as Record<string, LoanTape_DB[]>);
  },

  // Solo conteos por cliente: extracted_data de un loan tape puede ser enorme y las vistas de lista no lo usan.
  async getLoanTapeCountsForClients(clientIds: string[]): Promise<Record<string, number>> {
    if (!clientIds.length) return {};
    const { data, error } = await supabase.from('loan_tapes').select('id,client_id').in('client_id', clientIds);
    if (error) err('getLoanTapeCountsForClients', error);
    return (data || []).reduce((acc: Record<string, number>, row: any) => {
      acc[row.client_id] = (acc[row.client_id] || 0) + 1;
      return acc;
    }, {} as Record<string, number>);
  },

  async getLoanTapeById(id: string, clientId?: string, signal?: AbortSignal): Promise<LoanTape_DB | undefined> {
    let query = supabase.from('loan_tapes').select('*').eq('id', id);
    if (clientId) query = query.eq('client_id', clientId);
    if (signal) query = query.abortSignal(signal);
    const { data, error } = await query.maybeSingle();
    if (error) err('getLoanTapeById', error);
    return data ? hydrateExternalizedTape(toLoanTape(data), signal) : undefined;
  },

  // Índice crédito × corte del buscador de loan tapes. Vive en Storage junto a las filas externalizadas y solo
  // relee los tapes nuevos o editados; si no se puede guardar (permisos), el índice igual se usa en pantalla.
  async getLoanIndex(clientId: string, orgId: string, onProgress?: (done: number, total: number) => void, signal?: AbortSignal): Promise<LoanIndex> {
    const path = `${orgId}/${clientId}/loan_tape_data/_loan_index.json`;
    const metas = (await db.getLoanTapeMetadata(clientId, signal))
      .map(t => ({ id: t.id, uploadDate: t.uploadDate, editedAt: t.editedAt || null, fileName: t.fileName || t.name }));
    let stored: LoanIndex | null = null;
    if (orgId) {
      const { data } = await supabase.storage.from(FINANCIAL_DOCUMENT_BUCKET).download(path);
      if (data) { try { stored = JSON.parse(await data.text()); } catch { stored = null; } }
    }
    const pending = staleTapes(stored, metas);
    const built: LoanIndexTape[] = [];
    let done = 0;
    onProgress?.(0, pending.length);
    await concurrentReads(pending, async meta => {
      const tape = await db.getLoanTapeById(meta.id, clientId, signal);
      const rows = Array.isArray(tape?.extractedData?._standardized) ? tape!.extractedData._standardized : [];
      built.push({ ...meta, cutoff: tapeCutoffOf(rows, tape?.extractedData?._cutoff), rows: indexRowsFromTape(rows) });
      onProgress?.(++done, pending.length);
    }, 3);
    const removed = stored ? stored.tapes.some(t => !metas.some(m => m.id === t.id)) : false;
    const index = mergeLoanIndex(clientId, stored, metas, built);
    if (orgId && (pending.length || removed || !stored)) {
      const blob = new Blob([JSON.stringify(index)], { type: 'text/plain' });
      const { error } = await supabase.storage.from(FINANCIAL_DOCUMENT_BUCKET).upload(path, blob, { upsert: true, contentType: 'text/plain' });
      if (error) logDiag('error', `No se pudo guardar el índice de créditos: ${error.message}`, undefined, 'loan-index');
    }
    return index;
  },

  async updateLoanTape(id: string, updates: Partial<LoanTape_DB>): Promise<void> {
    const row: any = {};
    if (updates.name !== undefined) row.name = updates.name;
    // _editedAt marca la edición: sin él, el índice del buscador de créditos seguía con las filas de antes.
    if (updates.extractedData !== undefined) row.extracted_data = await externalizeLoanTapeUpdate(normalizeLoanTapeData(await withUsdConverted(
      updates.extractedData && typeof updates.extractedData === 'object' && !Array.isArray(updates.extractedData) ? { ...updates.extractedData, _editedAt: new Date().toISOString() } : updates.extractedData)));
    if (updates.analystState !== undefined) row.analyst_state = updates.analystState;
    let { error } = await supabase.from('loan_tapes').update(row).eq('id', id);
    if (error && isMissingSchemaError(error, 'analyst_state')) {
      delete row.analyst_state;
      if (Object.keys(row).length === 0) return;
      const retry = await supabase.from('loan_tapes').update(row).eq('id', id);
      error = retry.error;
    }
    if (error) err('updateLoanTape', error);
  },

  async deleteLoanTape(id: string): Promise<void> {
    const { error } = await supabase.from('loan_tapes').delete().eq('id', id);
    if (error) err('deleteLoanTape', error);
  },

  // ── Institutional Liabilities (Pasivos Institucionales) ─────────────────────
  async createInstitutionalLiability(data: Omit<InstitutionalLiability_DB, 'id' | 'createdAt' | 'updatedAt'>): Promise<InstitutionalLiability_DB> {
    const insertPayload: any = {
      client_id: data.clientId, source_document_id: data.sourceDocumentId || null,
      lender_name: data.lenderName, liability_type: data.liabilityType,
      original_amount: data.originalAmount, current_balance: data.currentBalance,
      currency: data.currency, interest_rate: data.interestRate, rate_description: data.rateDescription || null,
      origination_date: data.originationDate || null, maturity_date: data.maturityDate || null,
      amortization: data.amortization || null, guarantee: data.guarantee || null, notes: data.notes || null,
    };
    let { data: row, error } = await supabase.from('institutional_liabilities').insert(insertPayload).select().single();
    if (error && isMissingSchemaError(error, 'source_document_id')) {
      delete insertPayload.source_document_id;
      const retry = await supabase.from('institutional_liabilities').insert(insertPayload).select().single();
      row = retry.data;
      error = retry.error;
    }
    if (error) err('createInstitutionalLiability', error);
    return toInstitutionalLiability(row);
  },

  async checkInstitutionalLiabilitiesSchema(): Promise<boolean> {
    const { error } = await probeSelect('institutional_liabilities', 'id');
    return !(error && isMissingSchemaError(error, 'institutional_liabilities'));
  },

  async getInstitutionalLiabilities(clientId: string): Promise<InstitutionalLiability_DB[]> {
    const { data, error } = await supabase.from('institutional_liabilities').select('*').eq('client_id', clientId).order('created_at', { ascending: true });
    if (error) {
      if (isMissingSchemaError(error, 'institutional_liabilities')) return [];
      err('getInstitutionalLiabilities', error);
    }
    return (data || []).map(toInstitutionalLiability);
  },

  async getInstitutionalLiabilitiesForClients(clientIds: string[]): Promise<Record<string, InstitutionalLiability_DB[]>> {
    if (!clientIds.length) return {};
    const { data, error } = await supabase
      .from('institutional_liabilities')
      .select('*')
      .in('client_id', clientIds)
      .order('created_at', { ascending: true });
    if (error) {
      if (isMissingSchemaError(error, 'institutional_liabilities')) return {};
      err('getInstitutionalLiabilitiesForClients', error);
    }
    return (data || []).map(toInstitutionalLiability).reduce((acc, item) => {
      (acc[item.clientId] ||= []).push(item);
      return acc;
    }, {} as Record<string, InstitutionalLiability_DB[]>);
  },

  async updateInstitutionalLiability(id: string, updates: Partial<InstitutionalLiability_DB>): Promise<void> {
    const row: any = {};
    if (updates.lenderName !== undefined) row.lender_name = updates.lenderName;
    if (updates.sourceDocumentId !== undefined) row.source_document_id = updates.sourceDocumentId || null;
    if (updates.liabilityType !== undefined) row.liability_type = updates.liabilityType;
    if (updates.originalAmount !== undefined) row.original_amount = updates.originalAmount;
    if (updates.currentBalance !== undefined) row.current_balance = updates.currentBalance;
    if (updates.currency !== undefined) row.currency = updates.currency;
    if (updates.interestRate !== undefined) row.interest_rate = updates.interestRate;
    if (updates.rateDescription !== undefined) row.rate_description = updates.rateDescription || null;
    if (updates.originationDate !== undefined) row.origination_date = updates.originationDate || null;
    if (updates.maturityDate !== undefined) row.maturity_date = updates.maturityDate || null;
    if (updates.amortization !== undefined) row.amortization = updates.amortization || null;
    if (updates.guarantee !== undefined) row.guarantee = updates.guarantee || null;
    if (updates.notes !== undefined) row.notes = updates.notes || null;
    row.updated_at = new Date().toISOString();
    let { error } = await supabase.from('institutional_liabilities').update(row).eq('id', id);
    if (error && isMissingSchemaError(error, 'source_document_id')) {
      delete row.source_document_id;
      if (Object.keys(row).length === 0) return;
      const retry = await supabase.from('institutional_liabilities').update(row).eq('id', id);
      error = retry.error;
    }
    if (error) err('updateInstitutionalLiability', error);
  },

  async deleteInstitutionalLiability(id: string): Promise<void> {
    const { error } = await supabase.from('institutional_liabilities').delete().eq('id', id);
    if (error) err('deleteInstitutionalLiability', error);
  },

  // ── Company Default Assessments (Z-Score) ───────────────────────────────────
  async checkCompanyDefaultAssessmentsSchema(): Promise<boolean> {
    const { error } = await probeSelect('company_default_assessments', 'id');
    return !(error && isMissingSchemaError(error, 'company_default_assessments'));
  },

  async getCompanyDefaultAssessments(clientIds: string[]): Promise<Record<string, CompanyDefaultAssessment_DB>> {
    if (!clientIds.length) return {};
    const { data, error } = await supabase
      .from('company_default_assessments')
      .select('*')
      .in('client_id', clientIds);
    if (error) {
      if (isMissingSchemaError(error, 'company_default_assessments')) return {};
      err('getCompanyDefaultAssessments', error);
    }
    return (data || []).map(toCompanyDefaultAssessment).reduce((acc, item) => {
      acc[item.clientId] = item;
      return acc;
    }, {} as Record<string, CompanyDefaultAssessment_DB>);
  },

  // One row per client — inserts if missing, otherwise patches the existing row.
  async upsertCompanyDefaultAssessment(clientId: string, updates: Partial<Omit<CompanyDefaultAssessment_DB, 'id' | 'clientId' | 'createdAt' | 'updatedAt'>>): Promise<CompanyDefaultAssessment_DB> {
    const row: any = { client_id: clientId, updated_at: new Date().toISOString() };
    if (updates.zScore !== undefined) row.z_score = updates.zScore;
    if (updates.classification !== undefined) row.classification = updates.classification || null;
    if (updates.isDefault !== undefined) row.is_default = updates.isDefault;
    if (updates.defaultDate !== undefined) row.default_date = updates.defaultDate || null;
    if (updates.notes !== undefined) row.notes = updates.notes || null;
    const { data, error } = await supabase
      .from('company_default_assessments')
      .upsert(row, { onConflict: 'client_id' })
      .select()
      .single();
    if (error) err('upsertCompanyDefaultAssessment', error);
    return toCompanyDefaultAssessment(data);
  },
};
