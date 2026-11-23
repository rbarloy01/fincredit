// Pagos de capital de una facility. Fuente única: `payments` dentro de cada disposición
// (client_settings `finmonitor_transaction_dispositions_<cliente>`; ver facilityLife R6).
//
// Reglas:
//  P1. Una amortización = las partes con el mismo groupId (o una sola parte sin groupId). Su fecha exigible es la
//      de sus partes; está pagada cuando todas tienen fecha de pago, y su fecha de pago es la más tardía.
//  P2. Días de atraso = fecha de pago − fecha exigible (si se pagó) o fecha de evaluación − fecha exigible (si sigue
//      sin pagarse y ya es exigible). Nunca negativos.
//  P3. Cobranza por mes (capital): meses con amortizaciones exigibles. Cumple si todas se pagaron a tiempo;
//      incumple si alguna se pagó tarde o sigue vencida; N/A si aún no es exigible.
//  P4. Atraso (12 meses a la fecha de evaluación): número de amortizaciones con atraso, máximo de días y máximo
//      monto en atraso.
//  P5. Una amortización de la línea se reparte entre disposiciones vigentes en proporción a su saldo a la fecha
//      exigible (centavos al final), salvo que se indique una disposición.

import { dispositionBalance, dispositionStatus, type CapitalPayment, type FacilityDisposition } from './facilityLife';
import { parseFinancialNumber } from './numberParsing';
import type { Client } from '../db';

type PaymentRow = Client['paymentHistory'][number];

const isDate = (s?: string) => !!s && /^\d{4}-\d{2}-\d{2}/.test(s);
const day = (s: string) => Date.UTC(+s.slice(0, 4), +s.slice(5, 7) - 1, +s.slice(8, 10));
export const daysBetween = (from: string, to: string) => Math.round((day(to) - day(from)) / 86_400_000);
const money = (v: unknown) => parseFinancialNumber(v) || 0;
const cents = (n: number) => Math.round(n * 100) / 100;
export const monthEndDate = (month: string) => {
  const [y, m] = month.slice(0, 7).split('-').map(Number);
  return new Date(Date.UTC(y, m, 0)).toISOString().slice(0, 10);
};

export type AmortizationStatus = 'a_tiempo' | 'con_atraso' | 'vencida' | 'por_vencer';

export const AMORTIZATION_STATUS_LABEL: Record<AmortizationStatus, string> = {
  a_tiempo: 'Pagada a tiempo', con_atraso: 'Pagada con atraso', vencida: 'Vencida sin pago', por_vencer: 'Por vencer',
};

export interface AmortizationPart { dispositionId: string; paymentId: string; amount: number; paidAt?: string }

export interface Amortization {
  key: string;
  dueDate: string;
  amount: number;
  paidAt: string | null;
  daysLate: number;
  status: AmortizationStatus;
  source?: CapitalPayment['source'];
  notes: string;
  parts: AmortizationPart[];
}

// P1–P2
export function facilityAmortizations(dispositions: FacilityDisposition[], asOf = new Date().toISOString().slice(0, 10)): Amortization[] {
  const groups = new Map<string, { payment: CapitalPayment; dispositionId: string }[]>();
  for (const d of dispositions) for (const p of d.payments || []) {
    const key = p.groupId || p.id;
    groups.set(key, [...(groups.get(key) || []), { payment: p, dispositionId: d.id }]);
  }
  return [...groups.entries()].map(([key, rows]) => {
    const dueDate = rows.map(r => r.payment.dueDate).filter(isDate).sort()[0]?.slice(0, 10) || '';
    const allPaid = rows.every(r => isDate(r.payment.paidAt));
    const paidAt = allPaid ? rows.map(r => r.payment.paidAt!.slice(0, 10)).sort().at(-1)! : null;
    const due = isDate(dueDate);
    const daysLate = !due ? 0 : paidAt ? Math.max(0, daysBetween(dueDate, paidAt)) : dueDate < asOf ? Math.max(0, daysBetween(dueDate, asOf)) : 0;
    const status: AmortizationStatus = paidAt ? (daysLate > 0 ? 'con_atraso' : 'a_tiempo') : due && dueDate < asOf ? 'vencida' : 'por_vencer';
    return {
      key, dueDate, paidAt, daysLate, status,
      amount: cents(rows.reduce((s, r) => s + money(r.payment.amount), 0)),
      source: rows[0].payment.source,
      notes: rows.map(r => r.payment.notes?.trim()).find(Boolean) || '',
      parts: rows.map(r => ({ dispositionId: r.dispositionId, paymentId: r.payment.id, amount: money(r.payment.amount), paidAt: r.payment.paidAt })),
    };
  }).sort((a, b) => a.dueDate.localeCompare(b.dueDate));
}

export interface MonthPrincipal {
  principalStatus: PaymentRow['principalStatus'];
  principalAmount: number;
  daysLate: number;
  amortizations: Amortization[];
}

// P3
export function principalForMonth(amortizations: Amortization[], month: string): MonthPrincipal | null {
  const items = amortizations.filter(a => a.dueDate.slice(0, 7) === month.slice(0, 7));
  if (!items.length) return null;
  // Vencida sin pago = incumple (rojo); pagada con atraso = pagó tarde (amarillo «!»).
  const overdue = items.some(a => a.status === 'vencida');
  const late = items.some(a => a.status === 'con_atraso');
  const due = items.some(a => a.status !== 'por_vencer');
  return {
    principalStatus: overdue ? 'unpaid' : late ? 'late' : due ? 'paid' : 'none',
    principalAmount: cents(items.reduce((s, a) => s + a.amount, 0)),
    daysLate: Math.max(0, ...items.map(a => a.daysLate)),
    amortizations: items,
  };
}

export interface DefaultStats { count: number; maxDays: number; maxAmount: number; amortizations: number }

// P4
export function defaultStats(amortizations: Amortization[], asOf = new Date().toISOString().slice(0, 10), months = 12): DefaultStats {
  const from = new Date(day(asOf));
  from.setUTCMonth(from.getUTCMonth() - months);
  const fromIso = from.toISOString().slice(0, 10);
  const inWindow = amortizations.filter(a => a.dueDate > fromIso && a.dueDate <= asOf);
  const late = inWindow.filter(a => a.daysLate > 0);
  return {
    count: late.length,
    maxDays: Math.max(0, ...late.map(a => a.daysLate)),
    maxAmount: cents(Math.max(0, ...late.map(a => a.amount))),
    amortizations: inWindow.length,
  };
}

export const hasCapitalPayments = (dispositions: FacilityDisposition[] = []) => dispositions.some(d => (d.payments || []).length > 0);

export interface CapitalPaymentInput {
  dueDate: string;
  amount: number;
  paidAt?: string;
  dispositionId?: string;     // vacío = repartir entre vigentes (P5)
  source?: CapitalPayment['source'];
  notes?: string;
}

const newId = (prefix: string) => `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`;

export function removeAmortization(dispositions: FacilityDisposition[], key: string): FacilityDisposition[] {
  return dispositions.map(d => {
    if (!d.payments?.some(p => (p.groupId || p.id) === key)) return d;
    const payments = d.payments.filter(p => (p.groupId || p.id) !== key);
    const next = { ...d, payments };
    if (!payments.length) delete next.payments;
    return next;
  });
}

// P5. Reemplaza la amortización `key` (si existe) por la captura. Lanza error si no hay a qué asignarla o si
// excede el saldo.
export function upsertAmortization(dispositions: FacilityDisposition[], input: CapitalPaymentInput, key?: string): FacilityDisposition[] {
  if (!isDate(input.dueDate)) throw new Error('Captura la fecha exigible.');
  if (input.paidAt && !isDate(input.paidAt)) throw new Error('La fecha de pago no es válida.');
  const amount = cents(input.amount);
  if (!(amount > 0)) throw new Error('Captura un monto de capital mayor a cero.');
  const base = key ? removeAmortization(dispositions, key) : dispositions;
  // Saldo programado a la fecha exigible: descuenta las amortizaciones exigibles hasta esa fecha, pagadas o no.
  const balanceAt = (d: FacilityDisposition) => dispositionBalance({ amount: d.amount, payments: (d.payments || []).filter(p => p.dueDate <= input.dueDate).map(p => ({ ...p, paidAt: p.dueDate })) });
  const targets = input.dispositionId
    ? base.filter(d => d.id === input.dispositionId)
    : base.filter(d => dispositionStatus(d) === 'vigente' && (!isDate(d.date) || d.date <= input.dueDate) && balanceAt(d) > 0.005);
  if (!targets.length) throw new Error(input.dispositionId ? 'No se encontró la disposición.' : 'No hay disposiciones vigentes con saldo a esa fecha.');
  const balances = targets.map(balanceAt);
  const total = balances.reduce((s, b) => s + b, 0);
  if (amount > total + 0.005) throw new Error(`El pago excede el saldo pendiente de ${input.dispositionId ? 'la disposición' : 'las disposiciones'} (${total.toLocaleString('es-MX', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}).`);
  const groupId = key || newId('amort');
  let assigned = 0;
  const shares = targets.map((d, i) => {
    const share = i === targets.length - 1 ? cents(amount - assigned) : cents(amount * balances[i] / total);
    assigned = cents(assigned + share);
    return [d.id, share] as const;
  });
  const byId = new Map(shares);
  return base.map(d => {
    const share = byId.get(d.id);
    if (share === undefined || share <= 0) return d;
    const payment: CapitalPayment = {
      id: newId('pago'), groupId, dueDate: input.dueDate.slice(0, 10), amount: share.toFixed(2),
      ...(input.paidAt ? { paidAt: input.paidAt.slice(0, 10) } : {}),
      ...(input.source ? { source: input.source } : {}),
      ...(input.notes?.trim() ? { notes: input.notes.trim() } : {}),
    };
    return { ...d, payments: [...(d.payments || []), payment] };
  });
}

// Cobranza efectiva: el capital de los meses con amortizaciones registradas sale de la transacción (P3) y reemplaza
// lo capturado a mano en ese mes; los intereses y los demás meses se quedan como se capturaron.
export function effectivePaymentHistory(
  history: Client['paymentHistory'] = [],
  dispositionsByTx: Record<string, FacilityDisposition[]> = {},
  asOf = new Date().toISOString().slice(0, 10),
): Client['paymentHistory'] {
  const out = history.map(row => ({ ...row }));
  for (const [txId, dispositions] of Object.entries(dispositionsByTx)) {
    if (!hasCapitalPayments(dispositions)) continue;
    const amortizations = facilityAmortizations(dispositions, asOf);
    const months = [...new Set(amortizations.map(a => a.dueDate.slice(0, 7)).filter(Boolean))];
    for (const month of months) {
      const p = principalForMonth(amortizations, month)!;
      const values = { principalStatus: p.principalStatus, principalAmount: p.principalAmount.toFixed(2) };
      const idx = out.findIndex(r => r.month.slice(0, 7) === month && r.transactionId === txId);
      if (idx >= 0) out[idx] = { ...out[idx], ...values };
      else out.push({ month, interestStatus: 'none', transactionId: txId, ...values });
    }
  }
  return out.sort((a, b) => a.month.localeCompare(b.month));
}
