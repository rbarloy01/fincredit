import assert from 'node:assert/strict';
import test from 'node:test';
import { mergeFinancialCovenants, financialCovenantsForFacility, covenantCreationFacility, financialCovenantLabel, financialCovenantStatements, financialCovenantCopies } from '../src/lib/financialCovenantScope';
import { evaluateCovenantAuto, isPercentCovenant, isSelectedContractCovenant, resolveCovenantThreshold } from '../src/lib/financialMetrics';
import { buildFavoriteInsights, indicatorKey } from '../src/lib/indicatorInsights';

const base = { id: 'virtual:icap', name: 'ICAP', type: 'financial', formula: 'ratio:equity/totalAssets', operator: 'none', threshold: '' } as any;
const saved = [
  { ...base, id: 'general' },
  { ...base, id: 'a', transactionId: 'facility-a', operator: 'gte', threshold: '0.10' },
  { ...base, id: 'b', transactionId: 'facility-b', operator: 'gte', threshold: '0.30' },
];

test('indicadores iguales de dos facilities se muestran por separado con sus límites propios', () => {
  const all = mergeFinancialCovenants([base], saved);
  assert.deepEqual(all.map(c => c.id), ['general', 'a', 'b']);
  const stmt = { periodDate: '2026-09-30', rawLineItems: [], extraAccounts: [], mappedData: { equity: 20, totalAssets: 100 } } as any;
  assert.equal(evaluateCovenantAuto(financialCovenantsForFacility(all, 'facility-a')[0], [stmt]).status, 'cumple');
  assert.equal(evaluateCovenantAuto(financialCovenantsForFacility(all, 'facility-b')[0], [stmt]).status, 'incumple');
  assert.deepEqual(financialCovenantsForFacility(all, 'general').map(c => c.id), ['general']);
  assert.equal(financialCovenantLabel(saved[1], [{ id: 'facility-a', name: 'Línea A' }]), 'ICAP · Línea A');
  assert.equal(financialCovenantLabel(saved[0], []), 'ICAP · General del cliente');
});

test('un indicador de contrato no sustituye al general y el nombre por sí solo nunca une conceptos', () => {
  const other = { ...base, id: 'distinto', formula: 'ratio:currentAssets/currentLiabilities' };
  const all = mergeFinancialCovenants([base], [saved[1], other]);
  assert.deepEqual(all.map(c => c.id), ['virtual:icap', 'a', 'distinto']);
  assert.deepEqual(financialCovenantsForFacility([base], 'facility-a'), []);
});

test('agregar desde una facility conserva ese vínculo; todas y general no inventan un contrato', () => {
  assert.equal(covenantCreationFacility('facility-b'), 'facility-b');
  assert.equal(covenantCreationFacility('all'), undefined);
  assert.equal(covenantCreationFacility('general'), undefined);
});

test('marcar un covenant contractual no marca los de otra facility por compartir nombre o fórmula', () => {
  const keys = ['a', `formula:${base.formula}`, 'name:icap'];
  assert.equal(isSelectedContractCovenant(saved[1], keys), true);
  assert.equal(isSelectedContractCovenant(saved[2], keys), false);
  assert.equal(isSelectedContractCovenant(saved[0], keys), true);
});

test('los favoritos muestran cada facility con su propio límite aunque compartan nombre', () => {
  const stmt = { period: 'sep 26', periodDate: '2026-09-30', rawLineItems: [], extraAccounts: [], mappedData: { equity: 20, totalAssets: 100 } } as any;
  const insights = buildFavoriteInsights(saved.slice(1), [stmt], [indicatorKey(base)]);
  assert.equal(insights.length, 2);
  assert.equal(insights.find(i => i.covenantId === 'a')?.status, 'cumple');
  assert.equal(insights.find(i => i.covenantId === 'b')?.status, 'incumple');
});

test('ICAP usa porcentaje tanto desde Transacciones como desde una captura sin descripción', () => {
  assert.equal(isPercentCovenant(base), true);
  assert.equal(resolveCovenantThreshold({ ...base, operator: 'gte', threshold: '30' }), 0.3);
  assert.equal(resolveCovenantThreshold({ ...base, operator: 'gte', threshold: '0.30' }), 0.3);
});

const facilities = [
  { id: 'old', clientId: 'c', name: 'Anterior', signedAt: '2024-01-01', maturityAt: '2024-12-31' },
  { id: 'new', clientId: 'c', name: 'Nueva', signedAt: '2025-01-01' },
  { id: 'parallel', clientId: 'c', name: 'Simultánea', signedAt: '2025-01-01' },
  { id: 'other-client', clientId: 'otro', name: 'Otra entidad' },
] as any;
const stages = { old: { pipelineStage: 'Terminado' }, new: { pipelineStage: 'Monitoring' } };
const periods = ['2024-12-31', '2025-12-31'].map((periodDate, i) => ({ id: String(i), clientId: 'c', period: periodDate, periodDate, rawLineItems: [], extraAccounts: [], mappedData: { equity: i ? 20 : 50, totalAssets: 100 } })) as any;
const original = { ...base, id: 'old-cov', clientId: 'c', transactionId: 'old', operator: 'gte', threshold: '0.30', complianceStatus: 'manual:incumple', formulaByPeriod: { '2024-12': 'ratio:equity/totalAssets' }, description: 'Unidad de medición: porcentaje.' } as any;

test('compartir conserva el original y crea aplicaciones independientes sin heredar pausas ni estados manuales', () => {
  const copies = financialCovenantCopies({ ...original, monitoringPaused: true }, ['new', 'parallel', 'new'], facilities, [original]);
  assert.equal(copies.length, 2);
  assert.deepEqual(copies.map(c => c.transactionId), ['new', 'parallel']);
  for (const c of copies) {
    assert.equal(c.formula, original.formula);
    assert.equal(c.threshold, '0.30');
    assert.equal(c.complianceStatus, undefined);
    assert.equal(c.formulaByPeriod, undefined);
    assert.equal(c.monitoringPaused, undefined);
    assert.ok(!('id' in c));
  }
  assert.equal(original.transactionId, 'old');
  assert.equal(original.complianceStatus, 'manual:incumple');
  assert.throws(() => financialCovenantCopies(original, ['other-client'], facilities, []), /mismo cliente/);
  assert.throws(() => financialCovenantCopies(original, ['old'], facilities, []), /otra transacción/);
  assert.throws(() => financialCovenantCopies(original, ['new'], facilities, [{ ...original, transactionId: 'new', threshold: '0.50' }]), /ya tiene/);
});

test('vista de todas las facilities respeta el corte de cada contrato, incluidas la vieja terminada y la nueva', () => {
  const oldPeriods = financialCovenantStatements(original, periods, facilities, {}, stages);
  const newCov = { ...original, id: 'new-cov', transactionId: 'new', complianceStatus: '' };
  const newPeriods = financialCovenantStatements(newCov, periods, facilities, {}, stages);
  assert.deepEqual(oldPeriods.map(s => s.periodDate), ['2024-12-31']);
  assert.deepEqual(newPeriods.map(s => s.periodDate), ['2025-12-31']);
  assert.equal(evaluateCovenantAuto({ ...original, complianceStatus: '' }, oldPeriods).value, 0.5);
  assert.equal(evaluateCovenantAuto(newCov, newPeriods).value, 0.2);
  assert.equal(evaluateCovenantAuto(newCov, newPeriods).status, 'incumple');
  assert.deepEqual(financialCovenantStatements({ transactionId: 'desconocida' }, periods, facilities), []);
  assert.equal(financialCovenantStatements({}, periods, facilities), periods);
});
