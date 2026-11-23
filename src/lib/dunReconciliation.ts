import type { FinancialStatement_DB, InstitutionalLiability_DB } from '../db';
import type { LiabilitySnapshot } from './liabilityHistory';
import type { SheetDef } from './export';
import { getMetric } from './financialMetrics';
import { parseNullableFinancialNumber } from './numberParsing';

export const DUN_REPORTS_KEY = 'finmonitor_dun_reports_v1';
export const normalizeDunName = (value: string) => value.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9]+/g, ' ').trim();
export const normalizeDunRfc = (value: string) => value.trim().toUpperCase().replace(/\s/g, '');
export const validDunDate = (value: string) => /^\d{4}-\d{2}-\d{2}$/.test(value) && Number.isFinite(Date.parse(`${value}T00:00:00Z`)) && new Date(`${value}T00:00:00Z`).toISOString().slice(0, 10) === value;

export interface DunCredit {
  id: string; lender: string; account: string; currency: string; balance: number | null; limit: number | null;
  lateDays: number | null; status: string; balanceDate: string; declaredLender: string; note: string;
}
export interface DunReport {
  id: string; clientId: string; rfc: string; cutoff: string; consultedAt: string; sourceName: string;
  sourceDocumentId?: string; createdAt: string; notes: string; credits: DunCredit[];
}
export function readDunReportStore(value: unknown, clientId: string): DunReport[] {
  if (!Array.isArray(value)) throw new Error('El historial DUN no tiene un formato válido.');
  const ids = new Set<string>();
  for (const report of value) {
    if (!report || report.clientId !== clientId || typeof report.id !== 'string' || ids.has(report.id) || typeof report.rfc !== 'string' || typeof report.createdAt !== 'string' || typeof report.sourceName !== 'string' || typeof report.cutoff !== 'string' || !validDunDate(report.cutoff) || !Array.isArray(report.credits) || typeof report.notes !== 'string') throw new Error('Hay un DUN inválido o de otro cliente. No se reemplazará el historial.');
    ids.add(report.id);
    for (const credit of report.credits) {
      if (!credit || !['id', 'lender', 'account', 'currency', 'status', 'balanceDate', 'declaredLender', 'note'].every(field => typeof credit[field] === 'string') || !validDunDate(credit.balanceDate) || !['balance', 'limit', 'lateDays'].every(field => credit[field] === null || typeof credit[field] === 'number' && Number.isFinite(credit[field]) && credit[field] >= 0)) throw new Error('El detalle de un DUN guardado no es válido. No se tratará como deuda cero.');
    }
  }
  return value as DunReport[];
}
export interface DunCreditDraft extends Omit<DunCredit, 'balance' | 'limit' | 'lateDays'> { balance: string; limit: string; lateDays: string }
export interface DunDraft { rfc: string; cutoff: string; consultedAt: string; sourceName: string; unit: number; notes: string; credits: DunCreditDraft[] }
export const emptyDunCredit = (id: string): DunCreditDraft => ({ id, lender: '', account: '', currency: '', balance: '', limit: '', lateDays: '', status: '', balanceDate: '', declaredLender: '', note: '' });
export const emptyDunDraft = (): DunDraft => ({ rfc: '', cutoff: '', consultedAt: '', sourceName: '', unit: 1, notes: '', credits: [] });

// La extracción es una propuesta editable, no un registro confirmado ni un score.
export function readDunExtraction(value: unknown): DunDraft {
  if (!value || typeof value !== 'object' || !Array.isArray((value as any).credits)) throw new Error('La lectura no contiene una tabla de créditos. Revisa el documento o captura las filas.');
  const source = value as Record<string, any>;
  const string = (v: unknown) => v === null || v === undefined ? '' : String(v).trim();
  return { rfc: string(source.rfc), cutoff: string(source.cutoff), consultedAt: string(source.consultedAt), sourceName: '', unit: [1, 1000, 1000000].includes(source.unit) ? source.unit : 1, notes: '', credits: source.credits.map((row: any, index: number) => {
    if (!row || typeof row !== 'object') throw new Error(`El crédito ${index + 1} no tiene un formato válido.`);
    return { ...emptyDunCredit(`credito-${index + 1}`), lender: string(row.lender), account: string(row.account), currency: string(row.currency).toUpperCase(), balance: string(row.balance), limit: string(row.limit), lateDays: string(row.lateDays), status: string(row.status), balanceDate: string(row.balanceDate) };
  }) };
}

export function finalizeDunDraft(draft: DunDraft, expectedRfc: string, clientId: string, id: string, createdAt: string): DunReport {
  const rfc = normalizeDunRfc(draft.rfc), expected = normalizeDunRfc(expectedRfc);
  if (!/^[A-ZÑ&]{3,4}\d{6}[A-Z0-9]{3}$/.test(expected)) throw new Error('Completa el RFC del cliente antes de guardar el DUN.');
  if (rfc !== expected) throw new Error('El RFC del DUN no coincide con el cliente. No se pueden mezclar entidades.');
  if (!validDunDate(draft.cutoff)) throw new Error('Captura una fecha de corte válida para los saldos; la fecha de consulta no la sustituye.');
  if (draft.consultedAt && !validDunDate(draft.consultedAt)) throw new Error('La fecha de consulta no es válida.');
  if (![1, 1000, 1000000].includes(draft.unit)) throw new Error('Selecciona pesos, miles o millones como unidad del documento.');
  if (!draft.sourceName.trim()) throw new Error('Indica el documento de origen.');
  if (!draft.credits.length) throw new Error('Captura al menos un crédito; un reporte sin filas no demuestra deuda cero.');
  const numeric = (value: string, label: string, unit = draft.unit) => {
    const n = parseNullableFinancialNumber(value);
    if (value.trim() && (n === null || n < 0 || !Number.isFinite(n * unit))) throw new Error(`${label}: captura un número no negativo o déjalo vacío.`);
    return n === null ? null : n * unit;
  };
  const ids = new Set<string>();
  const credits = draft.credits.map((row, i): DunCredit => {
    if (!normalizeDunName(row.lender)) throw new Error(`Crédito ${i + 1}: falta el acreedor.`);
    if (!/^[A-Z]{3}$/.test(row.currency.trim().toUpperCase())) throw new Error(`Crédito ${i + 1}: confirma la moneda.`);
    if (row.balanceDate && !validDunDate(row.balanceDate)) throw new Error(`Crédito ${i + 1}: fecha de actualización inválida.`);
    if (!row.id || ids.has(row.id)) throw new Error('Hay filas duplicadas; vuelve a preparar la revisión.');
    ids.add(row.id);
    const lateDays = numeric(row.lateDays, `Crédito ${i + 1}, días de atraso`, 1);
    if (lateDays !== null && !Number.isInteger(lateDays)) throw new Error('Los días de atraso deben ser enteros.');
    return { ...row, lender: row.lender.trim(), account: row.account.trim(), currency: row.currency.trim().toUpperCase(), balance: numeric(row.balance, `Crédito ${i + 1}, saldo`), limit: numeric(row.limit, `Crédito ${i + 1}, límite`), lateDays, balanceDate: row.balanceDate || draft.cutoff, declaredLender: row.declaredLender.trim(), note: row.note.trim() };
  });
  return { id, clientId, rfc, cutoff: draft.cutoff, consultedAt: draft.consultedAt, sourceName: draft.sourceName.trim(), createdAt, notes: draft.notes.trim(), credits };
}

const COLUMN_NAMES = {
  lender: ['acreedor', 'otorgante', 'nombre del otorgante', 'institucion', 'lender'],
  account: ['contrato', 'numero de credito', 'numero de cuenta', 'cuenta', 'account'],
  balance: ['saldo actual', 'saldo insoluto', 'saldo', 'current balance', 'balance'],
  limit: ['limite de credito', 'limite', 'credit limit'],
  currency: ['moneda', 'currency'], lateDays: ['dias de atraso', 'dias vencidos', 'late days'],
  status: ['estatus', 'estado del credito', 'status'], balanceDate: ['fecha de actualizacion', 'fecha de saldo', 'balance date'],
} as const;

// Encabezados completos: nunca confunde saldo vencido/pago con saldo actual ni MOP con días.
export function dunDraftFromRows(rows: unknown[][]): DunDraft {
  const headerIndex = rows.findIndex(row => Object.values(COLUMN_NAMES.lender).some(name => row.some(cell => normalizeDunName(String(cell ?? '')) === name)) && COLUMN_NAMES.balance.some(name => row.some(cell => normalizeDunName(String(cell ?? '')) === name)));
  if (headerIndex < 0) throw new Error('No se reconocen Acreedor/Otorgante y Saldo actual. Usa la plantilla o revisa los encabezados.');
  const headers = rows[headerIndex].map(cell => normalizeDunName(String(cell ?? '')));
  const columns = Object.fromEntries(Object.entries(COLUMN_NAMES).map(([field, aliases]) => {
    const indexes = headers.map((name, index) => (aliases as readonly string[]).includes(name) ? index : -1).filter(index => index >= 0);
    if (indexes.length > 1) throw new Error(`Hay más de una columna para ${field}; deja una sola para evitar tomar el importe equivocado.`);
    return [field, indexes[0] ?? -1];
  }));
  const draft = emptyDunDraft();
  draft.credits = rows.slice(headerIndex + 1).filter(row => row.some(cell => cell !== null && cell !== undefined && String(cell).trim() !== '')).map((row, i) => {
    const credit = emptyDunCredit(`credito-${i + 1}`);
    Object.entries(columns).forEach(([field, column]) => { if (column >= 0) (credit as any)[field] = String(row[column] ?? '').trim(); });
    if (/^(total|subtotal|suma)(\s|$)/i.test(credit.lender)) throw new Error('El archivo incluye totales. Retíralos de la tabla de créditos para no duplicar saldos.');
    return credit;
  });
  return draft;
}

export interface DeclaredDebt { lender: string; currency: string; balance: number | null }
export interface DeclaredDebtSource { cutoff: string | null; source: string; lines: DeclaredDebt[] }
export const declaredFromSnapshot = (snapshot: LiabilitySnapshot): DeclaredDebtSource => ({ cutoff: snapshot.cutoff, source: snapshot.source || 'Historial de pasivos', lines: snapshot.lines.map(line => ({ lender: line.lender, currency: 'MXN', balance: line.balance })) });
export const declaredFromCurrent = (liabilities: InstitutionalLiability_DB[], clientId: string): DeclaredDebtSource => ({ cutoff: null, source: 'Pasivos actuales sin corte confirmado', lines: liabilities.filter(line => line.clientId === clientId).map(line => ({ lender: line.lenderName, currency: line.currency, balance: line.currentBalance })) });

export interface DunComparisonRow { key: string; lender: string; currency: string; dunLenders: string[]; credits: number; dun: number | null; declared: number | null; difference: number | null; label: string }
export interface DunComparison { rows: DunComparisonRow[]; dunTotal: number | null; declaredTotal: number | null; statementDebt: number | null; dunVsDeclared: number | null; declaredVsStatement: number | null; scopeNote: string; statementNote: string }
const sumComplete = (values: Array<number | null>) => values.length && values.every(v => v !== null && Number.isFinite(v)) ? values.reduce<number>((sum, value) => sum + value!, 0) : null;
const normalizeCurrency = (value: string) => value.trim().toUpperCase();

export function reconcileDun(report: DunReport, declared: DeclaredDebtSource | null, statement: FinancialStatement_DB | null, currency: string, statementCurrency: string, expectedClientId: string, expectedRfc: string): DunComparison {
  if (report.clientId !== expectedClientId || normalizeDunRfc(report.rfc) !== normalizeDunRfc(expectedRfc) || (statement && statement.clientId !== expectedClientId)) throw new Error('Las fuentes deben pertenecer al mismo cliente y RFC.');
  const selected = normalizeCurrency(currency);
  const credits = report.credits.filter(row => row.currency === selected);
  const lines = declared?.lines.filter(row => normalizeCurrency(row.currency) === selected) || [];
  const keys = new Set([...credits.map(row => normalizeDunName(row.declaredLender || row.lender)), ...lines.map(row => normalizeDunName(row.lender))]);
  const rows: DunComparisonRow[] = [...keys].map(key => {
    const a = credits.filter(row => normalizeDunName(row.declaredLender || row.lender) === key), b = lines.filter(row => normalizeDunName(row.lender) === key);
    const dun = sumComplete(a.map(row => row.balance)), declaredBalance = sumComplete(b.map(row => row.balance));
    const datesMatch = !!declared?.cutoff && a.every(row => row.balanceDate === declared.cutoff);
    const difference = a.length && b.length && datesMatch && dun !== null && declaredBalance !== null ? dun - declaredBalance : null;
    const label = !a.length ? 'Sólo pasivos · por aclarar' : !b.length ? 'Sólo DUN · por aclarar' : dun === null || declaredBalance === null ? 'Saldo faltante' : !datesMatch ? 'Cortes distintos o sin fecha' : difference === 0 ? 'Coincide' : 'Diferencia · por aclarar';
    return { key: `${selected}:${key}`, lender: b[0]?.lender || a[0]?.declaredLender || a[0]?.lender || '', currency: selected, dunLenders: [...new Set(a.map(row => row.lender))], credits: a.length, dun, declared: declaredBalance, difference, label };
  });
  const dunTotal = sumComplete(credits.map(row => row.balance)), declaredTotal = sumComplete(lines.map(row => row.balance));
  const matchingCutoffs = !!declared?.cutoff && report.cutoff === declared.cutoff && credits.every(row => row.balanceDate === declared.cutoff);
  const scopeNote = !declared ? 'Sin relación de pasivos seleccionada.' : !declared.cutoff ? 'Los saldos actuales no tienen corte confirmado. Selecciona un corte del historial para conciliar.' : !matchingCutoffs ? 'Los cortes difieren: se muestran saldos, pero no una diferencia comparable.' : 'Mismo corte y moneda. Las ausencias en una fuente quedan por aclarar; no implican incumplimiento ni liquidación.';
  const statementDebt = statement && normalizeCurrency(statementCurrency) === selected ? getMetric(statement, 'totalDebt') : null;
  const singleCurrency = declared?.lines.every(row => normalizeCurrency(row.currency) === selected) ?? false;
  const statementMatches = !!statement && !!declared?.cutoff && statement.periodDate === declared.cutoff && normalizeCurrency(statementCurrency) === selected && singleCurrency;
  const statementNote = !statement ? 'Sin EEFF seleccionados.' : normalizeCurrency(statementCurrency) !== selected ? 'La moneda del EEFF es distinta; no se convierten monedas automáticamente.' : !singleCurrency ? 'La relación contiene otras monedas: el subtotal no es comparable con la deuda completa del balance.' : !statementMatches ? 'El corte de pasivos y el EEFF no coinciden.' : statementDebt === null ? 'El EEFF no identifica deuda con costo: N/D, sin sustituirla por total pasivo.' : 'Se compara fondeo contra deuda con costo del balance; impuestos, proveedores y otros pasivos no forman parte de esta deuda.';
  return { rows, dunTotal, declaredTotal, statementDebt, dunVsDeclared: matchingCutoffs && dunTotal !== null && declaredTotal !== null ? dunTotal - declaredTotal : null, declaredVsStatement: statementMatches && declaredTotal !== null && statementDebt !== null ? declaredTotal - statementDebt : null, scopeNote, statementNote };
}

export function dunReconciliationSheets(report: DunReport, declared: DeclaredDebtSource | null, statement: FinancialStatement_DB | null, currency: string, comparison: DunComparison): SheetDef[] {
  return [
    { name: 'Conciliación DUN', rows: [['DUN / Buró vs pasivos y EEFF'], ['RFC', report.rfc], ['Fuente DUN', report.sourceName], ['Corte DUN', report.cutoff], ['Consulta', report.consultedAt || 'N/D'], ['Fuente pasivos', declared?.source || 'N/D'], ['Corte pasivos', declared?.cutoff || 'Sin corte'], ['EEFF', statement?.fileName || 'N/D'], ['Corte EEFF', statement?.periodDate || 'N/D'], ['Moneda', currency], ['Alcance', 'Por acreedor y moneda; se conserva el detalle de créditos DUN en otra hoja.'], ['Validación', comparison.scopeNote], ['Deuda del balance', comparison.statementNote], ['Total DUN', comparison.dunTotal ?? 'N/D'], ['Total pasivos declarados', comparison.declaredTotal ?? 'N/D'], ['Deuda con costo EEFF', comparison.statementDebt ?? 'N/D'], ['DUN menos pasivos', comparison.dunVsDeclared ?? 'No comparable'], ['Pasivos menos EEFF', comparison.declaredVsStatement ?? 'No comparable'], ['Notas del analista', report.notes], [], ['Acreedor', 'Otorgantes en DUN', 'Créditos DUN', 'Moneda', 'Saldo DUN', 'Saldo pasivos', 'Diferencia DUN - pasivos', 'Revisión'], ...comparison.rows.map(row => [row.lender, row.dunLenders.join(' / '), row.credits, row.currency, row.dun ?? 'N/D', row.declared ?? 'N/D', row.difference ?? 'No comparable', row.label])], colWidths: [42, 48, 22, 16, 24, 24, 28, 42], wrapColumns: [0, 1, 7] },
    { name: 'Detalle DUN', rows: [['Créditos revisados del DUN'], ['Otorgante', 'Cuenta / contrato', 'Moneda', 'Saldo', 'Límite', 'Actualización del saldo', 'Días de atraso reportados', 'Estatus reportado', 'Equivalencia en pasivos', 'Nota'], ...report.credits.map(row => [row.lender, row.account, row.currency, row.balance ?? 'N/D', row.limit ?? 'N/D', row.balanceDate, row.lateDays ?? 'N/D', row.status, row.declaredLender, row.note])], colWidths: [40, 28, 14, 22, 22, 26, 26, 30, 40, 50], wrapColumns: [0, 7, 8, 9] },
  ];
}
