// Los CSV de Excel pueden venir en UTF-8, UTF-16 con BOM o Windows-1252.
// Leerlos como bytes sin decodificar altera encabezados como «Días de atraso».
export function decodeLoanTapeCsv(bytes: Uint8Array): string {
  if (bytes[0] === 0xff && bytes[1] === 0xfe) return new TextDecoder('utf-16le').decode(bytes);
  if (bytes[0] === 0xfe && bytes[1] === 0xff) return new TextDecoder('utf-16be').decode(bytes);
  try { return new TextDecoder('utf-8', { fatal: true }).decode(bytes); }
  catch { return new TextDecoder('windows-1252').decode(bytes); }
}
