import test from 'node:test';
import assert from 'node:assert/strict';
import { parseFinancialNumber, parseNullableFinancialNumber } from '../src/lib/numberParsing';
import { isStrongDpdEvidence } from '../src/lib/portfolioRules';

test('una moneda o símbolo sin importe es N/D, no cero', () => {
  for (const value of ['MXN', 'USD', 'EUR', '$', '%', 'MXN $', '($)']) {
    assert.equal(parseNullableFinancialNumber(value), null, value);
    assert.ok(Number.isNaN(parseFinancialNumber(value, NaN)), value);
  }
  for (const value of [0, '0', '$0.00', 'MXN 0', '0%']) assert.equal(parseNullableFinancialNumber(value), 0);
  assert.equal(parseNullableFinancialNumber('MXN 1,234.56'), 1234.56);
  assert.equal(parseNullableFinancialNumber('(USD 1,234.56)'), -1234.56);
  assert.ok(parseNullableFinancialNumber('-') === 0, 'se conserva la lectura anterior del guion contable');
});

test('se conserva evidencia fuerte de cero días y buckets explícitos', () => {
  assert.equal(isStrongDpdEvidence('CORRIENTE', 'Estatus'), false);
  assert.equal(isStrongDpdEvidence('CURRENT', 'Loan status'), false);
  assert.equal(isStrongDpdEvidence('Al corriente', 'Estatus'), true);
  assert.equal(isStrongDpdEvidence('Corriente', 'Bucket de mora'), true);
  assert.equal(isStrongDpdEvidence('0 días', 'Estatus'), true);
  assert.equal(isStrongDpdEvidence('90+ días', 'Bucket'), true);
});
