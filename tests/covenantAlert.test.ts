import test from 'node:test';
import assert from 'node:assert/strict';
import { evaluateCovenantForStatement } from '../src/lib/financialMetrics';
import { ALERT_MARGIN_KEY, alertMarginFor } from '../src/lib/covenantAlert';
import type { Covenant_DB, FinancialStatement_DB } from '../src/db';

const stmt = (revenue: number, opex: number) => ({ id: 's', clientId: 'c', period: 'oct 2026', periodDate: '2026-10-31', fileName: '', rawLineItems: [], mappedData: { revenue, operatingExpenses: opex }, extraAccounts: [], uploadDate: '' } as unknown as FinancialStatement_DB);
const cov = (extra: Partial<Covenant_DB> = {}) => ({ id: 'e', clientId: 'c', name: 'Eficiencia Operativa', type: 'financial', formula: 'expr:["num:0.7"]', operator: 'lte', threshold: '0.8', description: '[unidad:percent]', isCustom: true, createdAt: '', ...extra } as unknown as Covenant_DB);

test('alerta de covenants en %: 5 puntos porcentuales por omisión, no 15% del límite', () => {
  // 70% contra un máximo de 80%: 10 pp de holgura → cumple (antes era alerta por estar a 12.5% relativo).
  assert.equal(evaluateCovenantForStatement(cov(), stmt(1, 1)).status, 'cumple');
  assert.equal(evaluateCovenantForStatement(cov({ formula: 'expr:["num:0.76"]' }), stmt(1, 1)).status, 'alerta');
  assert.equal(evaluateCovenantForStatement(cov({ formula: 'expr:["num:0.81"]' }), stmt(1, 1)).status, 'incumple');
});

test('cada covenant puede tener su propio margen', () => {
  const wide = cov({ formulaByPeriod: { [ALERT_MARGIN_KEY]: '0.12' } });
  assert.equal(evaluateCovenantForStatement(wide, stmt(1, 1)).status, 'alerta');
  assert.equal(alertMarginFor({ formulaByPeriod: { [ALERT_MARGIN_KEY]: '0.01' } }, 0.8, true), 0.01);
  assert.equal(alertMarginFor({}, 0, true), 0);
  assert.equal(alertMarginFor({}, 2, false), 0.3);
  assert.equal(alertMarginFor({ formulaByPeriod: { [ALERT_MARGIN_KEY]: '0.1' } }, 2, false), 0.1);
});
