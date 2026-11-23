import { formatAforoX } from './aforoMonitoring';
import { hasEvaluatedAforo, hasRecordedAforo } from './aforoMonitoring';
import { financialMonitoringCalendar, isMissingFinancialStatement } from './financialMonitoringCalendar';
import type { Client, Covenant_DB, CovenantAnnotation, FinancialStatement_DB, Transaction } from '../db';
import { ALL_FACILITIES, facilityDisplayName } from './facilityHistory';
import { covenantPerformanceHistory } from './financialMetrics';
import { formatCovenantValue, formatCovenantRequirement } from './covenantFormat';
import { covenantPeriodRules, resolveCovenantPeriod } from './covenantPeriodRules';
import { facilityLife, statementsDuringLife, dispositionStatus, DISPOSITION_STATUS_LABEL, type FacilityDisposition, type FacilityLife } from './facilityLife';
import { effectivePaymentHistory, facilityAmortizations, AMORTIZATION_STATUS_LABEL } from './capitalPayments';
import type { LifecycleLoanTape } from './lifecycleLoanTape';
import { parseFinancialNumber } from './numberParsing';
import type { ComplianceLog } from './covenantCompliance';
import type { TransactionHistoryMeta } from './transactionHistory';
type DispositionMap = Record<string, FacilityDisposition[]>;
export type PipelineMetaMap = Record<string, TransactionHistoryMeta>;
export type LifeRow = {
  client: Client;
  transactions: Transaction[];
  statements: FinancialStatement_DB[];
  covenants: Covenant_DB[];
  loanTapes: LifecycleLoanTape[];
  loanTapeError?: boolean;
  annotationError?: boolean;
  dispositions: DispositionMap;
  pipelineMeta: PipelineMetaMap;
  annotations?: Record<string, CovenantAnnotation[]>;
  complianceLog?: ComplianceLog;
  complianceError?: boolean;
};

export type TimelineEvent = {
  id: string;
  date: string;
  periodLabel: string;
  title: string;
  detail: string;
  type: 'contract' | 'disposition' | 'payment' | 'aforo' | 'statement' | 'loantape' | 'covenant' | 'maturity' | 'comment' | 'default';
  severity: 'good' | 'warning' | 'bad' | 'info';
  amount?: number;
  currency?: string;
  meta?: string;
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

function covenantSeverity(status: string): TimelineEvent['severity'] {
  if (status === 'incumple') return 'bad';
  if (status === 'alerta') return 'warning';
  if (status === 'cumple') return 'good';
  return 'info';
}

export function buildEvents(row: LifeRow, selectedTransactionId: string): TimelineEvent[] {
  const { client, transactions, statements, covenants, loanTapes, dispositions } = row;
  const currency = client.currency || 'MXN';
  const selectedTransaction = selectedTransactionId === ALL_FACILITIES
    ? undefined
    : transactions.find(tx => tx.id === selectedTransactionId);
  if (selectedTransactionId !== ALL_FACILITIES && !selectedTransaction) return [];
  const txs = selectedTransaction ? [selectedTransaction] : transactions;
  const belongs = (record: { transactionId?: string }) => selectedTransactionId === ALL_FACILITIES || record.transactionId === selectedTransactionId;

  const events: TimelineEvent[] = [];

  txs.forEach(tx => {
    const startDate = tx.signedAt || tx.date || tx.createdAt;
    if (startDate) {
      events.push({
        id: `contract-${tx.id}`,
        date: startDate,
        periodLabel: fmtDate(startDate),
        title: `Alta de crédito: ${tx.name || tx.creditType || 'Crédito'}`,
        detail: tx.description || `Monto original ${fmtCurrency(tx.originalAmount, tx.currency || currency) || 'sin monto capturado'}.`,
        type: 'contract',
        severity: 'info',
        amount: tx.originalAmount,
        currency: tx.currency || currency,
        meta: tx.creditType || client.creditType?.join(', '),
      });
    }
    const closedAt = lifeOf(row, tx).terminated ? row.pipelineMeta[tx.id]?.closedAt : undefined;
    if (closedAt) events.push({ id: `closed-${tx.id}`, date: closedAt, periodLabel: fmtFullDate(closedAt), title: `Cierre de ${tx.name}`, detail: 'La línea terminó. Se conserva su desempeño histórico y se detiene el monitoreo vigente.', type: 'contract', severity: 'info', meta: tx.name });
    if (tx.maturityAt && !closedAt) {
      const isPastDue = !tx.monitoringPaused && !lifeOf(row, tx).terminated && new Date(tx.maturityAt).getTime() < Date.now();
      events.push({
        id: `maturity-${tx.id}`,
        date: tx.maturityAt,
        periodLabel: fmtDate(tx.maturityAt),
        title: `Vencimiento de ${tx.name || 'crédito'}`,
        detail: tx.monitoringPaused || lifeOf(row, tx).terminated ? 'Fecha contractual de vencimiento; línea sin monitoreo actual.' : isPastDue ? 'Fecha de vencimiento ya transcurrida.' : 'Vencimiento programado del crédito.',
        type: 'maturity',
        severity: isPastDue ? 'warning' : 'info',
        meta: tx.creditType,
      });
    }

    (dispositions[tx.id] || []).forEach(disposition => {
      const amount = parseFinancialNumber(disposition.amount);
      const dispositionCurrency = disposition.currency || tx.currency || currency;
      const note = disposition.notes?.trim();
      const dStatus = dispositionStatus(disposition);
      if (dStatus !== 'vigente' && disposition.closedAt) {
        events.push({
          id: `disposition-close-${tx.id}-${disposition.id}`,
          date: disposition.closedAt,
          periodLabel: fmtFullDate(disposition.closedAt),
          title: `Disposición ${DISPOSITION_STATUS_LABEL[dStatus].toLowerCase()}: ${tx.name || tx.creditType || 'facility'}`,
          detail: `Disposición del ${fmtFullDate(disposition.date)} cerrada.`,
          type: 'payment',
          severity: 'good',
          amount,
          currency: dispositionCurrency,
          meta: tx.name || tx.creditType,
        });
      }
      events.push({
        id: `disposition-${tx.id}-${disposition.id}`,
        date: disposition.date,
        periodLabel: fmtFullDate(disposition.date),
        title: `Desembolso de ${tx.name || tx.creditType || 'facility'}`,
        detail: `${DISPOSITION_STATUS_LABEL[dStatus]}${disposition.maturityDate ? ` · vence ${fmtFullDate(disposition.maturityDate)}` : ''}${note ? ` · ${note}` : ''}`,
        type: 'disposition',
        severity: 'good',
        amount,
        currency: dispositionCurrency,
        meta: tx.name || tx.creditType,
      });
    });

    facilityAmortizations(dispositions[tx.id] || []).forEach(amortization => {
      const late = amortization.status === 'con_atraso' || amortization.status === 'vencida';
      if (amortization.status === 'por_vencer') return;
      events.push({
        id: `amortization-${tx.id}-${amortization.key}`,
        date: amortization.paidAt || amortization.dueDate,
        periodLabel: fmtFullDate(amortization.paidAt || amortization.dueDate),
        title: `Amortización de capital: ${AMORTIZATION_STATUS_LABEL[amortization.status].toLowerCase()}`,
        detail: `Exigible ${fmtFullDate(amortization.dueDate)}${amortization.paidAt ? ` · pagada ${fmtFullDate(amortization.paidAt)}` : ''}${amortization.daysLate ? ` · ${amortization.daysLate} ${amortization.daysLate === 1 ? 'día' : 'días'} de atraso` : ''}.`,
        type: 'payment',
        severity: late ? 'bad' : 'good',
        amount: amortization.amount,
        currency: tx.currency || currency,
        meta: tx.name || tx.creditType,
      });
    });
  });

  effectivePaymentHistory(client.paymentHistory, dispositions)
    .filter(payment => belongs(payment))
    .forEach((payment, index) => {
      const date = parsePeriodDate(payment.month) || client.reportDate || client.createdAt;
      const hasBreach = payment.principalStatus === 'unpaid' || payment.interestStatus === 'unpaid';
      events.push({
        id: `payment-${payment.transactionId || 'general'}-${index}-${payment.month}`,
        date,
        periodLabel: payment.month,
        title: hasBreach ? 'Pago con atraso' : 'Pago registrado',
        detail: `Capital: ${payment.principalStatus}. Interés: ${payment.interestStatus}.`,
        type: 'payment',
        severity: hasBreach ? 'bad' : payment.principalStatus === 'late' || payment.interestStatus === 'late' || (payment.principalStatus === 'none' && payment.interestStatus === 'none') ? 'warning' : 'good',
        meta: facilityDisplayName(transactions.find(tx => tx.id === payment.transactionId)?.name || '', payment),
      });
    });

  client.aforoHistory
    ?.filter(aforo => belongs(aforo) && hasRecordedAforo(aforo))
    .forEach((aforo, index) => {
      const date = parsePeriodDate(aforo.month) || client.reportDate || client.createdAt;
      const facilityName = facilityDisplayName(transactions.find(tx => tx.id === aforo.transactionId)?.name || '', aforo);
      events.push({
        id: `aforo-${aforo.transactionId || 'general'}-${index}-${aforo.month}`,
        date,
        periodLabel: aforo.month,
        title: !hasEvaluatedAforo(aforo) ? 'Aforo sin evaluación' : aforo.status === 'good' ? 'Aforo en cumplimiento' : aforo.status === 'warning' ? 'Aforo en alerta' : 'Aforo incumplido',
        detail: `Aforo observado ${formatAforoX(aforo.value)}. Requerido ${client.aforoRequerido ? formatAforoX(client.aforoRequerido) : 'N/D'}.`,
        type: 'aforo',
        severity: !hasEvaluatedAforo(aforo) ? 'info' : aforo.status === 'good' ? 'good' : aforo.status === 'warning' ? 'warning' : 'bad',
        meta: facilityName,
      });
    });

  (selectedTransaction ? [] : statements).forEach(statement => {
    events.push({
      id: `statement-${statement.id}`,
      date: statement.periodDate || statement.uploadDate,
      periodLabel: statement.period || fmtDate(statement.periodDate),
      title: 'Estado financiero cargado',
      detail: statement.fileName || statement.documentType || 'Documento financiero',
      type: 'statement',
      severity: 'info',
      meta: statement.documentType,
    });
  });

  (selectedTransaction ? [] : loanTapes).forEach(tape => {
    const stats = tape.stats;
    const periodDate = tape.periodDate;
    events.push({
      id: `loantape-${tape.id}`,
      date: periodDate || tape.uploadDate,
      periodLabel: periodDate ? fmtDate(periodDate) : fmtDate(tape.uploadDate),
      title: 'Loan tape actualizado',
      detail: `${stats.count} créditos, ${fmtCurrency(stats.total, currency) || 'saldo no calculado'}${stats.overdue ? `, ${stats.overdue} con mora` : ''}.`,
      type: 'loantape',
      severity: stats.severe ? 'bad' : stats.overdue ? 'warning' : 'good',
      meta: tape.fileName || tape.name,
    });
  });

  txs.forEach(tx => {
    (row.pipelineMeta[tx.id]?.monitoringHistory || []).forEach(event => {
      events.push({ id: `transaction-event-${tx.id}-${event.id}`, date: event.date, periodLabel: fmtFullDate(event.date), title: event.type === 'default' ? `Default registrado: ${tx.name}` : event.type === 'regularizacion' ? `Regularización: ${tx.name}` : event.type === 'comment' ? `Comentario: ${tx.name}` : `Estado de la transacción: ${event.status}`, detail: event.text, type: event.type === 'default' ? 'default' : event.type === 'comment' ? 'comment' : 'payment', severity: event.type === 'default' || /incumplimiento/i.test(event.status || '') ? 'bad' : event.type === 'regularizacion' ? 'good' : 'info', meta: tx.name });
    });
  });
  covenants.filter(belongs).forEach(covenant => {
    const tx = transactions.find(item => item.id === covenant.transactionId);
    const scoped = financialMonitoringCalendar(statements, row.client.id, tx ? lifeOf(row, tx) : null, row.loanTapes.map(t => t.periodDate));
    if (covenant.type === 'financial') {
      const historical = { ...covenant, monitoringPaused: false };
      covenantPerformanceHistory(historical, scoped).forEach(cut => {
        const effective = resolveCovenantPeriod(historical, cut.periodDate, cut.period).covenant;
        const label = cut.status === 'incumple' ? `Incumplimiento${cut.breachLevel ? ` nivel ${cut.breachLevel}` : ''}` : cut.status === 'alerta' ? 'Alerta' : cut.status === 'no_aplica' ? 'No aplica' : cut.status === 'sin_dato' ? 'Sin dato' : 'Cumplimiento';
        events.push({ id: `covenant-${covenant.id}-${cut.periodDate}`, date: cut.periodDate, periodLabel: cut.period, title: `${label}: ${covenant.name}`, detail: `${formatCovenantValue(cut.value, effective)} · ${formatCovenantRequirement(effective)} · ${cut.movementLabel}.`, type: 'covenant', severity: covenantSeverity(cut.status), meta: `${tx?.name || 'General del cliente'} · Histórico del corte` });
      });
    } else if (Object.keys(row.complianceLog?.[covenant.id] || {}).length) {
      Object.entries(row.complianceLog![covenant.id]).forEach(([month, entry]) => {
        if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(month)) return;
        const [year, number] = month.split('-').map(Number);
        const date = new Date(Date.UTC(year, number, 0)).toISOString().slice(0, 10);
        if (tx && !statementsDuringLife([{ periodDate: date }], lifeOf(row, tx)).length) return;
        const label = entry.status === 'incumple' ? 'Incumplimiento' : entry.status === 'na' ? 'No aplica' : 'Cumplimiento';
        events.push({ id: `obligation-${covenant.id}-${month}`, date, periodLabel: month, title: `${label}: ${covenant.name}`, detail: `${entry.reason || covenant.description || 'Revisión de obligación'}${entry.certificate ? ` · Certificado ${entry.certificate}` : ''}`, type: 'covenant', severity: entry.status === 'incumple' ? 'bad' : entry.status === 'na' ? 'info' : 'good', meta: `${tx?.name || 'General del cliente'} · ${entry.userName}` });
      });
    } else {
      events.push({ id: `covenant-${covenant.id}`, date: covenant.createdAt, periodLabel: fmtDate(covenant.createdAt), title: `Covenant ${covenant.type}: ${covenant.name}`, detail: covenant.description, type: 'covenant', severity: 'info', meta: tx?.name || 'General del cliente' });
    }
    (row.annotations?.[covenant.id] || []).forEach(note => {
      events.push({ id: `annotation-${note.id}`, date: note.createdAt, periodLabel: fmtFullDate(note.createdAt), title: `Comentario de ${covenant.name}`, detail: note.text, type: 'comment', severity: 'info', meta: `${tx?.name || 'General del cliente'} · ${note.userName}` });
    });
  });

  return events
    .filter(event => event.date)
    .sort((a, b) => new Date(b.date).getTime() - new Date(a.date).getTime());
}


export type CovenantMatrix = {
  facilityName: string;
  life: FacilityLife;
  periods: string[];
  statementCount: number;
  missingStatementMonths: string[];
  rows: Array<{ id: string; name: string; requirement: string; cells: Array<{ value: number | null; status: string; display: string; requirement: string; level?: number }> }>;
  generalOnly: boolean;
};

// Covenants de la facility medidos en cada estado financiero con corte dentro de su vigencia (reglas en lib/facilityLife.ts).
export function buildCovenantMatrix(row: LifeRow, tx: Transaction): CovenantMatrix {
  const life = lifeOf(row, tx);
  const statements = financialMonitoringCalendar(row.statements, row.client.id, life, row.loanTapes.map(t => t.periodDate));
  const withLimit = (c: Covenant_DB) => c.type === 'financial' && ((c.operator !== 'none' && String(c.threshold ?? '').trim() !== '') || covenantPeriodRules(c).some(rule => rule.applies && rule.operator !== 'none'));
  const own = row.covenants.filter(c => c.transactionId === tx.id && withLimit(c));
  const chosen = own;
  return {
    facilityName: tx.name || tx.creditType || 'Facility',
    life,
    periods: statements.map(s => s.periodDate),
    statementCount: statements.filter(s => !isMissingFinancialStatement(s)).length,
    missingStatementMonths: statements.filter(isMissingFinancialStatement).map(s => s.periodDate),
    generalOnly: false,
    rows: chosen.map(c => {
      const hist = covenantPerformanceHistory({ ...c, monitoringPaused: false }, statements);
      return { id: c.id, name: c.name, requirement: covenantPeriodRules(c).length ? 'Por vigencia' : formatCovenantRequirement(c), cells: hist.map(h => ({ value: h.value, status: h.status, display: formatCovenantValue(h.value, c), requirement: formatCovenantRequirement(resolveCovenantPeriod(c, h.periodDate, h.period).covenant), level: h.breachLevel })) };
    }),
  };
}

