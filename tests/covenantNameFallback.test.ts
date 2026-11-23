import assert from 'node:assert/strict';
import test from 'node:test';
import type { Covenant_DB, FinancialStatement_DB } from '../src/db';
import { evaluateCovenantAuto } from '../src/lib/financialMetrics';

// Covenants de contrato cargados sin fórmula (COFINE): se evalúan por nombre.
const cov = (name: string, operator: Covenant_DB['operator'], threshold: string): Covenant_DB =>
  ({ id: name, clientId: 'c-fallback', transactionId: 'tx', name, type: 'financial', formula: '', operator, threshold, description: '', isCustom: true, createdAt: '' });

function stmt(netIncome: number): FinancialStatement_DB {
  return { id: 's', clientId: 'c-fallback', period: '2026-09', periodDate: '2026-09-30', fileName: '', uploadDate: '', extraAccounts: [], mappedData: {} as FinancialStatement_DB['mappedData'], rawLineItems: [
    { name: 'Total activo', value: 1000, statementType: 'balance_general' },
    { name: 'Cartera de crédito vigente', value: 780, statementType: 'balance_general' },
    { name: 'Cartera de crédito vencida', value: 20, statementType: 'balance_general' },
    { name: 'Estimación preventiva para riesgos crediticios', value: -28, statementType: 'balance_general' },
    { name: 'Total pasivo', value: 800, statementType: 'balance_general' },
    { name: 'Total capital contable', value: 200, statementType: 'balance_general' },
    { name: 'Resultado neto', value: netIncome, statementType: 'estado_resultados' },
  ] };
}

test('"Pérdidas de Capital Contable" con utilidad es 0% y cumple (antes salía el apalancamiento)', () => {
  const r = evaluateCovenantAuto(cov('Pérdidas de Capital Contable', 'lte', '0'), [stmt(30)]);
  assert.equal(r.value, 0);
  assert.equal(r.status, 'cumple');
});

test('"Pérdidas netas / Capital Contable" con pérdida mide pérdida ÷ capital', () => {
  const r = evaluateCovenantAuto(cov('Pérdidas netas / Capital Contable', 'lte', '0.25'), [stmt(-60)]);
  assert.ok(Math.abs((r.value ?? 0) - 0.3) < 1e-9);
  assert.equal(r.status, 'incumple');
});

test('"Cartera Vencida" y "Estimación Preventiva…" usan los indicadores estándar', () => {
  const v = evaluateCovenantAuto(cov('Cartera Vencida', 'lte', '0.07'), [stmt(30)]);
  assert.ok(Math.abs((v.value ?? 0) - 20 / 780) < 1e-9);
  assert.equal(v.status, 'cumple');
  const e = evaluateCovenantAuto(cov('Estimación Preventiva para Riesgos Crediticios', 'gte', '0.7'), [stmt(30)]);
  assert.ok(Math.abs((e.value ?? 0) - 28 / 20) < 1e-9);
  assert.equal(e.status, 'cumple');
});
