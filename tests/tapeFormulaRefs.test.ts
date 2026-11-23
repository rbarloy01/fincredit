import assert from 'node:assert/strict';
import test from 'node:test';
import type { Covenant_DB, FinancialStatement_DB } from '../src/db/index';
import { evaluateCovenantForStatement, evaluateFormula, formulaLabel, getMetric } from '../src/lib/financialMetrics';
import type { StandardLoan } from '../src/lib/loanTapeAnalytics';
import { setTapePortfolioCache, tapeRefValue } from '../src/lib/tapePortfolioCache';
import { tapePortfolioPoints } from '../src/lib/tapePortfolio';

const loan = (id: string, client: string, balance: number, dpd: number | null, start = '2025-01-15', amount = balance, cutoff = '2026-09-30'): StandardLoan => ({
  loan_id: id, client, amount, outstanding_balance: balance, interest_rate: 0.3, loan_status: null, start_date: start, end_date: null,
  loan_type: null, days_overdue: dpd, currency: 'MXN', industry: null, state: null, file_date: cutoff,
});

const rows: StandardLoan[] = [
  loan('1', 'Acme', 500, 0),
  loan('2', 'Acme', 100, 15),
  loan('3', 'Beta', 200, 45),
  loan('4', 'Gamma', 100, 90),
  loan('5', 'Delta', 60, 120),
  loan('6', 'Epsilon', 40, 200, '2026-09-10', 50),
];

const stmt = (clientId: string, periodDate: string, extra: Partial<FinancialStatement_DB> = {}): FinancialStatement_DB => ({
  id: `${clientId}-${periodDate}`, clientId, period: periodDate, periodDate, fileName: '', mappedData: {}, rawLineItems: [
    { name: 'Total cartera de crédito', value: 999_999, statementType: 'balance_general', role: 'subtotal', parent: 'Total activo' },
    { name: 'Cartera de crédito etapa 3', value: 111_111, statementType: 'balance_general', role: 'detail', parent: 'Total cartera de crédito' },
  ], ...extra,
} as unknown as FinancialStatement_DB);

test('el corte del tape guarda rangos de atraso, concentración y originación', () => {
  const [p] = tapePortfolioPoints(rows, 'tape.xlsx');
  assert.equal(p.balance, 1000);
  assert.deepEqual(p.dpdBuckets, { dpd_0: 500, dpd_1_30: 100, dpd_31_60: 200, dpd_61_90: 100, dpd_91_180: 60, dpd_181_plus: 40 });
  assert.equal(p.top1, 600); // Acme suma sus dos créditos
  assert.equal(p.top10, 1000);
  assert.equal(p.originated, 50); // solo el crédito otorgado en sep-26, por su monto original
});

test('las referencias tape: salen del tape del corte y nunca del estado financiero', () => {
  setTapePortfolioCache('rg', Object.fromEntries(tapePortfolioPoints(rows, 'tape.xlsx').map(p => [p.cutoff, p])));
  const sep = stmt('rg', '2026-09-30');
  assert.equal(getMetric(sep, 'tape:vencida'), 100);
  assert.equal(getMetric(sep, 'tape:atrasada'), 300); // 31-90 según portfolioRules
  const atrasada = 'expr:["ref:tape:atrasada","/","ref:tape:balance"]';
  assert.equal(evaluateFormula(atrasada, sep), 0.3);
  assert.equal(evaluateFormula('expr:["(","ref:tape:dpd_31_60","+","ref:tape:dpd_61_90",")","/","ref:tape:balance"]', sep), 0.3);
  assert.equal(evaluateFormula('expr:["ref:tape:top1","/","ref:tape:balance"]', sep), 0.6);
  // Mes sin tape: sin dato, aunque el estado financiero sí traiga cartera.
  assert.equal(evaluateFormula(atrasada, stmt('rg', '2026-08-31')), null);
  const cov = { id: 'c', clientId: 'rg', name: 'Cartera atrasada', type: 'financial', formula: atrasada, operator: 'lte', threshold: '0.11', description: 'Unidad de medición: %', isCustom: true, createdAt: '' } as Covenant_DB;
  assert.equal(evaluateCovenantForStatement(cov, sep).status, 'incumple');
  assert.equal(evaluateCovenantForStatement(cov, stmt('rg', '2026-08-31')).status, 'sin_dato');
  assert.equal(formulaLabel(atrasada), 'Cartera atrasada (31-90 días) (loan tape) / Cartera viva (loan tape)');
});

test('sin días de atraso suficientes, las referencias de atraso quedan sin dato; el saldo sí se reporta', () => {
  const noDpd = rows.map(r => ({ ...r, days_overdue: null }));
  setTapePortfolioCache('x', Object.fromEntries(tapePortfolioPoints(noDpd, 'tape.xlsx').map(p => [p.cutoff, p])));
  assert.equal(tapeRefValue('x', '2026-09-30', 'tape:vencida'), null);
  assert.equal(tapeRefValue('x', '2026-09-30', 'tape:dpd_31_60'), null);
  assert.equal(tapeRefValue('x', '2026-09-30', 'tape:balance'), 1000);
  assert.equal(tapeRefValue('x', '2026-09-30', 'tape:loans'), 6);
  // Corte guardado antes de este cambio (sin rangos): sin dato, no cero.
  setTapePortfolioCache('old', { '2026-09-30': { cutoff: '2026-09-30', fileName: '', loans: 6, balance: 1000, vigente: 600, atrasada: 300, vencida: 100, sinDato: 0, pastDue30: 400 } });
  assert.equal(tapeRefValue('old', '2026-09-30', 'tape:dpd_31_60'), null);
  assert.equal(tapeRefValue('old', '2026-09-30', 'tape:vencida'), 100);
});
