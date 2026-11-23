import type { FinancialStatement_DB } from '../db';

// Conserva la suma de filas del mismo concepto y tipo; una cuenta ausente sigue siendo null al consultar.
export function indexFinancialStatementValues(statements: FinancialStatement_DB[]) {
  const index = new Map<FinancialStatement_DB, Map<string, number>>();
  for (const statement of statements) {
    const values = new Map<string, number>();
    for (const item of statement.rawLineItems) {
      const key = `${item.statementType || 'otro'}||${item.name}`;
      values.set(key, (values.get(key) ?? 0) + (Number(item.value) || 0));
    }
    index.set(statement, values);
  }
  return index;
}
