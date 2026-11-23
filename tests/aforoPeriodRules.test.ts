import test from 'node:test';
import assert from 'node:assert/strict';
import type { Covenant_DB } from '../src/db';
import { defaultAforoTerms, buildAforoSheets, aforoHeadroom, aforoRequirementLabel, aforoForMonitoring, mergeAforoMonthlyHistory, type AforoCut } from '../src/lib/aforo';
import { computeAforoForPeriod, withAforoPeriodRules } from '../src/lib/aforoPeriodRules';
import { resolveCovenantPeriod, withCovenantPeriodRules, type CovenantPeriodRule } from '../src/lib/covenantPeriodRules';

const cov = { id: 'aforo', transactionId: 'tx', clientId: 'c', type: 'financial', name: 'Aforo', formula: 'aforo:facility', threshold: '1.3', operator: 'gte' } as Covenant_DB;
const base = { ...defaultAforoTerms(), requiredRatio: 1.3 };
const rule = (updates: Partial<CovenantPeriodRule> = {}): CovenantPeriodRule => ({ id: 'r', name: 'Waiver', from: '2026-03-15', to: '2026-06-14', months: Array.from({ length: 12 }, (_, i) => i + 1), applies: true, operator: 'gte', threshold: '120%', level2: '', ...updates });
const configured = (...rules: CovenantPeriodRule[]) => ({ ...cov, formulaByPeriod: withAforoPeriodRules(cov, rules) });
const cutAt = (cutoff: string): AforoCut => ({ id: cutoff, transactionId: 'tx', cutoff, createdAt: '', debtBalance: 100, termsSnapshot: { ...base }, tapeSnapshot: [{ loan_id: 'a', outstanding_balance: 125, days_overdue: 0, file_date: cutoff, loan_status: 'Vigente' } as any] });

test('aforo usa fechas exactas inclusivas y regresa al límite base fuera del rango', () => {
  const contract = configured(rule());
  for (const date of ['2026-03-14', '2026-06-15']) {
    const result = computeAforoForPeriod(cutAt(date), base, [], contract);
    assert.equal(result.required, 1.3);
    assert.equal(result.status, 'incumple');
  }
  for (const date of ['2026-03-15', '2026-05-01', '2026-06-14']) {
    const cut = cutAt(date);
    const before = structuredClone(cut);
    const result = computeAforoForPeriod(cut, { ...base, maxDpdEligible: 0 }, [], contract);
    assert.equal(result.required, 1.2);
    assert.equal(result.ratio, 1.25);
    assert.equal(result.requiredCollateral, 120);
    assert.equal(result.status, 'cumple');
    assert.deepEqual(cut, before);
    assert.equal(resolveCovenantPeriod(contract, date, date).covenant.threshold, '1.2');
  }
});

test('editar o quitar una vigencia cambia sólo su límite y conserva deuda, selección y elegibilidad guardadas', () => {
  const cut = cutAt('2026-04-30');
  cut.tapeSnapshot!.push({ ...cut.tapeSnapshot![0], loan_id: 'mora', outstanding_balance: 1000, days_overdue: 120 });
  const before = computeAforoForPeriod(cut, base, [], configured(rule()));
  const edited = computeAforoForPeriod(cut, base, [], configured(rule({ threshold: '1.4x' })));
  const removed = computeAforoForPeriod(cut, base, [], configured());
  assert.equal(before.status, 'cumple');
  assert.equal(edited.status, 'incumple');
  assert.equal(removed.required, 1.3);
  assert.deepEqual(before.rows, edited.rows);
  assert.equal(edited.totals.eligible, 125);
  assert.equal(cut.debtBalance, 100);
  assert.equal(computeAforoForPeriod(cut, base, [], { ...configured(rule()), transactionId: 'otra' }).required, 1.3);
});

test('las vigencias mensuales anteriores incluyen todo el mes y no se traslapan con fechas diarias', () => {
  const monthly = rule({ from: '2026-01', to: '2026-02' });
  assert.equal(resolveCovenantPeriod(configured(monthly), '2026-02-28', '').rule?.id, 'r');
  assert.doesNotThrow(() => configured(monthly, rule({ id: 's', from: '2026-03-01', to: '' })));
  assert.throws(() => configured(monthly, rule({ id: 's', from: '2026-02-28', to: '' })), /traslaparse/);
  assert.throws(() => configured(rule(), rule({ id: 's', from: '2026-06-14', to: '' })), /traslaparse/);
  assert.doesNotThrow(() => configured(rule(), rule({ id: 's', from: '2026-06-15', to: '' })));
  for (const date of ['2026-02-29', '2026-04-31', '2026-13-01']) assert.throws(() => configured(rule({ from: date })), /vigencia válida/);
  assert.doesNotThrow(() => configured(rule({ from: '2024-02-29', to: '2024-02-29' })));
  assert.throws(() => configured(rule({ from: '2026-06-15', to: '2026-06-14' })), /vigencia válida/);
  for (const threshold of ['0', '-1', '', 'N/D']) assert.throws(() => configured(rule({ threshold })), /aforo positivo/);
});

test('no aplica, falta de fuentes y cierre no producen cumplimiento; el reporte mensual conserva otras líneas', () => {
  const cut = cutAt('2026-04-30');
  const nonApplicable = computeAforoForPeriod(cut, base, [], configured(rule({ applies: false })));
  assert.equal(nonApplicable.status, 'no_aplica');
  assert.equal(nonApplicable.required, null);
  assert.equal(computeAforoForPeriod(cut, base, [], configured(rule({ months: [3] }))).status, 'no_aplica');
  const empty = { ...cut, tapeSnapshot: [] };
  assert.equal(computeAforoForPeriod(empty, base, [], configured(rule())).status, 'sin_colateral');
  const result = computeAforoForPeriod(cut, base, [], configured(rule()));
  assert.equal(aforoForMonitoring(result, true).status, 'pausado');
  const other = { month: '2026-04', transactionId: 'otra', value: '100%', status: 'bad' } as const;
  const history = mergeAforoMonthlyHistory([other], 'tx', [{ cut, result }]);
  assert.deepEqual(history.find(item => item.transactionId === 'otra'), other);
  assert.equal(history.find(item => item.transactionId === 'tx')?.status, 'good');
});

test('operadores estrictos y seguimiento sin límite conservan su significado', () => {
  const cut = cutAt('2026-04-30');
  assert.equal(computeAforoForPeriod(cut, base, [], configured(rule({ threshold: '1.25', operator: 'gt' }))).status, 'incumple');
  assert.equal(computeAforoForPeriod(cut, base, [], configured(rule({ threshold: '1.25', operator: 'gte' }))).status, 'cumple');
  const formulaByPeriod = withCovenantPeriodRules(cov, [rule({ operator: 'none', threshold: '' })]);
  assert.equal(computeAforoForPeriod(cut, base, [], { ...cov, formulaByPeriod }).status, 'sin_requerido');
});

test('la holgura cambia de sentido entre mínimos y máximos de fechas consecutivas', () => {
  const contract = configured(rule({ threshold: '1.2', to: '2026-04-30' }), rule({ id: 'maximo', from: '2026-05-01', to: '', threshold: '1.2', operator: 'lte' }));
  const minimum = computeAforoForPeriod(cutAt('2026-04-30'), base, [], contract);
  const maximum = computeAforoForPeriod(cutAt('2026-05-01'), base, [], contract);
  assert.equal(minimum.status, 'cumple');
  assert.equal(maximum.status, 'incumple');
  assert.equal(minimum.ratio, maximum.ratio);
  assert.equal(aforoHeadroom(minimum).ratio!.toFixed(2), '0.05');
  assert.equal(aforoHeadroom(maximum).ratio!.toFixed(2), '-0.05');
  assert.equal(aforoHeadroom(minimum).collateral, 5);
  assert.equal(aforoHeadroom(maximum).collateral, -5);
  assert.equal(aforoRequirementLabel(minimum), '≥ 1.20x');
  assert.equal(aforoRequirementLabel(maximum), '≤ 1.20x');
  assert.deepEqual(minimum.rows, maximum.rows);
});

test('máximos inclusivos y estrictos no confunden una holgura cero con cumplimiento', () => {
  for (const [operator, status] of [['lte', 'cumple'], ['lt', 'incumple']] as const) {
    const result = computeAforoForPeriod(cutAt('2026-04-30'), base, [], configured(rule({ threshold: '1.25', operator })));
    assert.equal(result.status, status);
    assert.equal(aforoHeadroom(result).ratio, 0);
    assert.equal(Math.abs(aforoHeadroom(result).collateral!), 0);
  }
  const missing = computeAforoForPeriod({ ...cutAt('2026-04-30'), tapeSnapshot: [] }, base, [], configured(rule({ operator: 'lte' })));
  assert.deepEqual(aforoHeadroom(missing), { upper: true, ratio: null, collateral: null });
});

test('el operador del límite base se conserva en cortes nuevos y las capturas antiguas mantienen el mínimo original', () => {
  const cut = cutAt('2026-04-30');
  const upper = { ...base, requiredOperator: 'lte' as const, requiredRatio: 1.2 };
  const newCut = { ...cut, termsSnapshot: upper };
  assert.equal(computeAforoForPeriod(newCut, base, []).status, 'incumple');
  assert.equal(aforoHeadroom(computeAforoForPeriod(newCut, base, [])).collateral, -5);
  assert.equal(computeAforoForPeriod(cut, upper, []).requiredOperator, 'gte');
});

test('Excel conserva condición y holgura con signo para el máximo de cada corte', () => {
  const cut = cutAt('2026-04-30');
  const result = computeAforoForPeriod(cut, base, [], configured(rule({ threshold: '1.2', operator: 'lte' })));
  const sheets = buildAforoSheets('Cliente', 'Facility', cut, base, result, [{ cut, result }]);
  const rows = sheets.find(sheet => sheet.name === 'Histórico')!.rows;
  assert.ok(rows.some(row => row.includes('Holgura (veces)')));
  const row = rows.find(row => row[0] === cut.cutoff)!;
  const raw = (cell: any) => typeof cell === 'object' && cell !== null ? cell.raw : cell;
  assert.equal(row[5], 'incumple');
  assert.equal(row[6], '≤ 1.20x');
  assert.equal(Number(raw(row[7])).toFixed(2), '-0.05');
  assert.equal(raw(row[8]), -5);
});

test('aforo sólo distingue niveles cuando se declara el segundo límite y valida su gravedad', () => {
  const cut = cutAt('2026-04-30');
  assert.equal(computeAforoForPeriod(cut, base, [], configured(rule({ threshold: '1.4' }))).breachLevel, undefined);
  const level1 = computeAforoForPeriod(cut, base, [], configured(rule({ threshold: '140%', level2: '120%' })));
  assert.equal(level1.breachLevel, 1);
  const level2 = computeAforoForPeriod(cut, base, [], configured(rule({ threshold: '1.4', level2: '1.3x' })));
  assert.equal(level2.breachLevel, 2);
  assert.equal(aforoForMonitoring(level2, true).breachLevel, undefined);
  assert.equal(computeAforoForPeriod(cut, base, [], configured(rule({ operator: 'lte', threshold: '1.1', level2: '1.2' }))).breachLevel, 2);
  for (const level2 of ['0', '-1', 'N/D']) assert.throws(() => configured(rule({ threshold: '1.4', level2 })), /segundo nivel/);
  assert.throws(() => configured(rule({ threshold: '1.4', level2: '1.5' })), /más severo/);
  assert.throws(() => configured(rule({ threshold: '1.2', operator: 'lte', level2: '1.1' })), /más severo/);
});
