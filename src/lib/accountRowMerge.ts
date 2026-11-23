type AccountRow = { name: string; value: number; statementType?: string };
export type AccountMergeSnapshot<T> = { before: T[]; after: T[]; removed: T[]; merged: T };
const key = (row: AccountRow) => `${row.statementType || 'otro'}||${row.name}`;
const equal = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

export function mergeAccountRows<T extends AccountRow>(rows: T[], selected: Set<string>, name: string, statementType: string): AccountMergeSnapshot<T> | null {
  const removed = rows.filter(row => selected.has(key(row)));
  if (!removed.length) return null;
  const rest = rows.filter(row => !selected.has(key(row)));
  if (rest.some(row => key(row) === `${statementType}||${name}`)) {
    throw new Error('El nombre de destino ya existe. Incluye esa cuenta en la selección para fusionarla.');
  }
  const merged = { ...removed[0], name, statementType, value: removed.reduce((sum, row) => sum + row.value, 0) } as T;
  if (!Number.isFinite(merged.value)) throw new Error('Una cuenta contiene un importe inválido.');
  return { before: rows, after: [...rest, merged], removed, merged };
}

export function undoAccountMerge<T extends AccountRow>(current: T[], snapshot: AccountMergeSnapshot<T>): T[] {
  if (equal(current, snapshot.after)) return snapshot.before;
  const mergedRows = current.filter(row => key(row) === key(snapshot.merged));
  if (mergedRows.length !== 1 || !equal(mergedRows[0], snapshot.merged)) {
    throw new Error('La cuenta fusionada cambió después de la fusión. Se conservaron tus cambios.');
  }
  const rest = current.filter(row => key(row) !== key(snapshot.merged));
  const restoredKeys = new Set(snapshot.removed.map(key));
  if (rest.some(row => restoredKeys.has(key(row)))) {
    throw new Error('Una cuenta original fue creada de nuevo. Se conservaron tus cambios.');
  }
  return [...rest, ...snapshot.removed];
}
