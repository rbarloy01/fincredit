// Excel files exported from accounting/ERP tools often declare a used range like A1:BP1048576 (formatting applied to whole
// columns). `sheet_to_json` walks every declared row, so a 35 KB file with 16 real rows takes ~45 s and freezes the tab.
// Trim the range to the last cell that actually holds a value before converting.

type CellMap = Record<string, any>;

export function trimSheetRange(XLSX: any, sheet: CellMap): void {
  const ref = sheet['!ref'];
  if (!ref) return;
  const declared = XLSX.utils.decode_range(ref);
  if (declared.e.r < 5000) return; // small ranges are cheap; leave them untouched
  // Hoja densa (archivos enormes, ver `readTabularWorkbook`): filas en un arreglo; el rango ya es el real.
  if (Array.isArray(sheet)) return;
  // A row is "data" only with 2+ filled cells: a formula copied down a whole column (e.g. Red Girasol's "Remanante",
  // filled to row 1,048,576) would otherwise keep a million one-cell rows alive and freeze the browser.
  let maxC = -1, minR = Infinity, minC = Infinity;
  const perRow = new Map<number, number>();
  for (const key of Object.keys(sheet)) {
    if (key.charCodeAt(0) === 33) continue; // '!ref', '!merges', …
    const cell = sheet[key];
    if (!cell || cell.v === undefined || cell.v === null || cell.v === '') continue;
    const { r, c } = XLSX.utils.decode_cell(key);
    perRow.set(r, (perRow.get(r) || 0) + 1);
    if (c > maxC) maxC = c;
    if (r < minR) minR = r; if (c < minC) minC = c;
  }
  let maxR = -1, anyR = -1;
  perRow.forEach((count, r) => { if (r > anyR) anyR = r; if (count >= 2 && r > maxR) maxR = r; });
  if (maxR < 0) maxR = anyR;
  if (maxR < 0) { sheet['!ref'] = 'A1'; return; }
  sheet['!ref'] = XLSX.utils.encode_range({ s: { r: Math.min(declared.s.r, minR), c: Math.min(declared.s.c, minC) }, e: { r: maxR, c: maxC } });
}

export function sheetToRows<T = any[]>(XLSX: any, sheet: CellMap, opts: Record<string, unknown> = {}): T[] {
  trimSheetRange(XLSX, sheet);
  return XLSX.utils.sheet_to_json(sheet, opts) as T[];
}

// Archivos de cientos de miles de renglones (VEXI dic-25: 295k × 33 = 9.7M celdas) revientan el modo normal de SheetJS
// ("Too many properties to enumerate": una propiedad por celda). Los CSV siempre y los Excel grandes se leen en modo
// denso (un arreglo por fila), que `sheet_to_json` entiende igual.
export const DENSE_READ_BYTES = 15 * 1024 * 1024;
export function readTabularWorkbook(XLSX: any, data: string | Uint8Array, isCsv: boolean): any {
  const dense = isCsv || (typeof data !== 'string' && data.byteLength > DENSE_READ_BYTES);
  return typeof data === 'string' ? XLSX.read(data, { type: 'string', dense }) : XLSX.read(data, { type: 'array', dense });
}
