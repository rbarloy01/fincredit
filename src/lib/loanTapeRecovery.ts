import { importLoanTapeSheets, type ImportResult } from './loanTapeImport';
import { type MappingOverrides } from './loanTapeAnalytics';
export { canAssessLoanTapeRisk } from './loanTapeAnalytics';
import { readTabularWorkbook, sheetToRows } from './sheetRows';
import { decodeLoanTapeCsv } from './loanTapeCsv';

export async function readLoanTapeOriginal(bytes: ArrayBuffer, fileName: string, mappingOverrides: MappingOverrides): Promise<ImportResult> {
  if (!/\.(xlsx?|csv)$/i.test(fileName)) throw new Error('La relectura del original requiere Excel o CSV.');
  const XLSX = await import('xlsx/xlsx.mjs');
  const isCsv = /\.csv$/i.test(fileName);
  const workbook = readTabularWorkbook(XLSX, isCsv ? decodeLoanTapeCsv(new Uint8Array(bytes)) : new Uint8Array(bytes), isCsv);
  return importLoanTapeSheets(workbook.SheetNames.map((name, index) => ({
    name,
    rows: sheetToRows<any[]>(XLSX, workbook.Sheets[name], { header: 1, blankrows: false, defval: null }),
    hidden: Boolean(workbook.Workbook?.Sheets?.[index]?.Hidden),
  })), fileName, { mappingOverrides });
}

function snapshot(data: any) {
  const { _readingHistory, ...previous } = Array.isArray(data) ? { rows: data } : data || {};
  return structuredClone(previous);
}

// Conserva la lectura anterior completa, sin duplicar ni reemplazar el archivo original ni el loan tape.
export function withRecoveredLoanTape(data: any, result: ImportResult, at: string) {
  return {
    ...(Array.isArray(data) ? { rows: data } : data || {}),
    rows: undefined, _analysis: undefined, _quality: undefined,
    _standardized: result.standardized, _mappingReport: result.mappingReport,
    _import: result.reconciliation, _summary: result.summary, _source: result.sourceTables,
    _unsupportedImport: false,
    _readingHistory: [...(data?._readingHistory || []), { at, reason: 'Relectura del archivo original', data: snapshot(data) }],
  };
}

export function restoreLoanTapeReading(data: any, at: string) {
  const history = data?._readingHistory || [];
  const previous = history.at(-1)?.data;
  if (!previous) throw new Error('No hay una lectura anterior para restaurar.');
  return { ...structuredClone(previous), _readingHistory: [...history, { at, reason: 'Restauración de lectura', data: snapshot(data) }] };
}

