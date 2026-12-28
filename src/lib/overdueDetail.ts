// Detalle de lo vencido por crédito, tal como lo reporta el archivo (CAPEM 2026-12-28): número de pagos atrasados e
// importe vencido = capital vencido + intereses vencidos + moratorios. Es informativo: NO entra al saldo ni a la calidad
// de cartera (esas salen de los días de atraso, portfolioRules). null / ausente = el archivo no lo trae.
export interface OverdueDetail {
  overdue_payments?: number | null;  // número de pagos atrasados
  overdue_total?: number | null;     // capital + intereses + moratorios vencidos
  overdue_interest?: number | null;
  overdue_penalty?: number | null;   // moratorios
}

export interface OverdueColumns { payments?: string; interest?: string; penalty?: string }

const INSTALLMENTS = '(pagos|cuotas|mensualidades|amortizaciones|rentas|parcialidades)';
const PAYMENTS_RE = new RegExp(`^((no|num|numero|cantidad)( de)? )?${INSTALLMENTS} (atrasad|vencid)[oa]s$`);
const INTEREST_RE = /^interes(es)?( ordinarios?)? vencidos?$/;
const PENALTY_RE = /^(interes(es)? )?moratorios?$/;

// "Pagos vencidos" puede ser un importe y "Interés moratorio" una tasa: los valores deciden, no solo el encabezado.
export function pickOverdueColumns(headers: string[], rows: any[], normalize: (v: any) => string, parse: (v: any) => number | null): OverdueColumns {
  const find = (re: RegExp, ok: (positives: number[]) => boolean) => headers.find(h => {
    if (!re.test(normalize(h))) return false;
    const values = rows.map(r => parse(r?.[h])).filter((v): v is number => v !== null && v > 0);
    return ok(values);
  });
  const isCount = (v: number[]) => v.every(x => Number.isInteger(x) && x <= 600);
  const isMoney = (v: number[]) => !v.length || v.some(x => x > 200);
  return { payments: find(PAYMENTS_RE, isCount), interest: find(INTEREST_RE, isMoney), penalty: find(PENALTY_RE, isMoney) };
}

// capital = capital vencido cuando el archivo separa vigente / vencido; explicit = columna única de monto vencido, que ya
// es el total del archivo y no se le suma nada. Celda vacía en un renglón de una columna que sí existe = 0.
export function overdueDetail(row: any, cols: OverdueColumns, parse: (v: any) => number | null, capital: number | null, explicit: number | null): OverdueDetail {
  const read = (h?: string) => (h ? Math.max(0, parse(row?.[h]) ?? 0) : null);
  const payments = read(cols.payments);
  const out: OverdueDetail = payments === null ? {} : { overdue_payments: payments };
  if (explicit !== null) return { ...out, overdue_total: Math.max(0, explicit) };
  const interest = read(cols.interest), penalty = read(cols.penalty);
  if (capital === null || (interest === null && penalty === null)) return out;
  const total = Math.round((Math.max(0, capital) + (interest ?? 0) + (penalty ?? 0)) * 100) / 100;
  return { ...out, overdue_total: total, ...(interest === null ? {} : { overdue_interest: interest }), ...(penalty === null ? {} : { overdue_penalty: penalty }) };
}
