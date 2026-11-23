import assert from 'node:assert/strict';
import test from 'node:test';
import {
  addMonths, evaluateExternalCovenant, parseExternalBoolean, parseRating, readExternalData, readingFromTaxComplianceCheck,
  writeExternalData, type ExternalCovenantRule, type ExternalReading,
} from '../src/lib/externalCovenants';

const reading = (date: string, value: string, extra: Partial<ExternalReading> = {}): ExternalReading =>
  ({ id: date + value, date, value, origin: 'manual', capturedAt: `${date}T00:00:00Z`, ...extra });
const ratingRule: ExternalCovenantRule = { source: 'calificacion', kind: 'rating', operator: 'gte', threshold: 'BBB-', validityMonths: 12 };

test('la escala unifica la notación de cada calificadora', () => {
  for (const raw of ['HR A-', 'HRA-', 'A-(mex)', 'mxA-', 'A3.mx', 'A-/M', 'Fitch A-(mex)', 'A- (mex)']) {
    assert.equal(parseRating(raw)?.label, 'A-', raw);
  }
  assert.equal(parseRating('HR AA+ (G)')?.label, 'AA+');
  assert.equal(parseRating('Baa3')?.label, 'BBB-');
  assert.equal(parseRating('AAA(mex)')?.rank, 1);
  assert.equal(parseRating('D')?.rank, 20);
  assert.equal(parseRating('HR1'), null, 'corto plazo no se compara contra la escala de largo plazo');
  assert.equal(parseRating(''), null);
});

test('calificación debajo del mínimo incumple; en el mínimo es alerta', () => {
  assert.equal(evaluateExternalCovenant(ratingRule, [reading('2026-06-01', 'HR BB+')], '2026-11-20').status, 'incumple');
  const atMin = evaluateExternalCovenant(ratingRule, [reading('2026-06-01', 'BBB-(mex)')], '2026-11-20');
  assert.equal(atMin.status, 'alerta');
  assert.equal(evaluateExternalCovenant(ratingRule, [reading('2026-06-01', 'HR A')], '2026-11-20').status, 'cumple');
});

test('perspectiva negativa o baja de escalón dan alerta aunque cumpla', () => {
  assert.equal(evaluateExternalCovenant(ratingRule, [reading('2026-06-01', 'HR A', { outlook: 'negativa' })], '2026-11-20').status, 'alerta');
  const down = evaluateExternalCovenant(ratingRule, [reading('2025-06-01', 'HR A+'), reading('2026-06-01', 'HR A')], '2026-11-20');
  assert.equal(down.status, 'alerta');
  assert.match(down.reasons.join(' '), /Bajó de A\+ a A/);
});

test('la lectura vencida queda sin dato y la que está por vencer da alerta', () => {
  const expired = evaluateExternalCovenant(ratingRule, [reading('2025-06-01', 'HR A')], '2026-11-20');
  assert.equal(expired.status, 'sin_dato');
  assert.equal(expired.expiresOn, '2026-06-01');
  assert.equal(evaluateExternalCovenant(ratingRule, [reading('2025-12-10', 'HR A')], '2026-11-20').status, 'alerta');
  assert.equal(evaluateExternalCovenant(ratingRule, [], '2026-11-20').status, 'sin_dato');
});

test('se evalúa la lectura más reciente por fecha del documento, no por orden de captura', () => {
  const r = evaluateExternalCovenant(ratingRule, [reading('2026-08-01', 'HR A'), reading('2026-02-01', 'HR BB')], '2026-11-20');
  assert.equal(r.latest?.value, 'HR A');
});

test('Buró numérico y sí/no', () => {
  const score: ExternalCovenantRule = { source: 'buro', kind: 'number', operator: 'gte', threshold: '650', validityMonths: 3 };
  assert.equal(evaluateExternalCovenant(score, [reading('2026-10-01', '700')], '2026-11-20').status, 'cumple');
  assert.equal(evaluateExternalCovenant(score, [reading('2026-10-01', '600')], '2026-11-20').status, 'incumple');
  assert.equal(evaluateExternalCovenant(score, [reading('2026-10-01', 'alto')], '2026-11-20').status, 'sin_dato');
  const sat: ExternalCovenantRule = { source: 'sat', kind: 'boolean', operator: 'eq', threshold: 'sí', validityMonths: 1 };
  assert.equal(evaluateExternalCovenant(sat, [reading('2026-11-04', 'negativa')], '2026-11-20').status, 'incumple');
  assert.equal(evaluateExternalCovenant(sat, [reading('2026-11-04', 'positiva')], '2026-11-20').status, 'alerta', 'vence el 4-dic: a menos de 30 días');
  assert.equal(parseExternalBoolean('Sí'), true);
  assert.equal(parseExternalBoolean('quizá'), null);
});

test('addMonths respeta fin de mes', () => {
  assert.equal(addMonths('2026-01-31', 1), '2026-02-28');
  assert.equal(addMonths('2026-11-04', 1), '2026-12-04');
});

test('opinión de cumplimiento de Syntage se vuelve lectura', () => {
  const r = readingFromTaxComplianceCheck({ id: 'x', result: 'positive', checkedAt: '2026-11-04 19:03:00', internalIdentifier: '26NP0028158', file: { filename: 'a.pdf' } });
  assert.equal(r?.date, '2026-11-04');
  assert.equal(r?.value, 'positiva');
  assert.equal(r?.origin, 'syntage');
  assert.equal(readingFromTaxComplianceCheck({ result: 'pending', checkedAt: '2026-11-04' }), null);
});

test('regla y lecturas se guardan y leen del covenant sin pisar otras llaves', () => {
  const stored = writeExternalData({ '2026-09': 'x' }, { rule: ratingRule, readings: [reading('2026-06-01', 'HR A')] });
  assert.equal(stored['2026-09'], 'x');
  const back = readExternalData(stored);
  assert.equal(back?.rule.threshold, 'BBB-');
  assert.equal(back?.readings.length, 1);
  assert.equal(readExternalData({}), null);
});
