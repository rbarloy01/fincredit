import assert from 'node:assert/strict';
import test from 'node:test';
import type { Covenant_DB, Transaction } from '../src/db';
import { eligibleAforoFacilities, facilityAforoDraft } from '../src/lib/aforoFacilities';
import { evaluateFormula } from '../src/lib/financialMetrics';
import { formatCovenantRequirement } from '../src/lib/covenantFormat';
import { withCovenantPeriodRules } from '../src/lib/covenantPeriodRules';

const transactions = [{ id: 'a', clientId: 'cliente' }, { id: 'b', clientId: 'cliente' }, { id: 'otro', clientId: 'otro' }] as Transaction[];
const covenant = (updates: Partial<Covenant_DB> = {}) => ({ id: 'cov', clientId: 'cliente', transactionId: 'a', type: 'financial', name: 'Aforo mínimo', operator: 'gte', threshold: '1.3', ...updates }) as Covenant_DB;

test('capturar aforo en la facility crea un límite propio y la habilita sin inventar colateral', () => {
  for (const input of ['1.3', '1,3x', '130%']) {
    const draft = facilityAforoDraft('cliente', 'a', input);
    assert.equal(draft.threshold, '1.3');
    assert.equal(draft.operator, 'gte');
    assert.equal(formatCovenantRequirement(draft as Covenant_DB), '≥ 1.30x');
    assert.deepEqual(eligibleAforoFacilities(transactions, [draft as Covenant_DB], 'cliente').map(t => t.id), ['a']);
    assert.equal(evaluateFormula(draft.formula, { rawLineItems: [], mappedData: { totalAssets: 100, totalLiabilities: 10 } } as any), null);
  }
  for (const input of ['', '0', '-1', 'N/D', 'MXN']) assert.throws(() => facilityAforoDraft('cliente', 'a', input), /aforo positivo/);
  assert.throws(() => facilityAforoDraft('cliente', '', '1.3'), /transacción/);
});

test('aforo solo ofrece transacciones propias con covenant financiero de aforo y límite', () => {
  const covs = [covenant(), covenant({ transactionId: 'b', name: 'Capitalización' }), covenant({ transactionId: 'pasivo-institucional' }), covenant({ clientId: 'otro', transactionId: 'otro' })];
  assert.deepEqual(eligibleAforoFacilities(transactions, covs, 'cliente').map(tx => tx.id), ['a']);
  for (const threshold of ['1.3x', '130%', '1.3']) assert.equal(eligibleAforoFacilities(transactions, [covenant({ threshold })], 'cliente').length, 1);
});

test('un límite general, vacío, inválido o sin condición no habilita facilities', () => {
  for (const update of [{ transactionId: undefined }, { threshold: '' }, { threshold: 'N/D' }, { threshold: '0' }, { operator: 'none' }, { type: 'non_financial' }, { clientId: 'otro' }]) {
    assert.deepEqual(eligibleAforoFacilities(transactions, [covenant(update as Partial<Covenant_DB>)], 'cliente'), []);
  }
  assert.deepEqual(eligibleAforoFacilities(transactions, [], 'cliente'), []);
});

test('el aforo admite un límite explícito por vigencia sin inventar uno global', () => {
  const cov = covenant({ operator: 'none', threshold: '' });
  cov.formulaByPeriod = withCovenantPeriodRules(cov, [{ id: 'regla', name: 'Contrato', from: '2026-01', to: '', months: [1, 2, 3], applies: true, operator: 'gte', threshold: '1.4', level2: '' }]);
  assert.equal(eligibleAforoFacilities(transactions, [cov], 'cliente').length, 1);
  cov.formulaByPeriod = {};
  assert.equal(eligibleAforoFacilities(transactions, [cov], 'cliente').length, 0);
});
