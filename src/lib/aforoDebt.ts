// Saldo de la deuda de una facility a la fecha de corte del aforo, derivado de las disposiciones y sus pagos de
// capital (facilityLife R6). No se captura a mano.
//
// Reglas:
//  D1. Cuentan las disposiciones con fecha ≤ corte. Saldo = monto − Σ pagos con fecha de pago ≤ corte.
//  D2. Una disposición marcada pagada/terminada sin pagos que la cubran: si su fecha de cierre es ≤ corte, saldo 0;
//      si cierra después del corte, cuenta su saldo; sin fecha de cierre se toma 0 y se avisa.
//  D3. Sin disposiciones capturadas no hay saldo: «sin dato» (no se inventa).

import { dispositionBalance, dispositionPaidPrincipal, dispositionStatus, type FacilityDisposition } from './facilityLife';
import { parseFinancialNumber } from './numberParsing';

export interface AforoDebtLine { id: string; date: string; amount: number; paid: number; balance: number; status: string; note?: string }
export interface AforoDebt { debt: number | null; lines: AforoDebtLine[]; warnings: string[] }

const isDate = (s?: string) => !!s && /^\d{4}-\d{2}-\d{2}/.test(s);

export function facilityDebtAt(dispositions: FacilityDisposition[] | undefined, cutoff: string): AforoDebt {
  const warnings: string[] = [];
  const lines: AforoDebtLine[] = [];
  if (!dispositions?.length) return { debt: null, lines, warnings: ['La facility no tiene disposiciones capturadas en Transacciones.'] };
  for (const d of dispositions) {
    if (!isDate(d.date)) { warnings.push(`Disposición de ${d.amount || 'monto sin dato'} sin fecha válida: no se incluye.`); continue; }
    const date = d.date.slice(0, 10);
    if (cutoff && date > cutoff) continue;
    const amount = parseFinancialNumber(d.amount) || 0;
    const paid = dispositionPaidPrincipal(d, cutoff);
    let balance = dispositionBalance(d, cutoff);
    const status = dispositionStatus(d);
    let note: string | undefined;
    const coveredByPayments = !!d.payments?.length && dispositionBalance(d) < 0.005;
    if (status !== 'vigente' && !coveredByPayments) {
      if (isDate(d.closedAt) && d.closedAt!.slice(0, 10) > cutoff) note = `Cerrada el ${d.closedAt!.slice(0, 10)}, después del corte`;
      else {
        balance = 0;
        if (isDate(d.closedAt)) note = `${status === 'pagada' ? 'Pagada' : 'Terminada'} el ${d.closedAt!.slice(0, 10)}`;
        else { note = `Marcada ${status} sin fecha de cierre`; warnings.push(`La disposición del ${date} está marcada ${status} sin fecha de cierre ni pagos: se toma saldo 0. Captura sus pagos para un saldo exacto.`); }
      }
    }
    lines.push({ id: d.id, date, amount, paid, balance, status, note });
  }
  if (!lines.length) return { debt: null, lines, warnings: [...warnings, `No hay disposiciones con fecha al ${cutoff} o antes.`] };
  return { debt: lines.reduce((s, l) => s + l.balance, 0), lines: lines.sort((a, b) => a.date.localeCompare(b.date)), warnings };
}

// D4. La deuda de un corte calculada desde disposiciones se mantiene viva: si después se capturan pagos o se corrige una
//     disposición, el corte toma el saldo actual a su fecha (antes quedaba congelado con la deuda del día en que se
//     calculó: Red Girasol mostraba $52M en todos los meses aunque ya había pagos de capital registrados).
export function withLiveDebt<T extends { cutoff: string; debtBalance: number; debtSource?: 'disposiciones' | 'manual'; debtLines?: AforoDebtLine[] }>(cut: T, dispositions: FacilityDisposition[] | null | undefined): T {
  // También en cortes con reporte del fiduciario: el saldo de la deuda es el de las disposiciones y pagos capturados
  // (regla del usuario 2026-11-25: el saldo del fiduciario no siempre trae el pago del mes).
  if (cut.debtSource !== 'disposiciones' || !dispositions?.length) return cut;
  const live = facilityDebtAt(dispositions, cut.cutoff);
  if (live.debt === null || live.debt <= 0 || Math.abs(live.debt - cut.debtBalance) < 0.5) return cut;
  return { ...cut, debtBalance: live.debt, debtLines: live.lines };
}
