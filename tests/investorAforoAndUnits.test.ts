import assert from 'node:assert/strict';
import test from 'node:test';
import type { Covenant_DB, FinancialStatement_DB } from '../src/db/index';
import { aforoMissingAsBreach, investorAforoMark, lastReportedAforo, recordedAforoStatus } from '../src/lib/aforoMonitoring';
import { formatCovenantRequirement, formatCovenantValue } from '../src/lib/covenantFormat';
import { covenantDeclaredUnit, evaluateCovenantForStatement, isPercentCovenant } from '../src/lib/financialMetrics';

const entry = (month: string, value: string, extra: Record<string, unknown> = {}) => ({ month, value, status: 'good' as const, evaluated: true, ...extra });

test('inversionista: ✓ en o arriba del requerido, ! hasta 10% abajo, ✗ más de 10% abajo', () => {
  assert.equal(investorAforoMark(entry('2026-06', '1.44x'), '1.2'), 'good');
  assert.equal(investorAforoMark(entry('2026-10', '1.21x'), '1.2'), 'good', 'arriba del requerido nunca es alerta');
  assert.equal(investorAforoMark(entry('2026-10', '1.20x'), '1.2'), 'good');
  assert.equal(investorAforoMark(entry('2026-09', '1.10x'), '1.2'), 'warning', '-8.3%');
  assert.equal(investorAforoMark(entry('2026-09', '1.08x'), '1.2'), 'warning', 'exactamente -10%');
  assert.equal(investorAforoMark(entry('2026-09', '1.00x'), '1.2'), 'bad');
  assert.equal(investorAforoMark(entry('2026-09', '115%'), '1.20x'), 'warning', 'acepta aforo en porcentaje');
});

test('sin requerido manda el estatus guardado; sin dato queda gris salvo que el analista lo marque', () => {
  assert.equal(investorAforoMark({ month: '2026-09', value: '1.5x', status: 'bad', evaluated: true }, ''), 'bad');
  assert.equal(investorAforoMark({ month: '2026-11', value: '', status: 'warning' }, '1.2'), 'sin_dato');
  const marked = { month: '2026-11', value: '', status: 'warning' as const, missingAsBreach: true };
  assert.equal(investorAforoMark(marked, '1.2'), 'sin_dato_incumple');
  assert.equal(aforoMissingAsBreach(marked), true);
  assert.equal(recordedAforoStatus(marked), 'incumple');
  // En cuanto se registra un aforo para el mes, manda el valor y no la marca.
  assert.equal(aforoMissingAsBreach({ ...marked, value: '1.4x', evaluated: true }), false);
});

test('último aforo reportado hasta el periodo del reporte', () => {
  const history = [entry('2026-06', '1.44x'), entry('2026-10', '1.29x'), entry('2026-12', '1.30x'), { month: '2026-11', value: '', status: 'warning' as const }];
  assert.equal(lastReportedAforo(history, '2026-11')?.month, '2026-10');
});

const cov = (name: string, description: string, threshold: string, operator: Covenant_DB['operator'] = 'gt') =>
  ({ id: name, clientId: 'c', name, type: 'financial', formula: '', threshold, operator, description, isCustom: true, createdAt: '' }) as Covenant_DB;

test('unidad declarada: %, x y $ (utilidad neta en pesos)', () => {
  const liquidez = cov('Coeficiente de Liquidez (CAPEM)', 'Unidad de medición: x', '1.1');
  const utilidad = cov('Utilidad neta (CAPEM)', 'Utilidad neta superior a $1,500,000.00\nUnidad de medición: $', '1500000');
  const cartera = cov('Índice de Cartera Vencida Neta', 'máxima 5%\nUnidad de medición: %', '0.05', 'lte');
  assert.equal(covenantDeclaredUnit(liquidez), 'times');
  assert.equal(covenantDeclaredUnit(utilidad), 'money');
  assert.equal(isPercentCovenant(cartera), true);
  assert.equal(formatCovenantRequirement(liquidez), '> 1.10x');
  assert.equal(formatCovenantRequirement(utilidad), '> $1.50M');
  assert.equal(formatCovenantRequirement(cartera), '≤ 5.00%');
  assert.equal(formatCovenantValue(-250000, utilidad), '-$250.00K');
});

test('utilidad neta se evalúa con el estado de resultados contra el mínimo en pesos', () => {
  const stmt = (netIncome: number) => ({ id: 's', clientId: 'c', period: 'Jun 2026', periodDate: '2026-06-30', fileName: '', mappedData: { netIncome }, rawLineItems: [] }) as unknown as FinancialStatement_DB;
  const utilidad = cov('Utilidad neta (CAPEM)', 'Unidad de medición: $', '1500000');
  assert.deepEqual([evaluateCovenantForStatement(utilidad, stmt(2_400_000)).value, evaluateCovenantForStatement(utilidad, stmt(2_400_000)).status], [2_400_000, 'cumple']);
  assert.equal(evaluateCovenantForStatement(utilidad, stmt(900_000)).status, 'incumple');
  // Un ratio que empieza con "utilidad neta" no se confunde con el monto.
  assert.notEqual(evaluateCovenantForStatement(cov('Utilidad neta / capital contable', '', '0.1'), stmt(2_400_000)).value, 2_400_000);
});
