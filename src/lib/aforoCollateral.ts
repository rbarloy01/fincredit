import type { StandardLoan } from './loanTapeAnalytics';

export interface CededFile {
  fileName: string;
  rows: StandardLoan[];
  messages: string[];
}

// Se conserva el detalle por archivo; una coincidencia repetida exige corregir la fuente, no sumar saldos.
export function mergeCededFiles(files: CededFile[], cutoff: string) {
  const rows: StandardLoan[] = [];
  const errors: string[] = [];
  const seen = new Map<string, string>();
  for (const file of files) {
    if (file.rows.some(r => r.file_date && cutoff && r.file_date !== cutoff)) {
      errors.push(`«${file.fileName}» contiene créditos de otro corte. Selecciona archivos de ${cutoff}.`);
    }
    for (const row of file.rows) {
      const key = row.loan_id?.trim().toLocaleUpperCase('es-MX');
      if (key && seen.has(key)) {
        errors.push(`El crédito ${row.loan_id} se repite en «${seen.get(key)}» y «${file.fileName}». Corrige el duplicado antes de guardar.`);
        continue;
      }
      if (key) seen.set(key, file.fileName);
      rows.push(row);
    }
  }
  return { rows, errors: [...new Set(errors)] };
}
