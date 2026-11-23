import type { FinancialStatement_DB } from '../db/index';

// A period can contain separate balance / income / cash-flow documents. Each
// statement type is a complete version, never an amount to add to another upload.
export function consolidateStatementVersions(statements: FinancialStatement_DB[]): FinancialStatement_DB[] {
  const periods = new Map<string, FinancialStatement_DB[]>();
  for (const statement of statements) {
    const key = `${statement.clientId}|${statement.periodDate || statement.period}`;
    const rows = periods.get(key) || [];
    rows.push(statement);
    periods.set(key, rows);
  }
  return [...periods.values()].map(rows => {
    const newest = [...rows].sort((a, b) => (b.uploadDate || '').localeCompare(a.uploadDate || '') || b.id.localeCompare(a.id));
    const selected = new Map<string, FinancialStatement_DB>();
    for (const row of newest) {
      for (const item of row.rawLineItems) {
        const type = item.statementType || 'otro';
        if (!selected.has(type)) selected.set(type, row);
      }
    }
    const base = newest[0];
    const incomeMetrics = new Set(['revenue', 'cogs', 'operatingExpenses', 'ebitda', 'interestExpense', 'netIncome', 'interestIncome', 'feeIncome']);
    const balanceMetrics = new Set(['currentAssets', 'currentLiabilities', 'totalDebt', 'totalAssets', 'equity', 'loanPortfolio', 'pastDuePortfolio']);
    const mappedData = { ...base.mappedData };
    for (const metric of new Set(newest.flatMap(row => Object.keys(row.mappedData || {})))) {
      const source = incomeMetrics.has(metric) ? selected.get('estado_resultados') : balanceMetrics.has(metric) ? selected.get('balance_general') : base;
      const value = source?.mappedData?.[metric];
      if (value !== undefined) mappedData[metric] = value;
      else delete mappedData[metric];
    }
    const sources = [...new Set(selected.values())];
    return {
      ...base,
      rawLineItems: [...selected].flatMap(([type, row]) => row.rawLineItems.filter(item => (item.statementType || 'otro') === type).map(item => ({ ...item }))),
      mappedData,
      extraAccounts: [...(base.extraAccounts || [])],
      fileName: [...new Set(sources.map(row => row.fileName).filter(Boolean))].join(', ') || base.fileName,
    };
  });
}

// Importing a complete section replaces its preceding version, including renamed
// or removed accounts. Other statement types remain available.
export function replaceStatementTypes<T extends { statementType?: string }>(existing: T[], incoming: T[]): T[] {
  const types = new Set(incoming.map(item => item.statementType || 'otro'));
  return [...existing.filter(item => !types.has(item.statementType || 'otro')), ...incoming];
}
