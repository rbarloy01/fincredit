// Self-validating loan-tape importer: reads EVERY sheet of a workbook, detects the
// header row (which may not be row 1), maps columns via format profiles (SIAC, CAUDEX,
// …), falls back to the generic synonym mapper for unknown single-sheet formats, merges
// all sheets, and produces a reconciliation report that flags the failure that bit us
// once: a sheet full of data that no profile could read (→ understated portfolio).
//
// Pure & framework-free: the caller extracts each sheet as an array-of-arrays
// (`XLSX.utils.sheet_to_json(sheet, { header: 1 })`) and passes them here, so this
// module has no xlsx dependency and is trivially unit-testable.

import {
  type StandardLoan,
  type MappingNote,
  standardizeLoanTape,
  buildLoanTapeDataProfile,
  parseDate,
  parseLoanTapePeriodText,
  parseNumber,
  normalize,
  scoreHeaderRow,
  type DpdValidation,
  type MappingOverrides,
  activeRows,
  completeTerms,
  termFromValue,
} from './loanTapeAnalytics';
import { loanStatusFromDpd, DPD_PROXY_DAYS, statusDpdConflicts } from './portfolioRules';
import { buildSourceTable, type SourceTable } from './sourceColumns';
import { inferLoanIds } from './loanIdentity';
import { balanceChange, balanceChangeMessage, type TapeCut } from './previousCut';
import { overdueDetail, pickOverdueColumns } from './overdueDetail';
import { bannerFxRate, convertUsdAmounts } from './sourceAmount';

// push(...arr) revienta la pila con cientos de miles de filas (archivos que declaran A1:…1048576).
function appendAll<T>(target: T[], items: T[]) {
  for (const item of items) target.push(item);
}


export type SheetInput = { name: string; rows: any[][]; hidden?: boolean };

type Field =
  | 'loan_id' | 'client' | 'amount' | 'capVig' | 'capVen' | 'outstanding_balance'
  | 'interest_rate' | 'start_date' | 'end_date' | 'loan_type' | 'days_overdue' | 'loan_status' | 'state' | 'term_months' | 'industry';

interface SheetProfile {
  name: string;
  headerProbe: string[];                       // raw; ALL must appear in the header row
  columnMap: Partial<Record<Field, string[]>>; // raw candidate header names
}

const PROFILES: SheetProfile[] = [
  {
    name: 'SIAC',
    headerProbe: ['Clave de Cliente'],
    columnMap: {
      loan_id: ['No. de Crédito'], client: ['Nombre (s)', 'Nombre de Grupo', 'NOMBRE COMPLETO'], amount: ['Monto', 'Monto Original'],
      capVig: ['Capital vigente'], capVen: ['Capital Vencido'], interest_rate: ['Tasa'],
      start_date: ['Fecha de otorgamiento'], end_date: ['Fecha de vencimiento'],
      loan_type: ['Tipo de contrato'], days_overdue: ['Días de Atraso'], state: ['Estado'], term_months: ['Plazo en días'],
    },
  },
  {
    name: 'CAUDEX',
    headerProbe: ['No. Cliente', 'Nombre Cliente'],
    columnMap: {
      loan_id: ['No. Cuenta'], client: ['Nombre Cliente'], amount: ['Importe Dispuesto'],
      capVig: ['Capital Vigente'], capVen: ['Capital Vencido'], interest_rate: ['Tasa Final', 'Tasa Base'],
      start_date: ['Fecha Apertura'], end_date: ['Fecha Vencimiento'],
      loan_type: ['Descripcion Producto'], days_overdue: ['Días de atraso', 'Dias Atraso'], state: ['Descripcion Estado'],
    },
  },
  {
    name: 'COFINE',
    headerProbe: ['Número de Préstamo Intermediario ', 'Saldo Total (pesos)', 'Días de Vencidos.'],
    columnMap: {
      loan_id: ['Número de Préstamo Intermediario ', 'Numero de Prestamo Intermediario', 'Número de Préstamo Intermediario'],
      client: ['Id cliente'],
      amount: ['Monto Otorgado  (pesos)', 'Monto Otorgado (pesos)'],
      capVig: ['Capital Vigente (pesos)'],
      capVen: ['Capital Mosoro y vencido (pesos)', 'Capital Moroso y vencido (pesos)', 'Capital Vencido (pesos)'],
      interest_rate: ['Tasa / Sobretasa Acreditado', 'Tasa base ANUAL de interés'],
      start_date: ['Fecha de  Otorgamiento (dd/mm/aaaa)', 'Fecha de Otorgamiento (dd/mm/aaaa)'],
      loan_type: ['Tipo de Crédito'],
      days_overdue: ['Días de Vencidos.', 'Dias de Vencidos', 'Días Vencidos'],
      loan_status: ['Estatus del Crédito'],
      term_months: ['Plazo  Original (meses)', 'Plazo Original (meses)'],
      industry: ['Sector', 'Sector Económico'],
    },
  },
  {
    name: 'SYSCAP_LOAN_TAPE',
    headerProbe: ['#ID Cliente', 'Num. Contrato', 'Monto Dispuesto Actual', 'Días de Atraso'],
    columnMap: {
      loan_id: ['Num. Contrato'],
      client: ['#ID Cliente', 'Nombre de Cliente'],
      amount: ['Monto del Crédito'],
      outstanding_balance: ['Monto Dispuesto Actual'],
      interest_rate: ['Sobretasa a Acreditado (%)', 'Tasa de Interés Anual (%)'],
      start_date: ['Fecha Inicio del Crédito'],
      end_date: ['Fecha Fin del Crédito'],
      loan_type: ['Tipo de Crédito'],
      days_overdue: ['Días de Atraso'],
      loan_status: ['Estatus del Crédito'],
      state: ['Estado de Residencia del Cliente'],
    },
  },
];

export interface SheetReport {
  name: string;
  profile: string | null;               // 'SIAC' | 'CAUDEX' | 'GENERIC' | null
  dataRows: number;
  mappedRows: number;
  status: 'ok' | 'fallback' | 'skipped-empty' | 'skipped-hidden' | 'unmapped' | 'ignored';
}

export interface ImportReconciliation {
  sheets: SheetReport[];
  unmappedSheetsWithData: string[];
  totalRows: number;
  totalBalance: number;
  momDeltaPct: number | null;
  validationCount: number;
  duplicateCount: number;
  unmappedCriticalFields: string[];
  severity: 'ok' | 'warning' | 'blocker';
  messages: string[];
}

export interface LoanTapeSummaryBucket {
  name: string;
  balance: number;
  pct: number | null;
}

export interface LoanTapeImportSummary {
  granularity: 'loan_level' | 'product_summary';
  by_product?: LoanTapeSummaryBucket[];
  by_state?: LoanTapeSummaryBucket[];
}

export interface ImportResult {
  standardized: StandardLoan[];
  mappingReport: MappingNote[];
  reconciliation: ImportReconciliation;
  summary?: LoanTapeImportSummary;
  // Columnas tal como las reporta el cliente (solo hojas de detalle leídas por el mapeador genérico).
  sourceTables?: SourceTable[];
}


function fileDateISO(fileName?: string): string | null {
  const s = String(fileName || '');
  const textual = parseLoanTapePeriodText(s);
  if (textual) return textual;
  const n = normalize(s);
  const monthByName: Record<string, number> = {
    ene: 1, enero: 1, jan: 1, january: 1,
    feb: 2, febrero: 2, february: 2,
    mar: 3, marzo: 3, march: 3,
    abr: 4, abril: 4, apr: 4, april: 4,
    may: 5, mayo: 5,
    jun: 6, junio: 6, june: 6,
    jul: 7, julio: 7, july: 7,
    ago: 8, agosto: 8, aug: 8, august: 8,
    sep: 9, sept: 9, septiembre: 9, september: 9,
    oct: 10, octubre: 10, october: 10,
    nov: 11, noviembre: 11, november: 11,
    dic: 12, diciembre: 12, dec: 12, december: 12,
  };
  const endOfMonth = (year: number, month: number) => {
    if (month < 1 || month > 12) return null;
    const end = new Date(year, month, 0);
    return `${end.getFullYear()}-${String(month).padStart(2, '0')}-${String(end.getDate()).padStart(2, '0')}`;
  };
  const fullYear = (rawYear: string) => {
    if (rawYear.length === 4) return Number(rawYear);
    const year = Number(rawYear);
    return year >= 70 ? 1900 + year : 2000 + year;
  };
  const monthPattern = Object.keys(monthByName).join('|');
  let monthMatch = n.match(new RegExp(`\\b(${monthPattern})\\s*(\\d{2}|\\d{4})\\b`));
  if (!monthMatch) monthMatch = n.match(new RegExp(`\\b(\\d{2}|\\d{4})\\s*(${monthPattern})\\b`));
  if (monthMatch) {
    const monthToken = monthByName[monthMatch[1]] ? monthMatch[1] : monthMatch[2];
    const yearToken = monthByName[monthMatch[1]] ? monthMatch[2] : monthMatch[1];
    const byName = endOfMonth(fullYear(yearToken), monthByName[monthToken]);
    if (byName) return byName;
  }
  let m = s.match(/(20\d{2})(\d{2})(\d{2})/); // YYYYMMDD
  let y: number, mo: number, d: number;
  // AAAAMM sin día ("202512_Loan_tape"): cierre de ese mes; antes se leía como AAMMDD 2020-12-25 (VEXI dic-25).
  const ym = m ? null : s.match(/(?:^|\D)(20(?:1[5-9]|[2-9]\d))[-_. ]?(0[1-9]|1[0-2])(?!\d)/);
  if (ym) return endOfMonth(+ym[1], +ym[2]);
  if (m) { y = +m[1]; mo = +m[2]; d = +m[3]; }
  else {
    m = s.match(/(\d{2})(\d{2})(\d{2})/); // YYMMDD
    if (!m) return null;
    y = 2000 + +m[1]; mo = +m[2]; d = +m[3];
  }
  if (mo >= 1 && mo <= 12 && d >= 1 && d <= 31) return endOfMonth(y, mo);
  if (d >= 1 && d <= 12 && mo >= 1 && mo <= 31) return endOfMonth(y, d);
  return null;
}

function extractSheetCutoffDate(rows: any[][], sheetName?: string): string | null {
  const fromSheetName = parseLoanTapePeriodText(sheetName) || parseDate(sheetName);
  if (fromSheetName) return fromSheetName;

  for (const row of rows.slice(0, 30)) {
    const cells = (row || []).map(cell => String(cell ?? '').trim()).filter(Boolean);
    if (!cells.length) continue;
    const rowText = cells.join(' ');
    if (!/(fecha|corte|periodo|period|date)/i.test(rowText)) continue;
    for (const value of [rowText, ...cells]) {
      const parsed = parseDate(value) || parseLoanTapePeriodText(value);
      if (parsed) return parsed;
    }
  }
  return null;
}

function parseRate(raw: any): number | null {
  if (raw === null || raw === undefined || raw === '') return null;
  if (typeof raw === 'string' && raw.includes('%')) {
    const n = parseNumber(raw.replace('%', ''));
    return n === null ? null : Math.round((n / 100) * 1e6) / 1e6;
  }
  const n = parseNumber(raw);
  if (n === null) return null;
  return n > 1 ? Math.round((n / 100) * 1e6) / 1e6 : n;
}

function parsePct(raw: any): number | null {
  if (raw === null || raw === undefined || raw === '') return null;
  const n = parseNumber(raw);
  if (n === null) return null;
  return String(raw).includes('%') || n > 1 ? Math.round((n / 100) * 1e6) / 1e6 : n;
}

function statusFromDpd(dpd: number | null): string | null {
  return loanStatusFromDpd(dpd);
}

function normalizeStatus(raw: any, dpd: number | null): string | null {
  if (!isBlank(raw)) return String(raw).trim();
  return statusFromDpd(dpd);
}

const isBlank = (v: any) => v === null || v === undefined || String(v).trim() === '';
const nonEmptyCells = (row: any[]) => row.filter(c => !isBlank(c)).length;

// Locate the header row for a profile (ALL probes present) within the first `scan` rows.
function findHeaderRow(rows: any[][], probes: string[], scan = 8): number {
  const wanted = probes.map(normalize);
  for (let i = 0; i < Math.min(scan, rows.length); i++) {
    const cells = new Set(rows[i].map(c => normalize(c)));
    if (wanted.every(w => cells.has(w))) return i;
  }
  return -1;
}

function buildColIndex(headerRow: any[]): Map<string, number> {
  const m = new Map<string, number>();
  headerRow.forEach((c, i) => { const n = normalize(c); if (n && !m.has(n)) m.set(n, i); });
  return m;
}

function findCol(colIdx: Map<string, number>, candidates?: string[]): number | undefined {
  if (!candidates) return undefined;
  for (const c of candidates) { const i = colIdx.get(normalize(c)); if (i !== undefined) return i; }
  return undefined;
}

function extractWithProfile(rows: any[][], headerIdx: number, profile: SheetProfile, fileDate: string | null): { std: StandardLoan[]; notes: MappingNote[] } {
  const colIdx = buildColIndex(rows[headerIdx]);
  const idx: Partial<Record<Field, number>> = {};
  (Object.keys(profile.columnMap) as Field[]).forEach(f => { idx[f] = findCol(colIdx, profile.columnMap[f]); });
  const notes: MappingNote[] = [];
  const push = (target: string, field: Field, srcs?: string[]) => {
    if (idx[field] !== undefined) notes.push({ source_header: (srcs || []).find(s => colIdx.has(normalize(s))) || target, target_term: target, confidence: 'high', reasoning: `${profile.name}: ${field}` } as MappingNote);
  };
  (['loan_id', 'client', 'amount', 'outstanding_balance', 'interest_rate', 'start_date', 'end_date', 'loan_type', 'days_overdue', 'loan_status', 'state', 'term_months', 'industry'] as const).forEach(f => push(f, f as Field, profile.columnMap[f as Field]));
  if (idx.capVig !== undefined || idx.capVen !== undefined) notes.push({ source_header: 'Capital vigente + Capital Vencido', target_term: 'outstanding_balance', confidence: 'high', reasoning: `${profile.name}: capVig+capVen` } as MappingNote);

  const g = (row: any[], f: Field) => (idx[f] !== undefined ? row[idx[f]!] : null);
  // Pagos atrasados e importe vencido (CAPEM): el detalle se busca por encabezado, igual que en el lector general.
  const headers = rows[headerIdx].map(c => String(c ?? ''));
  const asObject = (row: any[]) => Object.fromEntries(headers.map((h, i) => [h, row[i]]));
  const overdueCols = pickOverdueColumns(headers.filter(h => h.trim()), rows.slice(headerIdx + 1).filter(r => !isBlank(g(r, 'loan_id'))).map(asObject), normalize, parseNumber);
  const currencyCol = colIdx.get('moneda');
  const currencies: any[] = [];
  const std: StandardLoan[] = [];
  for (let r = headerIdx + 1; r < rows.length; r++) {
    const row = rows[r];
    const lid = g(row, 'loan_id');
    if (isBlank(lid) || normalize(lid) === 'nan') continue;
    const cvig = parseNumber(g(row, 'capVig')) || 0;
    const cven = parseNumber(g(row, 'capVen')) || 0;
    const ob = (idx.capVig !== undefined || idx.capVen !== undefined) ? cvig + cven : parseNumber(g(row, 'outstanding_balance'));
    const explicitDpd = parseNumber(g(row, 'days_overdue'));
    const dpd = explicitDpd !== null
      ? explicitDpd
      : cven > 0
        ? 91
        : cvig > 0
          ? 0
          : null;
    currencies.push(currencyCol !== undefined ? row[currencyCol] : null);
    std.push({
      loan_id: String(lid).trim(),
      client: isBlank(g(row, 'client')) ? null : String(g(row, 'client')).trim(),
      amount: parseNumber(g(row, 'amount')),
      outstanding_balance: ob === null ? null : Math.round(ob * 100) / 100,
      interest_rate: parseRate(g(row, 'interest_rate')),
      loan_status: normalizeStatus(g(row, 'loan_status'), dpd),
      start_date: parseDate(g(row, 'start_date')),
      end_date: parseDate(g(row, 'end_date')),
      loan_type: isBlank(g(row, 'loan_type')) ? null : String(g(row, 'loan_type')).trim(),
      days_overdue: dpd,
      currency: 'MXN',
      industry: isBlank(g(row, 'industry')) ? null : String(g(row, 'industry')).trim(),
      state: isBlank(g(row, 'state')) ? null : String(g(row, 'state')).trim(),
      file_date: fileDate,
      term_months: termFromValue(g(row, 'term_months'), (profile.columnMap.term_months || [])[0] || ''),
      ...overdueDetail(asObject(row), overdueCols, parseNumber, idx.capVen !== undefined ? cven : null, null),
    });
  }
  const fx = bannerFxRate(rows, headerIdx, normalize, parseNumber);
  const usd = convertUsdAmounts(std, currencies, fx, normalize);
  const amountNote = notes.find(n => n.target_term === 'amount');
  if (amountNote && usd.converted) amountNote.reasoning += ` · ${usd.converted} créditos en USD convertidos a MXN con el tipo de cambio del archivo (${fx})`;
  if (amountNote && usd.withoutRate) amountNote.reasoning += ` · ${usd.withoutRate} créditos en USD sin tipo de cambio en el archivo: monto sin dato`;
  return { std: usd.loans, notes };
}

function findSummaryHeader(row: any[], nextRows: any[][] = []): { kind: 'product' | 'state'; labelIdx: number; balanceIdx: number; pctIdx: number | null } | null {
  for (let labelIdx = 0; labelIdx < row.length; labelIdx += 1) {
    const label = normalize(row[labelIdx]);
    const kind: 'product' | 'state' | null =
      /^(producto|tipo de credito|tipo credito|tipo de cartera|segmento|modalidad)$/.test(label) ? 'product' :
      /^(estado|entidad|geografia|geografico|plaza|region)$/.test(label) ? 'state' :
      null;
    if (!kind) continue;

    let balanceIdx = -1;
    let pctIdx: number | null = null;
    for (let index = labelIdx + 1; index < Math.min(row.length, labelIdx + 6); index += 1) {
      const header = normalize(row[index]);
      if (balanceIdx === -1 && /^(saldo|saldo total|cartera|balance|monto)$/.test(header)) balanceIdx = index;
      if (/%|porcentaje|participacion|share/.test(header)) pctIdx = index;
    }
    if (balanceIdx === -1 && /^(producto|estado)$/.test(label)) {
      const numericCandidates = [];
      for (let index = labelIdx + 1; index < Math.min(row.length, labelIdx + 6); index += 1) {
        // dates, days, terms and rates are numbers too, but never the balance
        if (/(fecha|date|dias|plazo|tasa|rate|vencimiento|%|porcentaje|participacion)/.test(normalize(row[index]))) continue;
        const hits = nextRows
          .filter(next => normalize(next?.[labelIdx]) !== 'total')
          .filter(next => parseNumber(next?.[index]) !== null)
          .length;
        if (hits >= 2) numericCandidates.push(index);
      }
      if (numericCandidates.length === 1) balanceIdx = numericCandidates[0];
    }
    if (balanceIdx !== -1) return { kind, labelIdx, balanceIdx, pctIdx };
  }
  return null;
}

function bucketDpd(header: any): number | null {
  const label = normalize(header);
  if (label === '0') return 0;
  if (/^1 a 30$|^1 30$/.test(label)) return 15;
  if (/^31 a 60$|^31 60$/.test(label)) return 45;
  if (/^61 a (89|90)$|^61 (89|90)$/.test(label)) return 75;
  if (/^90 a 120$|^91 a 120$|^90 120$|^91 120$/.test(label)) return 91;
  if (/^121 a 150$|^121 150$/.test(label)) return 135;
  if (/^151 a 180$|^151 180$/.test(label)) return 165;
  if (/mas de 180|mayor a 180|> 180/.test(label)) return 181;
  return null;
}

function isStageSubtotal(name: string) {
  return /cartera de credito etapa|cartera de cr[eé]dito etapa/i.test(name);
}

function extractDpdBucketBreakdown(rows: any[][], fileName: string, fileDate: string | null): { std: StandardLoan[]; notes: MappingNote[]; summary?: LoanTapeImportSummary } {
  const cutoff = fileDate || fileDateISO(fileName);
  const scaleText = normalize(rows.slice(0, 20).flat().join(' '));
  const balanceScale = /cifras en miles|miles de pesos|miles pesos|000 pesos/.test(scaleText) ? 1000 : 1;

  for (let i = 0; i < Math.min(rows.length, 80); i += 1) {
    const header = rows[i] || [];
    const productIdx = header.findIndex(cell => normalize(cell) === 'producto');
    if (productIdx === -1) continue;

    const bucketCols = header
      .map((cell, index) => ({ index, dpd: bucketDpd(cell) }))
      .filter((item): item is { index: number; dpd: number } => item.dpd !== null);
    if (bucketCols.length < 2) continue;

    const totalIdx = header.findIndex((cell, index) => index > productIdx && normalize(cell) === 'total');
    const std: StandardLoan[] = [];
    const byProduct: LoanTapeSummaryBucket[] = [];

    for (let r = i + 1; r < rows.length; r += 1) {
      const row = rows[r] || [];
      const name = String(row[productIdx] ?? '').trim();
      const normalizedName = normalize(name);
      if (!name) break;
      if (normalizedName === 'total') break;
      if (isStageSubtotal(name)) continue;

      const totalRaw = totalIdx === -1 ? null : parseNumber(row[totalIdx]);
      const bucketBalances = bucketCols
        .map(col => ({ ...col, balance: parseNumber(row[col.index]) }))
        .filter((item): item is { index: number; dpd: number; balance: number } => item.balance !== null && item.balance > 0);
      const total = totalRaw !== null
        ? totalRaw
        : bucketBalances.reduce((sum, item) => sum + item.balance, 0);
      if (!total && !bucketBalances.length) continue;

      const scaledTotal = balanceScale > 1 && Math.abs(total) < 10000000 ? total * balanceScale : total;
      byProduct.push({ name, balance: scaledTotal, pct: null });

      for (const item of bucketBalances) {
        const scaledBalance = balanceScale > 1 && Math.abs(item.balance) < 10000000 ? item.balance * balanceScale : item.balance;
        std.push({
          loan_id: null,
          client: null,
          amount: null,
          outstanding_balance: Math.round(scaledBalance * 100) / 100,
          interest_rate: null,
          loan_status: statusFromDpd(item.dpd),
          start_date: null,
          end_date: null,
          loan_type: name,
          days_overdue: item.dpd,
          currency: 'MXN',
          industry: null,
          state: null,
          file_date: cutoff,
          source_granularity: 'product_summary',
          source_share: null,
        });
      }
    }

    if (!std.length) continue;
    return {
      std,
      notes: [
        { source_header: 'Producto', target_term: 'loan_type', confidence: 'high', reasoning: 'COFINE DPD bucket summary: product bucket' },
        { source_header: 'Días de Atraso buckets', target_term: 'days_overdue', confidence: 'high', reasoning: 'COFINE DPD bucket summary: aging bucket' },
        { source_header: 'Bucket balance', target_term: 'outstanding_balance', confidence: 'high', reasoning: 'COFINE DPD bucket summary: balance by aging bucket' },
      ],
      summary: { granularity: 'product_summary', by_product: byProduct },
    };
  }
  return { std: [], notes: [] };
}

function extractSummaryBreakdown(rows: any[][], fileName: string, fileDate: string | null): { std: StandardLoan[]; notes: MappingNote[]; summary?: LoanTapeImportSummary } {
  const byProduct: LoanTapeSummaryBucket[] = [];
  const byState: LoanTapeSummaryBucket[] = [];
  const notes: MappingNote[] = [];
  const cutoff = fileDate || fileDateISO(fileName);
  const scaleText = normalize(rows.slice(0, 20).flat().join(' '));
  const balanceScale = /cifras en miles|miles de pesos|miles pesos|000 pesos/.test(scaleText) ? 1000 : 1;
  const parseBlock = (headerIdx: number, header: { kind: 'product' | 'state'; labelIdx: number; balanceIdx: number; pctIdx: number | null }) => {
    for (let r = headerIdx + 1; r < rows.length; r++) {
      const row = rows[r] || [];
      const name = String(row[header.labelIdx] ?? '').trim();
      if (!name) break;
      if (normalize(name) === 'total') break;
      const balance = parseNumber(row[header.balanceIdx]);
      if (balance === null) continue;
      const scaledBalance = balanceScale > 1 && Math.abs(balance) < 10000000 ? balance * balanceScale : balance;
      const item = { name, balance: scaledBalance, pct: header.pctIdx === null ? null : parsePct(row[header.pctIdx]) };
      if (header.kind === 'product') byProduct.push(item);
      else byState.push(item);
    }
  };

  for (let i = 0; i < Math.min(rows.length, 80); i++) {
    const header = findSummaryHeader(rows[i] || [], rows.slice(i + 1, i + 8));
    if (header) parseBlock(i, header);
  }

  if (!byProduct.length && !byState.length) return { std: [], notes: [] };
  if (byProduct.length) {
    notes.push(
      { source_header: 'Producto', target_term: 'loan_type', confidence: 'high', reasoning: 'Summary breakdown: product bucket' },
      { source_header: 'Saldo', target_term: 'outstanding_balance', confidence: 'high', reasoning: 'Summary breakdown: balance by product' },
    );
  }
  const std = byProduct.map(item => ({
    loan_id: null,
    client: null,
    amount: null,
    outstanding_balance: Math.round(item.balance * 100) / 100,
    interest_rate: null,
    loan_status: null,
    start_date: null,
    end_date: null,
    loan_type: item.name,
    days_overdue: null,
    currency: 'MXN',
    industry: null,
    state: null,
    file_date: cutoff,
    source_granularity: 'product_summary' as const,
    source_share: item.pct,
  }));
  return {
    std,
    notes,
    summary: {
      granularity: 'product_summary',
      by_product: byProduct,
      by_state: byState.length ? byState : undefined,
    },
  };
}

// Generic fallback: re-key rows using a detected header row and run the synonym mapper.
function extractGeneric(rows: any[][], fileName: string, overrides: MappingOverrides = {}): { std: StandardLoan[]; notes: MappingNote[]; headerIdx: number; dpdValidation?: DpdValidation | null; header?: string[]; dataRows?: any[][]; aforoRows?: number } {
  // pick the first row (within 8) that looks like a header: mostly non-numeric text, ≥3 labels
  // Reports often start with a title or a banner of totals: take the row that names the MOST loan-tape fields, and fall back
  // to the first text-like row when none stands out.
  let headerIdx = -1;
  let bestScore = 1;
  for (let i = 0; i < Math.min(15, rows.length); i++) {
    const cells = rows[i].filter(c => !isBlank(c));
    const textish = cells.filter(c => typeof c === 'string' && parseNumber(c) === null).length;
    if (cells.length < 3 || textish < Math.ceil(cells.length * 0.6)) continue;
    const score = scoreHeaderRow(cells);
    if (score > bestScore) { bestScore = score; headerIdx = i; }
  }
  if (headerIdx === -1) {
    for (let i = 0; i < Math.min(8, rows.length); i++) {
      const cells = rows[i].filter(c => !isBlank(c));
      const textish = cells.filter(c => typeof c === 'string' && parseNumber(c) === null).length;
      if (cells.length >= 3 && textish >= Math.ceil(cells.length * 0.6)) { headerIdx = i; break; }
    }
  }
  if (headerIdx === -1) return { std: [], notes: [], headerIdx };
  const header = rows[headerIdx].map((c, i) => (isBlank(c) ? `col_${i}` : String(c)));
  const dataRows = rows.slice(headerIdx + 1)
    .filter(r => nonEmptyCells(r) > 0)
    .filter(r => {
      // totals, sub-totals and export footers ("Filtros aplicados: …") are not loans
      const first = normalize(r.find(c => !isBlank(c)));
      return !/^(total|totales|gran total|subtotal|suma|filtros aplicados)/.test(first);
    });
  // Regla de negocio (2026-12-07, Capital X dic-24): el cálculo de aforo/cesión que el cliente pone al pie de la lista
  // ("suma elegibles", "Aforo actual", "Aforo necesario", "Diferencia") no son créditos.
  const beforeAforo = dataRows.length;
  const loanRows = dataRows.filter(r => !isAforoRow(r));
  const aforoRows = beforeAforo - loanRows.length;
  // Regla de negocio (2026-12-07, Capital X 2023-2024): "Capital Vigente" + "Capital Atrasado" en columnas separadas son
  // el saldo; el atrasado es el capital exigible no pagado (igual que "Capital Vencido"). Sin esto solo se leía el vigente
  // y la cartera vencida quedaba en 0.
  const keys = [...header];
  const norms = header.map(h => normalize(h));
  const isCapVig = (n: string) => /capital.*vigente/.test(n) && !/interes/.test(n);
  const isCapVen = (n: string) => /capital.*(vencid|moros|mosor)/.test(n) && !/interes/.test(n);
  const analystBalance = Object.values(overrides).includes('outstanding_balance');
  if (!analystBalance && norms.some(isCapVig) && !norms.some(isCapVen)) {
    const i = norms.findIndex(n => /^capital (atrasad[oa]|en mora)$/.test(n) && !overrides[n]);
    if (i !== -1) keys[i] = `${header[i]} (vencido)`;
  }
  const objs = loanRows.map(r => Object.fromEntries(keys.map((h, i) => [h, r[i] ?? null])));
  const res = standardizeLoanTape(objs, fileName, overrides);
  return { std: res.standardized, notes: res.mappingReport, headerIdx, dpdValidation: res.dpdValidation, header, dataRows: loanRows, aforoRows };
}

const AFORO_LABEL = /^(suma (de )?elegibles?|total (de )?elegibles?|cartera elegible|aforo( actual| necesario| requerido| minimo| real)?|diferencia|faltante de aforo|excedente de aforo|reserva( de aforo| liquida| en efectivo)?)$/;
function isAforoRow(row: any[]) {
  const cells = row.filter(c => !isBlank(c));
  // Una nota suelta ("verdes - cesión 16 enero incluir dic24") en un renglón propio tampoco es un crédito.
  if (cells.length === 1 && typeof cells[0] === 'string' && parseNumber(cells[0]) === null) return true;
  return cells.length <= 4 && row.some(c => typeof c === 'string' && AFORO_LABEL.test(normalize(c)));
}

// Regla de negocio (2026-12-07): un crédito sin saldo o con estatus de terminado ya no es cartera viva.
//   · "Terminado"/"Terminada" (Factor Cargo: facturas cobradas) = liquidado.
//   · Saldo exactamente 0 (CAPEM 2023-2025: renglones PAGADO con capital vigente y vencido en 0) = liquidado.
// Sin esto se contaban como créditos vivos (CAPEM may-24: 1,793 "créditos" con 404 vivos; Factor Cargo: el monto de
// las facturas ya cobradas inflaba la cartera hasta 10x).
const TERMINATED_STATUS = /^terminad[oa]s?$/;
function markLiquidated(rows: StandardLoan[]) {
  let terminated = 0, zeroBalance = 0;
  const std = rows.map(r => {
    if (r.source_granularity && r.source_granularity !== 'loan') return r;
    const status = normalize(r.loan_status);
    if (TERMINATED_STATUS.test(status)) {
      // La factura/crédito ya se cobró: su saldo es 0. Si la única cifra era el monto original, se conserva como monto.
      terminated += 1;
      return { ...r, loan_status: 'liquidado', amount: r.amount ?? r.outstanding_balance, outstanding_balance: 0 };
    }
    if (typeof r.outstanding_balance === 'number' && Math.abs(r.outstanding_balance) < 0.005 && activeRows([r]).length) {
      zeroBalance += 1; return { ...r, loan_status: 'liquidado' };
    }
    return r;
  });
  return { std, terminated, zeroBalance };
}

// Formato "matriz mensual" de arrendadoras (Althea Lease, 6K): una hoja por contrato con ID, disposición, plazo (MESES),
// MESES PAGADOS y una columna de saldo de capital POR MES (fin de mes). Reglas de negocio (2026-10-21, Altea):
//   · saldo = la columna del mes de corte (la fecha de corte viene en una celda arriba del encabezado);
//   · mora: si "ATRASOS" trae días se usa (reportado); si no, se deriva de la fecha de la primera renta NO pagada
//     (disposición + (pagados + 1) meses) contra el corte — 0 si va al corriente (dpd_source 'derived');
//   · vencimiento = disposición + plazo; plazo queda en term_months;
//   · renglones de plantilla (#ERROR!, sin ID numérico) no son contratos.
const isSerialDate = (v: any) => typeof v === 'number' && v > 30000 && v < 70000;
function addMonthsISO(iso: string, months: number): string {
  const [y, m, d] = iso.split('-').map(Number);
  const t = new Date(Date.UTC(y, m - 1 + months, 1));
  const last = new Date(Date.UTC(t.getUTCFullYear(), t.getUTCMonth() + 1, 0)).getUTCDate();
  return `${t.getUTCFullYear()}-${String(t.getUTCMonth() + 1).padStart(2, '0')}-${String(Math.min(d, last)).padStart(2, '0')}`;
}
export function extractMonthlyBalanceMatrix(rows: any[][], fallbackCutoff: string | null): { std: StandardLoan[]; notes: MappingNote[]; cutoff: string | null } | null {
  for (let hi = 0; hi < Math.min(12, rows.length); hi++) {
    const header = (rows[hi] || []).map(c => normalize(c));
    const col = (re: RegExp) => header.findIndex(h => re.test(h));
    const idCol = col(/^(id credito|id contrato|no contrato|contrato)$/);
    const paidCol = col(/^meses pagados$/);
    const termCol = col(/^(meses|plazo)$/);
    const startCol = col(/^fecha de disposicion$/);
    const dateCols = (rows[hi] || []).map((c, i) => (isSerialDate(c) ? i : -1)).filter(i => i >= 0);
    if (idCol < 0 || paidCol < 0 || termCol < 0 || startCol < 0 || dateCols.length < 12) continue;
    let cutoff: string | null = null;
    // la celda de corte está arriba de las columnas descriptivas, a la izquierda de la matriz de meses
    for (const r of rows.slice(0, hi)) { const i = (r || []).findIndex((c, j) => j < dateCols[0] && isSerialDate(c)); if (i >= 0 && !cutoff) cutoff = parseDate(r[i]); }
    cutoff = cutoff || fallbackCutoff;
    if (!cutoff) return null;
    const balCol = dateCols.find(i => parseDate(rows[hi][i])?.slice(0, 7) === cutoff!.slice(0, 7));
    if (balCol === undefined) return null;
    const pick = (re: RegExp) => { const i = col(re); return i >= 0 ? i : null; };
    const clientCol = pick(/^cliente$/), rateCol = pick(/^(tir|tasa)$/), statusCol = pick(/^estatus$/), arrearsCol = pick(/^atrasos$/);
    const amountCol = pick(/^(valor factura sin iva|capital inicial)$/), productCol = pick(/^producto$/), assetCol = pick(/^activos$/);
    const rentCol = pick(/^renta sin iva$/), sectorCol = pick(/^sector economico$/);
    const std: StandardLoan[] = [];
    for (const r of rows.slice(hi + 1)) {
      const id = r?.[idCol];
      if (id === null || id === undefined || !/^\d+(\.\d+)?$/.test(String(id).trim()) || Number(id) === 0) continue;
      const start = parseDate(r[startCol]);
      const term = parseNumber(r[termCol]);
      const paid = parseNumber(r[paidCol]) ?? 0;
      const balance = parseNumber(r[balCol]) ?? 0;
      const status = statusCol !== null ? String(r[statusCol] ?? '').trim() || null : null;
      const reported = arrearsCol !== null ? parseNumber(r[arrearsCol]) : null;
      let dpd: number | null = null; let source: 'reported' | 'derived' | null = null;
      if (reported !== null) { dpd = Math.max(0, reported); source = 'reported'; }
      else if (start) {
        const firstUnpaid = addMonthsISO(start, paid + 1);
        const days = Math.round((Date.parse(cutoff) - Date.parse(firstUnpaid)) / 86400000);
        dpd = Math.max(0, days); source = 'derived';
      }
      std.push({
        loan_id: String(id).replace(/\.0+$/, ''), client: clientCol !== null ? String(r[clientCol] ?? '').trim() || null : null,
        amount: amountCol !== null ? parseNumber(r[amountCol]) : null, outstanding_balance: balance,
        interest_rate: rateCol !== null ? parseRate(r[rateCol]) : null,
        loan_status: balance > 0.5 ? (status || 'VIGENTE') : 'liquidado',
        start_date: start, end_date: start && term ? addMonthsISO(start, term) : null,
        loan_type: (productCol !== null && String(r[productCol] ?? '').trim()) || 'Arrendamiento',
        days_overdue: balance > 0.5 ? dpd : null, dpd_source: balance > 0.5 ? source : null,
        installment: rentCol !== null ? parseNumber(r[rentCol]) : null,
        currency: 'MXN', industry: sectorCol !== null ? String(r[sectorCol] ?? '').trim() || null : null,
        purpose: assetCol !== null ? String(r[assetCol] ?? '').trim() || null : null,
        state: null, file_date: cutoff, term_months: term,
      });
    }
    if (!std.length) return null;
    const h = (i: number | null) => (i === null ? '' : String(rows[hi][i]));
    const notes: MappingNote[] = [
      { source_header: h(idCol), target_term: 'loan_id', confidence: 'high', reasoning: 'Matriz mensual: ID del contrato' },
      { source_header: `Saldo de capital ${cutoff.slice(0, 7)}`, target_term: 'outstanding_balance', confidence: 'high', reasoning: 'Matriz mensual: columna del mes de corte' },
      { source_header: arrearsCol !== null && std.some(s => s.dpd_source === 'reported') ? h(arrearsCol) : `${h(startCol)} + ${h(paidCol)}`, target_term: 'days_overdue', confidence: 'high', reasoning: 'Días desde la primera renta no pagada (disposición + meses pagados)' },
      { source_header: `${h(startCol)} + ${h(termCol)}`, target_term: 'end_date', confidence: 'high', reasoning: 'Vencimiento = disposición + plazo' },
      { source_header: h(startCol), target_term: 'start_date', confidence: 'high', reasoning: 'Matriz mensual' },
      ...(clientCol !== null ? [{ source_header: h(clientCol), target_term: 'client' as const, confidence: 'high' as const, reasoning: 'Matriz mensual' }] : []),
      ...(rateCol !== null ? [{ source_header: h(rateCol), target_term: 'interest_rate' as const, confidence: 'high' as const, reasoning: 'Matriz mensual' }] : []),
      ...(amountCol !== null ? [{ source_header: h(amountCol), target_term: 'amount' as const, confidence: 'high' as const, reasoning: 'Matriz mensual' }] : []),
    ];
    return { std, notes, cutoff };
  }
  return null;
}

// El saldo vivo puede rebasar lo financiado por intereses capitalizados o reestructuras chicas; más de 5% ya no es capital.
const BALANCE_OVER_AMOUNT_TOLERANCE = 1.05;

function isReferenceSheet(sheetName: string) {
  return /(diccionario|catalogo|cat[aá]logo|industrias|sectores|estados)/i.test(sheetName);
}

// Registro de cobranza (CAPEM jul-26, "Hoja1"): un renglón por pago recibido, con fecha de aplicación, concepto de pago y el
// desglose capital / intereses / total. Su "Capital" es lo cobrado, no saldo. Si la hoja trae saldo o días de atraso, no es esto.
function isPaymentLedger(rows: any[][]): boolean {
  return rows.slice(0, 8).some(row => {
    const h = (row || []).map(c => normalize(c)).filter(Boolean);
    const has = (re: RegExp) => h.some(c => re.test(c));
    return has(/^fecha (de )?(aplicacion|pago|cobro)$/) && has(/^(concepto|forma|metodo) de pago$/)
      && has(/^capital( pagado)?$/) && has(/^interes(es)?( pagados?)?$/) && has(/^total( pagado)?$/)
      && !has(/saldo|insoluto|vigente|vencid|atraso|mora$|vencimiento/);
  });
}

// A workbook may carry the loan list plus dashboards, pivots and projections that are ALSO read as tables. Importing them all
// piles summary rows on top of the loans (and double counts balances), so keep the loan-level sheets and say what was ignored.
function selectGenericSheets(cands: Array<{ name: string; std: StandardLoan[]; notes: MappingNote[] }>) {
  if (cands.length <= 1) return { keep: cands, messages: [] as string[] };
  const fieldsOf = (c: { notes: MappingNote[] }) => new Set(c.notes.map(n => n.target_term));
  const isCore = (c: { notes: MappingNote[] }) => { const f = fieldsOf(c); return f.has('outstanding_balance') && (f.has('loan_id') || f.has('client')); };
  const bySize = [...cands].sort((a, b) => b.std.length - a.std.length);
  const core = bySize.filter(isCore);
  const keep: typeof cands = [];
  const seenBalances = new Set<number>();
  const balancesOf = (c: { std: StandardLoan[] }) => c.std.map(r => Math.round((r.outstanding_balance || 0) * 100)).filter(v => v > 0);
  for (const c of core.length ? core : bySize.slice(0, 1)) {
    const bals = balancesOf(c);
    const overlap = bals.length ? bals.filter(v => seenBalances.has(v)).length / bals.length : 0;
    if (keep.length && overlap >= 0.6) continue; // same loans again (projection / copy of the main sheet)
    keep.push(c); bals.forEach(v => seenBalances.add(v));
  }
  const dropped = cands.filter(c => !keep.includes(c)).map(c => c.name);
  return { keep, messages: dropped.length ? [`Se ignoraron hojas que no son la lista de créditos (resumen, pivote o duplicado): ${dropped.join(', ')}.`] : [] };
}

// Values that cannot be real (rate above 300%, 10+ years past due) mean the wrong column was mapped: drop them instead of
// letting them poison weighted rates and DPD buckets.
function sanitizeLoans(rows: StandardLoan[]) {
  let rateFixes = 0, dpdFixes = 0;
  const std = rows.map(r => {
    let next = r;
    if (typeof r.interest_rate === 'number' && (r.interest_rate > 3 || r.interest_rate < 0)) { next = { ...next, interest_rate: null }; rateFixes += 1; }
    if (typeof r.days_overdue === 'number' && (r.days_overdue > 3650 || r.days_overdue < 0)) { next = { ...next, days_overdue: null }; dpdFixes += 1; }
    return next;
  });
  return { std, rateFixes, dpdFixes };
}

// Regla de negocio (2026-12-07, iLeasing 2024 / Factor Cargo 250930): si la columna tomada como estatus trae números
// ("Condiciones de Pago" 30/45, plazos), no es estatus: se deja sin dato y la mora sale de los días.
function dropNumericStatus(rows: StandardLoan[]) {
  const withStatus = rows.filter(r => !isBlank(r.loan_status));
  const numeric = (v: any) => /^-?\d+([.,]\d+)?$/.test(String(v).trim());
  const count = withStatus.filter(r => numeric(r.loan_status)).length;
  if (!withStatus.length || count / withStatus.length < 0.5) return { std: rows, count: 0 };
  return { std: rows.map(r => (numeric(r.loan_status) ? { ...r, loan_status: null } : r)), count };
}

// Regla de negocio (2026-12-07, Capital X): una cartera en pesos con algunos créditos en dólares no se suma tal cual.
// Con tipo de cambio (FIX de Banxico al corte) se convierten saldo, monto, exigible y renta a MXN y se guarda el original;
// sin tipo de cambio se avisa. Si TODA la cartera está en dólares (Flieben LLC) se deja en su moneda.
export const isUsdCurrency = (c: any) => /\b(usd|dolar|dolares|dll|dlls|dollar|dollars)\b/.test(normalize(c));
export function convertForeignCurrency(rows: StandardLoan[], fxRates?: Record<string, number>) {
  const isLoan = (r: StandardLoan) => !r.source_granularity || r.source_granularity === 'loan';
  const loans = rows.filter(isLoan);
  const usdRows = loans.filter(r => isUsdCurrency(r.currency));
  if (!usdRows.length || usdRows.length === loans.length) return { std: rows, converted: 0, pending: 0, pendingBalance: 0, rate: null as number | null };
  const rate = fxRates?.USD && fxRates.USD > 0 ? fxRates.USD : null;
  if (!rate) return { std: rows, converted: 0, pending: usdRows.length, pendingBalance: usdRows.reduce((a, r) => a + (r.outstanding_balance || 0), 0), rate };
  const conv = (v: any) => (typeof v === 'number' ? Math.round(v * rate * 100) / 100 : v);
  const std = rows.map(r => (isLoan(r) && isUsdCurrency(r.currency)
    ? { ...r, outstanding_balance: conv(r.outstanding_balance), amount: conv(r.amount), overdue_amount: conv(r.overdue_amount), installment: conv(r.installment),
        ...(r.overdue_total !== undefined ? { overdue_total: conv(r.overdue_total) } : {}), ...(r.overdue_interest !== undefined ? { overdue_interest: conv(r.overdue_interest) } : {}), ...(r.overdue_penalty !== undefined ? { overdue_penalty: conv(r.overdue_penalty) } : {}),
        currency: 'MXN', source_currency: 'USD', source_outstanding_balance: r.outstanding_balance, fx_rate: rate }
    : r));
  return { std, converted: usdRows.length, pending: 0, pendingBalance: 0, rate };
}

/** Alinea a una sola fecha (la más reciente) las filas del mismo archivo cuyo corte cae en el mismo mes. Devuelve cuántas cambió. */
export function unifySameMonthCutoffs(rows: Array<{ file_date?: string | null }>, messages?: string[]): number {
  const latestByMonth = new Map<string, string>();
  for (const r of rows) {
    if (!r.file_date) continue;
    const m = r.file_date.slice(0, 7);
    if (!latestByMonth.has(m) || r.file_date > latestByMonth.get(m)!) latestByMonth.set(m, r.file_date);
  }
  let changed = 0;
  const from = new Set<string>();
  for (const r of rows) {
    const target = r.file_date ? latestByMonth.get(r.file_date.slice(0, 7)) : undefined;
    if (target && r.file_date !== target) { from.add(r.file_date!); r.file_date = target; changed++; }
  }
  if (changed && messages) messages.push(`Las hojas del archivo traían fechas de corte distintas del mismo mes (${[...from].sort().join(', ')}): ${changed} créditos se alinearon al ${[...new Set(latestByMonth.values())].sort().join(', ')} para que el archivo sea un solo corte.`);
  return changed;
}

export function importLoanTapeSheets(sheets: SheetInput[], fileName: string, opts: { previousCuts?: TapeCut[]; mappingOverrides?: MappingOverrides; fxRates?: Record<string, number> } = {}): ImportResult {
  const fileDate = fileDateISO(fileName);
  const prefersSummaryWorkflow = /cofine/.test(normalize(fileName)) && /desglose|antiguedad/.test(normalize(fileName));
  const allStd: StandardLoan[] = [];
  const allNotes: MappingNote[] = [];
  const reports: SheetReport[] = [];
  let summary: LoanTapeImportSummary | undefined;
  const genericCandidates: Array<{ name: string; std: StandardLoan[]; notes: MappingNote[]; dpdValidation?: DpdValidation | null; source?: SourceTable | null; aforoRows?: number }> = [];

  // Regla de negocio: cuando una hoja VISIBLE ya trae el tape en un formato conocido (SIAC, CAUDEX…), las ocultas son cortes
  // viejos o borradores que el cliente dejó en el libro (caso CAPEM ago-2026: 3 copias ocultas de oct-2025 inflaron la cartera
  // 2.5x). Si ninguna visible tiene formato conocido, la lista de créditos puede vivir en una oculta (Pretmex) y se lee.
  const hasVisibleData = sheets.some(s => !s.hidden && PROFILES.some(p => findHeaderRow(s.rows || [], p.headerProbe) !== -1));
  // Matriz mensual (Althea/6K): si una hoja visible la trae, ESA es la cartera y las demás hojas del libro (cobranza, pagos,
  // resúmenes) son vistas de los mismos contratos.
  for (const sheet of sheets.filter(s => !s.hidden && /saldo/i.test(s.name))) {
    const mm = extractMonthlyBalanceMatrix(sheet.rows || [], extractSheetCutoffDate(sheet.rows || [], sheet.name) || fileDate);
    if (!mm) continue;
    appendAll(allStd, mm.std); allNotes.push(...mm.notes);
    for (const other of sheets) {
      const dataRows = (other.rows || []).filter(r => nonEmptyCells(r) >= 2).length;
      reports.push(other === sheet
        ? { name: other.name, profile: 'MATRIZ_MENSUAL', dataRows, mappedRows: mm.std.length, status: 'ok' }
        : { name: other.name, profile: null, dataRows, mappedRows: 0, status: 'ignored' });
    }
    sheets = [];
    break;
  }
  const paymentSheets: string[] = [];
  for (const sheet of sheets) {
    const rows = sheet.rows || [];
    const sheetDate = extractSheetCutoffDate(rows, sheet.name) || fileDate;
    const dataRows = rows.filter(r => nonEmptyCells(r) >= 2).length;
    if (dataRows === 0) { reports.push({ name: sheet.name, profile: null, dataRows: 0, mappedRows: 0, status: 'skipped-empty' }); continue; }
    if (sheet.hidden && hasVisibleData) { reports.push({ name: sheet.name, profile: null, dataRows, mappedRows: 0, status: 'skipped-hidden' }); continue; }
    if (isReferenceSheet(sheet.name)) { reports.push({ name: sheet.name, profile: 'REFERENCE', dataRows, mappedRows: 0, status: 'skipped-empty' }); continue; }

    // try known profiles
    let matched: { profile: SheetProfile; headerIdx: number } | null = null;
    for (const p of PROFILES) {
      const hi = findHeaderRow(rows, p.headerProbe);
      if (hi !== -1) { matched = { profile: p, headerIdx: hi }; break; }
    }

    if (matched) {
      const { std, notes } = extractWithProfile(rows, matched.headerIdx, matched.profile, sheetDate);
      appendAll(allStd, std); allNotes.push(...notes);
      reports.push({ name: sheet.name, profile: matched.profile.name, dataRows, mappedRows: std.length, status: std.length > 0 ? 'ok' : 'unmapped' });
      continue;
    }

    if (hasVisibleData && isPaymentLedger(rows)) {
      paymentSheets.push(sheet.name);
      reports.push({ name: sheet.name, profile: null, dataRows, mappedRows: 0, status: 'ignored' });
      continue;
    }

    // Producto/Estado también aparecen en tablas de créditos: reconocer el detalle antes que un resumen.
    const gen = extractGeneric(rows, fileName, opts.mappingOverrides || {});
    const mappedFields = new Set(gen.notes.map(note => note.target_term));
    const hasDetailIdentity = mappedFields.has('loan_id') && (mappedFields.has('client') || mappedFields.has('outstanding_balance') || mappedFields.has('amount'))
      || mappedFields.has('client') && (mappedFields.has('outstanding_balance') || mappedFields.has('amount'))
        && (['start_date', 'end_date', 'interest_rate', 'days_overdue', 'term_months', 'loan_status'] as const).some(field => mappedFields.has(field));
    if (gen.std.length && hasDetailIdentity) {
      const withDate = gen.std.map(row => ({ ...row, file_date: row.file_date || sheetDate }));
      genericCandidates.push({ name: sheet.name, std: withDate, notes: gen.notes, dpdValidation: gen.dpdValidation, source: gen.header && gen.dataRows ? buildSourceTable(sheet.name, gen.header, gen.dataRows) : null, aforoRows: gen.aforoRows });
      reports.push({ name: sheet.name, profile: 'GENERIC', dataRows, mappedRows: gen.std.length, status: 'fallback' });
      continue;
    }

    const bucketResult = extractDpdBucketBreakdown(rows, fileName, sheetDate);
    if (bucketResult.std.length > 0) {
      appendAll(allStd, bucketResult.std); allNotes.push(...bucketResult.notes);
      summary = bucketResult.summary;
      reports.push({ name: sheet.name, profile: 'COFINE_DPD_BUCKET_SUMMARY', dataRows, mappedRows: bucketResult.std.length, status: 'fallback' });
      continue;
    }

    const summaryResult = extractSummaryBreakdown(rows, fileName, sheetDate);
    if (summaryResult.std.length > 0) {
      const hasBucketRows = allStd.some(row => row.source_granularity === 'product_summary' && row.days_overdue !== null);
      const rowsToAdd = hasBucketRows
        ? summaryResult.std.filter(row => !allStd.some(existing => normalize(existing.loan_type) === normalize(row.loan_type)))
        : summaryResult.std;
      appendAll(allStd, rowsToAdd);
      allNotes.push(...summaryResult.notes);
      summary = summaryResult.summary;
      reports.push({ name: sheet.name, profile: hasBucketRows ? 'COFINE_PRODUCT_SUMMARY_CONTEXT' : 'COFINE_PRODUCT_SUMMARY', dataRows, mappedRows: rowsToAdd.length, status: 'fallback' });
      continue;
    }

    if (prefersSummaryWorkflow && /(bucket|venc|antiguedad|cartera)/.test(normalize(sheet.name))) {
      reports.push({ name: sheet.name, profile: 'COFINE_SUMMARY_CONTEXT', dataRows, mappedRows: 0, status: 'fallback' });
      continue;
    }

    // Mapeo genérico parcial cuando no se identificó una tabla resumen.
    if (gen.std.length > 0) {
      const withDate = gen.std.map(s => ({ ...s, file_date: s.file_date || sheetDate }));
      genericCandidates.push({ name: sheet.name, std: withDate, notes: gen.notes, dpdValidation: gen.dpdValidation, source: gen.header && gen.dataRows ? buildSourceTable(sheet.name, gen.header, gen.dataRows) : null, aforoRows: gen.aforoRows });
      reports.push({ name: sheet.name, profile: 'GENERIC', dataRows, mappedRows: gen.std.length, status: 'fallback' });
    } else {
      reports.push({ name: sheet.name, profile: null, dataRows, mappedRows: 0, status: 'unmapped' });
    }
  }

  const kept = selectGenericSheets(genericCandidates);
  for (const c of genericCandidates) {
    if (kept.keep.includes(c)) { appendAll(allStd, c.std); allNotes.push(...c.notes); continue; }
    const rep = reports.find(r => r.name === c.name && r.status === 'fallback');
    if (rep) { rep.status = 'ignored'; rep.mappedRows = 0; }
  }
  // El resumen y sus créditos son la misma cartera a distinta granularidad; nunca se suman entre sí.
  const detailedRows = allStd.filter(row => !row.source_granularity || row.source_granularity === 'loan');
  const aggregateRows = allStd.filter(row => row.source_granularity && row.source_granularity !== 'loan');
  let summaryContextMessage = '';
  if (detailedRows.length && aggregateRows.length) {
    const detailBalance = detailedRows.reduce((sum, row) => sum + (row.outstanding_balance || 0), 0);
    const declaredBalance = summary?.by_product?.reduce((sum, item) => sum + item.balance, 0) ?? aggregateRows.reduce((sum, row) => sum + (row.outstanding_balance || 0), 0);
    summaryContextMessage = Math.abs(detailBalance - declaredBalance) > 1
      ? `⚠ El detalle suma $${detailBalance.toLocaleString('es-MX')} y el resumen declara $${declaredBalance.toLocaleString('es-MX')}. Se usa el detalle sin sumar el resumen; revisa si faltan créditos.`
      : 'Se usa el detalle de créditos; el resumen de la misma cartera no se sumó nuevamente.';
    allStd.length = 0;
    appendAll(allStd, detailedRows);
    if (summary) summary = { ...summary, granularity: 'loan_level' };
  }

  const numericStatus = dropNumericStatus(allStd);
  const fx = convertForeignCurrency(numericStatus.std, opts.fxRates);
  const liquidated = summary?.granularity === 'product_summary' ? { std: fx.std, terminated: 0, zeroBalance: 0 } : markLiquidated(fx.std);
  const { std: cleanStd0, rateFixes, dpdFixes } = sanitizeLoans(liquidated.std);
  const cleanStd = completeTerms(cleanStd0);
  const identity = inferLoanIds(cleanStd);
  allStd.length = 0; appendAll(allStd, identity.rows);

  const profile = buildLoanTapeDataProfile(allStd, allNotes);
  const totalBalance = allStd.reduce((a, s) => a + (s.outstanding_balance || 0), 0);
  const unmappedSheetsWithData = reports.filter(r => r.status === 'unmapped').map(r => r.name);

  const messages: string[] = [];
  const okSheets = reports.filter(r => r.status === 'ok' || r.status === 'fallback');
  if (summary?.granularity === 'product_summary') {
    messages.push(`${okSheets.length} hoja(s) leída(s) (${okSheets.map(s => s.profile).join(', ') || '—'}) · ${allStd.length} rubros de resumen · $${totalBalance.toLocaleString('es-MX', { maximumFractionDigits: 0 })}`);
    messages.push('Archivo resumido por producto/estado: se analizan saldo, mezcla y geografía; crédito, cliente y mora no se inventan.');
  } else {
    messages.push(`${okSheets.length} hoja(s) leída(s) (${okSheets.map(s => s.profile).join(', ') || '—'}) · ${allStd.length} registros · $${totalBalance.toLocaleString('es-MX', { maximumFractionDigits: 0 })}`);
  }

  let severity: ImportReconciliation['severity'] = summaryContextMessage.startsWith('⚠') ? 'warning' : 'ok';
  if (summaryContextMessage) messages.push(summaryContextMessage);
  const hiddenSkipped = reports.filter(r => r.status === 'skipped-hidden').map(r => r.name);
  if (hiddenSkipped.length) messages.push(`Se ignoraron ${hiddenSkipped.length} hoja(s) oculta(s) del libro: ${hiddenSkipped.join(', ')}.`);
  if (kept.messages.length) messages.push(...kept.messages);
  if (paymentSheets.length) messages.push(`No se sumó a la cartera el registro de pagos recibidos: ${paymentSheets.join(', ')}.`);
  if (numericStatus.count) { if (severity === 'ok') severity = 'warning'; messages.push(`⚠ La columna tomada como estatus trae números en ${numericStatus.count} créditos (plazos o condiciones de pago, no estatus): se dejó sin dato.`); }
  if (fx.converted) messages.push(`${fx.converted} créditos en dólares convertidos a pesos con tipo de cambio ${fx.rate!.toFixed(4)} (FIX al corte); el saldo original en USD queda en el registro.`);
  if (fx.pending) { if (severity === 'ok') severity = 'warning'; messages.push(`⚠ ${fx.pending} créditos están en dólares (US$${Math.round(fx.pendingBalance).toLocaleString('es-MX')}) y se suman como pesos: falta el tipo de cambio del corte.`); }
  if (liquidated.terminated) messages.push(`${liquidated.terminated} registros con estatus "Terminado" se cuentan como liquidados (no son cartera viva).`);
  if (liquidated.zeroBalance) messages.push(`${liquidated.zeroBalance} registros con saldo 0 se cuentan como liquidados (no son cartera viva).`);
  const aforoDropped = genericCandidates.filter(c => kept.keep.includes(c)).reduce((a, c) => a + (c.aforoRows || 0), 0);
  if (aforoDropped) messages.push(`Se ignoraron ${aforoDropped} renglones del cálculo de aforo o notas sueltas (suma de elegibles, aforo actual/necesario, diferencia, reserva): no son créditos.`);
  if (identity.report.method === 'inferred') messages.push(`ID de crédito inferido: ${identity.report.note} (confianza ${identity.report.confidence}).`);

  // Regla de negocio: el DPD tiene que cuadrar con el bucket / estatus de cobranza que trae el propio archivo.
  for (const c of genericCandidates.filter(c => kept.keep.includes(c))) {
    const v = c.dpdValidation;
    if (!v) continue;
    const pctTxt = `${(Math.max(v.mismatchPct, v.mismatchBalancePct) * 100).toFixed(2)}%`;
    if (!v.ok && !v.strong) {
      if (severity === 'ok') severity = 'warning';
      messages.push(`⚠ Los días de atraso ("${v.dpdHeader}") no coinciden con el estatus "${v.evidenceHeader}" en ${v.mismatches} de ${v.compared} créditos (${pctTxt}). Puede ser la definición de estatus del cliente; confírmalo antes de usar la calidad de cartera.`);
    } else if (!v.ok) {
      severity = 'blocker';
      messages.push(`⛔ Los días de atraso ("${v.dpdHeader || 'sin columna'}") NO cuadran con "${v.evidenceHeader}" del mismo archivo: ${v.mismatches} de ${v.compared} créditos (${pctTxt}) caen fuera de su bucket. La calidad de cartera no es confiable; revisa qué columna trae los días de mora.`);
    } else if (v.switchedFrom !== undefined) {
      if (severity === 'ok') severity = 'warning';
      messages.push(`Días de atraso tomados de "${v.dpdHeader}" porque ${v.switchedFrom ? `"${v.switchedFrom}" no cuadraba` : 'ninguna columna se reconocía'} con "${v.evidenceHeader}" (validado en ${v.compared} créditos).`);
    } else {
      messages.push(`✓ Días de atraso validados contra "${v.evidenceHeader}" (${v.compared} créditos, ${pctTxt} fuera de bucket).`);
    }
  }

  // Regla de negocio: el conteo cuadra a la vista (registros = vivos + liquidados) y se desglosa por estatus del archivo.
  if (summary?.granularity !== 'product_summary') {
    const live = activeRows(allStd);
    const paid = allStd.length - live.length;
    if (paid > 0) {
      const liveSet = new Set(live);   // `live.includes` por renglón era O(n²): 17 s con 295k créditos
      const paidBal = allStd.filter(r => !liveSet.has(r)).reduce((a, r) => a + (r.outstanding_balance || 0), 0);
      messages.push(`${allStd.length} registros = ${live.length} créditos vivos + ${paid} liquidados (saldo $${paidBal.toLocaleString('es-MX', { maximumFractionDigits: 0 })}), que no cuentan en la cartera.`);
    }
    const byStatus = new Map<string, number>();
    allStd.forEach(r => { if (r.loan_status) byStatus.set(r.loan_status, (byStatus.get(r.loan_status) || 0) + 1); });
    if (byStatus.size > 1 && byStatus.size <= 12) {
      messages.push(`Estatus en el archivo: ${[...byStatus.entries()].sort((a, b) => b[1] - a[1]).map(([k, v]) => `${k} ${v}`).join(' · ')}.`);
    }
    const conflicts = statusDpdConflicts(live);
    if (conflicts.count) {
      if (severity === 'ok') severity = 'warning';
      messages.push(`⚠ ${conflicts.count} créditos con estatus de castigo/incobrable (${conflicts.statuses.join(', ')}) traen menos de 90 días de atraso ($${conflicts.balance.toLocaleString('es-MX', { maximumFractionDigits: 0 })}): se clasifican por días, como dice el archivo. Confirma con el cliente si deben ir a vencida.`);
    }
  }

  // Regla de negocio (2026-12-11): un archivo es UN corte. Si sus hojas traen fechas distintas del mismo mes (APEM oct-26: SIAC
  // al 30 —último día hábil— y CAUDEX al 31), la app mostraba dos "octubres". Todas se alinean a la fecha más reciente del mes.
  unifySameMonthCutoffs(allStd, messages);
  // Regla de negocio: la fecha de corte no puede ser anterior a las originaciones.
  const cutoffs = [...new Set(allStd.map(r => r.file_date).filter(Boolean))] as string[];
  const latestCut = cutoffs.sort().at(-1);
  if (latestCut) {
    const after = allStd.filter(r => r.start_date && r.start_date > latestCut);
    if (after.length) {
      if (severity === 'ok') severity = 'warning';
      messages.push(`⚠ ${after.length} créditos se originaron después de la fecha de corte (${latestCut}): la fecha de corte probablemente está mal.`);
    }
  }
  // Con dólares sin convertir el total mezcla monedas: no se compara.
  const change = opts.previousCuts?.length && !fx.pending ? balanceChange(fileName, allStd, opts.previousCuts) : null;
  const nameCut = fileDate;
  if (nameCut && latestCut && nameCut.slice(0, 7) !== latestCut.slice(0, 7)) {
    if (severity === 'ok') severity = 'warning';
    messages.push(`⚠ El nombre del archivo indica ${nameCut.slice(0, 7)} pero la fecha de corte dentro del archivo es ${latestCut}: se usa la del archivo.`);
  }
  // Regla de negocio (2026-10-22): el saldo insoluto no puede superar lo financiado. Si la cartera viva debe más de lo que se
  // prestó, la columna de saldo trae intereses/rentas futuras (caso Red Girasol sep-26: "Saldo insoluto (CM)" $501.8M vs
  // $329M financiados). Se compara solo en créditos que traen ambos datos.
  if (summary?.granularity !== 'product_summary') {
    const both = activeRows(allStd).filter(r => (r.amount || 0) > 0 && (r.outstanding_balance || 0) > 0);
    const bal = both.reduce((a, r) => a + (r.outstanding_balance || 0), 0);
    const amt = both.reduce((a, r) => a + (r.amount || 0), 0);
    if (both.length >= 5 && amt > 0 && bal > amt * BALANCE_OVER_AMOUNT_TOLERANCE) {
      if (severity === 'ok') severity = 'warning';
      const over = both.filter(r => (r.outstanding_balance || 0) > (r.amount || 0) * BALANCE_OVER_AMOUNT_TOLERANCE).length;
      const balNote = allNotes.find(n => n.target_term === 'outstanding_balance')?.source_header;
      messages.push(`⚠ El saldo ($${Math.round(bal).toLocaleString('es-MX')}) supera lo financiado ($${Math.round(amt).toLocaleString('es-MX')}) en ${(((bal / amt) - 1) * 100).toFixed(2)}%; ${over} de ${both.length} créditos deben más de lo que se les prestó. La columna de saldo${balNote ? ` ("${balNote}")` : ''} probablemente incluye intereses o rentas futuras: confirma que sea solo capital.`);
    }
  }
  const proxyDpd = allStd.filter(r => r.dpd_source === 'proxy');
  if (proxyDpd.length) {
    const bal = proxyDpd.reduce((a, r) => a + (r.outstanding_balance || 0), 0);
    messages.push(`${proxyDpd.length} créditos ($${bal.toLocaleString('es-MX', { maximumFractionDigits: 0 })}) traen monto en mora sin días de atraso ni fecha que los derive: se clasifican como atrasada (${DPD_PROXY_DAYS} días, mínimo), no como vencida.`);
  }
  // Una columna "Sector" que repite el tipo de crédito (COFINE ago-26: "C SIMPLE" en ambas) no es sector: se deja sin dato.
  const withBoth = allStd.filter(r => r.industry && r.loan_type);
  if (withBoth.length >= 10 && withBoth.filter(r => normalize(r.industry) === normalize(r.loan_type)).length / withBoth.length >= 0.9) {
    const header = allNotes.find(n => n.target_term === 'industry')?.source_header;
    allStd.forEach(r => { r.industry = null; });
    if (severity === 'ok') severity = 'warning';
    messages.push(`⚠ La columna de sector${header ? ` ("${header}")` : ''} repite el tipo de crédito: se dejó sin dato. Pide al cliente el sector real de cada crédito.`);
  }
  if (rateFixes) { if (severity === 'ok') severity = 'warning'; messages.push(`⚠ ${rateFixes} créditos traían una tasa inverosímil (>300%): se dejó sin dato. Revisa que la columna de tasa sea la correcta.`); }
  if (dpdFixes) { if (severity === 'ok') severity = 'warning'; messages.push(`⚠ ${dpdFixes} créditos traían días de atraso inverosímiles (>3,650): se dejó sin dato. Revisa que la columna de mora sea la correcta.`); }
  if (allStd.length && summary?.granularity !== 'product_summary' && totalBalance <= 0) {
    severity = 'blocker';
    messages.push('⚠ No se encontró una columna de saldo: el saldo total es $0. Sin saldo no se puede analizar la cartera; revisa los encabezados del archivo.');
  } else if (unmappedSheetsWithData.length) {
    severity = 'blocker';
    messages.push(`⚠ Hoja(s) con datos que NO se pudieron leer: ${unmappedSheetsWithData.join(', ')}. Puede faltar cartera en el total.`);
  } else {
    const changeMessage = balanceChangeMessage(change);
    if (changeMessage) {
      if (severity === 'ok') severity = 'warning';
      messages.push(changeMessage);
    }
    if (profile.unmappedCriticalFields.length) {
      severity = severity === 'ok' ? 'warning' : severity;
      messages.push(`Campos sin mapear que limitan módulos específicos: ${profile.unmappedCriticalFields.join(', ')}.`);
    }
    if (allStd.length && profile.validationCount > allStd.length * 0.5) {
      severity = severity === 'ok' ? 'warning' : severity;
      messages.push(`⚠ ${profile.validationCount} incidencias de validación en ${allStd.length} créditos.`);
    }
  }

  return {
    standardized: allStd,
    mappingReport: allNotes,
    reconciliation: {
      sheets: reports,
      unmappedSheetsWithData,
      totalRows: allStd.length,
      totalBalance,
      momDeltaPct: change?.deltaPct ?? null,
      validationCount: profile.validationCount,
      duplicateCount: profile.duplicateCount,
      unmappedCriticalFields: profile.unmappedCriticalFields,
      severity,
      messages,
    },
    summary,
    sourceTables: genericCandidates.filter(c => kept.keep.includes(c) && c.source).map(c => c.source as SourceTable),
  };
}

// Re-procesa un tape ya guardado a partir de sus columnas originales (`_source`) con el mapeo corregido por el
// analista: mismo pipeline y mismas validaciones que una carga nueva, sin volver a subir el archivo.
export function reimportFromSource(tape: { fileName: string; extractedData: any }, mappingOverrides: MappingOverrides): ImportResult | null {
  const tables: SourceTable[] = Array.isArray(tape.extractedData?._source) ? tape.extractedData._source : [];
  if (!tables.length) return null;
  const sheets = tables.map(t => ({ name: t.sheet, rows: [t.headers, ...t.rows] }));
  return importLoanTapeSheets(sheets, tape.fileName, { mappingOverrides });
}

// Tape ya importado (sin tipo de cambio) con créditos en USD dentro de una cartera en pesos: aplica el FIX y deja
// _import cuadrado (saldo total y mensajes). Lo usa la app al guardar (src/db, FIX de Banxico vía /api/banxico).
export function needsUsdConversion(extractedData: any): string | null {
  const rows: StandardLoan[] = Array.isArray(extractedData?._standardized) ? extractedData._standardized : [];
  const loans = rows.filter(r => !r.source_granularity || r.source_granularity === 'loan');
  const usd = loans.filter(r => isUsdCurrency(r.currency) && !(r as any).source_currency);
  if (!usd.length || usd.length === loans.length) return null;
  return [...new Set(rows.map(r => r.file_date).filter(Boolean))].sort().at(-1) as string || null;
}

export function applyUsdConversion(extractedData: any, rate: number, rateDate: string): any {
  const fx = convertForeignCurrency(extractedData._standardized, { USD: rate });
  if (!fx.converted) return extractedData;
  const total = fx.std.reduce((a, r) => a + (r.outstanding_balance || 0), 0);
  const imp = extractedData._import;
  const messages = (imp?.messages || []).filter((m: string) => !/están en dólares/.test(m));
  messages.push(`${fx.converted} créditos en dólares convertidos a pesos con tipo de cambio FIX ${rate.toFixed(4)} del ${rateDate}; el saldo original en USD queda en el registro.`);
  return { ...extractedData, _standardized: fx.std, _import: imp ? { ...imp, totalBalance: total, messages } : imp };
}
