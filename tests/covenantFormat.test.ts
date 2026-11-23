import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { formatCovenantValue, formatCovenantRequirement, parseCovenantLimit, withCovenantUnit } from '../src/lib/covenantFormat';
import { KNOWN_INDICATORS, knownIndicatorFormula, thresholdToStore, previewDraft } from '../src/lib/covenantBuilder';
import { evaluateCovenantAuto, evaluateCovenantForStatement, isPercentCovenant, resolveCovenantThreshold } from '../src/lib/financialMetrics';

const cov = (formula: string, threshold = '', name = '') => ({ id: 'c', name, formula, threshold, operator: 'lte', type: 'financial', description: '' }) as any;
const source = JSON.parse(readFileSync('tests/fixtures-redgirasol-2021.json', 'utf8'));
const rg = { id: 'rg2021', clientId: 'rg', period: 'dic 21', periodDate: '2021-12-31', rawLineItems: source.raw_line_items, mappedData: source.mapped_data, extraAccounts: [] } as any;

test('Red Girasol: deuda/capital se compara en veces; no convierte un límite de 4.5 a 4.5%', () => {
  const c = cov('ratio:totalDebt/equity', '4.5', 'Deuda / Capital');
  const result = evaluateCovenantForStatement(c, rg);
  assert.equal(resolveCovenantThreshold(c), 4.5);
  assert.equal(result.status, 'cumple');
  assert.ok(result.value! > 0.6 && result.value! < 0.7);
  assert.equal(formatCovenantValue(result.value, c), '0.63x');
  assert.equal(formatCovenantRequirement(c), '≤ 4.50x');
});

test('cada indicador conocido comparte unidad entre Transacciones y evaluación', () => {
  for (const indicator of KNOWN_INDICATORS) {
    const c = cov(knownIndicatorFormula(indicator), '0.30', indicator.label);
    assert.equal(isPercentCovenant(c), indicator.unit === 'percent', indicator.label);
    assert.equal(formatCovenantValue(0.3, c), indicator.unit === 'percent' ? '30.00%' : '0.30x', indicator.label);
  }
});

test('porcentajes altos y negativos conservan unidad y precisión; sin dato nunca es cero', () => {
  const c = cov('ratio:loanLossReserves/pastDuePortfolio');
  assert.equal(formatCovenantValue(4.5, c), '450.00%');
  assert.equal(formatCovenantValue(-4.5, c), '-450.00%');
  assert.equal(formatCovenantValue(null, c), 'N/D');
  assert.equal(formatCovenantValue(0, c), '0.00%');
  assert.equal(formatCovenantValue(0.125, c, { decimals: 3 }), '12.500%');
});

test('captura y edición conservan 2% y fracciones; los dos formularios interpretan lo mismo', () => {
  for (const [input, expected] of [['2%', '0.02'], ['30', '0.3'], ['0.30', '0.3'], ['-30%', '-0.3']]) {
    assert.equal(parseCovenantLimit(input, 'percent').store, expected);
    assert.equal(thresholdToStore(input, 'percent'), expected);
  }
  const c = { ...cov('ratio:totalDebt/totalAssets', thresholdToStore('2%', 'percent')), description: withCovenantUnit('', 'percent') };
  assert.equal(resolveCovenantThreshold(c), 0.02);
  assert.equal(evaluateCovenantForStatement(c, rg).status, 'incumple');
  assert.equal(formatCovenantRequirement(c), '≤ 2.00%');
  assert.ok(parseCovenantLimit('30%', 'number').error);
});

test('la unidad elegida persiste para fórmulas propias sin depender del nombre', () => {
  const c = { ...cov('ratio:totalDebt/equity', '4.5', 'Capital'), description: withCovenantUnit('Contrato', 'number') };
  assert.equal(resolveCovenantThreshold(c), 4.5);
  assert.equal(formatCovenantValue(0.3, c), '0.30x');
  const percent = { ...c, threshold: thresholdToStore('500%', 'percent'), description: withCovenantUnit(c.description, 'percent') };
  assert.equal(resolveCovenantThreshold(percent), 5);
  assert.equal(formatCovenantValue(4.5, percent), '450.00%');
  assert.equal(percent.description.match(/Unidad de medición/g)?.length, 1);
  const preview = previewDraft({ name: 'Capital', formula: c.formula, kind: 'lte', unit: 'number', limit: '4.5' }, [rg]);
  assert.equal(preview.rows[0].status, evaluateCovenantForStatement(c, rg).status);
});

test('sin estados o sin valor anualizado no se afirma cumplimiento; una línea cerrada sigue pausada', () => {
  const c = cov('ratio:netIncome/totalAssets');
  assert.equal(evaluateCovenantAuto(c, []).status, 'sin_dato');
  assert.equal(evaluateCovenantForStatement({ ...c, operator: 'none' }, { ...rg, rawLineItems: [], mappedData: {} }).status, 'sin_dato');
  assert.equal(evaluateCovenantAuto({ ...c, monitoringPaused: true }, []).status, 'pausado');
});
