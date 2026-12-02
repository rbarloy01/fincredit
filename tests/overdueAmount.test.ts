import assert from 'node:assert/strict';
import test from 'node:test';
import { standardizeLoanTape } from '../src/lib/loanTapeAnalytics';
import { tapePortfolioPoints } from '../src/lib/tapePortfolio';
import { setTapePortfolioCache, tapeRefValue } from '../src/lib/tapePortfolioCache';
import { evaluateFormula } from '../src/lib/financialMetrics';
import type { FinancialStatement_DB } from '../src/db/index';

// Ejemplo del usuario: saldo 20 = 10 vigente + 5 atrasado + 5 vencido; del vencido solo 2 no se han pagado.
const rows = [
  { 'No Crédito': 'A', 'Cliente': 'Uno', 'Saldo Insoluto': 10, 'Saldo Exigible': 0, 'Días Mora': 0, 'Fecha Corte': '2026-10-31' },
  { 'No Crédito': 'B', 'Cliente': 'Dos', 'Saldo Insoluto': 5, 'Saldo Exigible': 1, 'Días Mora': 45, 'Fecha Corte': '2026-10-31' },
  { 'No Crédito': 'C', 'Cliente': 'Tres', 'Saldo Insoluto': 5, 'Saldo Exigible': 2, 'Días Mora': 120, 'Fecha Corte': '2026-10-31' },
];

test('el tape guarda el monto exigible no pagado de cada crédito', () => {
  const { standardized } = standardizeLoanTape(rows, 'tape.xlsx') as any;
  assert.deepEqual(standardized.map((r: any) => r.overdue_amount), [0, 1, 2]);
  assert.deepEqual(standardized.map((r: any) => r.outstanding_balance), [10, 5, 5]);
});

test('por calidad: la vencida pesa 5 de saldo pero solo 2 sin pagar; referencias para covenants', () => {
  const { standardized } = standardizeLoanTape(rows, 'tape.xlsx') as any;
  const [p] = tapePortfolioPoints(standardized, 'tape.xlsx');
  assert.equal(p.vencida, 5);
  assert.deepEqual(p.overdueByQuality, { vigente: 0, atrasada: 1, vencida: 2, sinDato: 0, total: 3 });
  setTapePortfolioCache('ex', { [p.cutoff]: p });
  assert.equal(tapeRefValue('ex', '2026-10-31', 'tape:vencida_exigible'), 2);
  assert.equal(tapeRefValue('ex', '2026-10-31', 'tape:atrasada_exigible'), 1);
  assert.equal(tapeRefValue('ex', '2026-10-31', 'tape:pastDue30_exigible'), 3);
  const stmt = { id: 's', clientId: 'ex', period: '', periodDate: '2026-10-31', fileName: '', mappedData: {}, rawLineItems: [] } as unknown as FinancialStatement_DB;
  assert.equal(evaluateFormula('expr:["ref:tape:vencida_exigible","/","ref:tape:balance"]', stmt), 0.1);
});

test('capital vigente + capital vencido: el capital vencido es lo exigible; sin columna queda sin dato', () => {
  const split = [{ 'Contrato': 'X', 'Capital Vigente': 8, 'Capital Vencido': 2, 'Días de atraso': 100, 'Fecha Corte': '2026-10-31' }];
  const { standardized } = standardizeLoanTape(split, 'tape.xlsx') as any;
  assert.equal(standardized[0].outstanding_balance, 10);
  assert.equal(standardized[0].overdue_amount, 2);
  const none = standardizeLoanTape([{ 'Contrato': 'Y', 'Saldo Insoluto': 7, 'Días Mora': 100, 'Fecha Corte': '2026-10-31' }], 't.xlsx') as any;
  assert.equal(none.standardized[0].overdue_amount, null);
  const [p] = tapePortfolioPoints(none.standardized, 't.xlsx');
  assert.equal(p.overdueByQuality, null);
  setTapePortfolioCache('ny', { [p.cutoff]: p });
  assert.equal(tapeRefValue('ny', '2026-10-31', 'tape:vencida_exigible'), null);
});
