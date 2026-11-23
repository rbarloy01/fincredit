import assert from 'node:assert/strict';
import test from 'node:test';
import { standardizeLoanTape, mappingHeaderKey, validateMappingOverrides } from '../src/lib/loanTapeAnalytics';

const standardize = (row: Record<string, unknown>) => standardizeLoanTape([row], 'cartera_2026-08-31.xlsx');

test('un componente aislado de capital no reemplaza el saldo total identificado', () => {
  const result = standardize({ Contrato: 'A', Cliente: 'Ana', 'Saldo total': 1000, 'Capital vigente': 800, 'Días de atraso': 45 });
  assert.equal(result.standardized[0].outstanding_balance, 1000);
  assert.equal(result.mappingReport.find(m => m.target_term === 'outstanding_balance')?.source_header, 'Saldo total');
});

test('los dos componentes de capital se suman sin ocupar otros campos', () => {
  const result = standardize({ Contrato: 'A', Cliente: 'Ana', 'Capital vigente': 800, 'Capital vencido': 200, 'Monto original': 1500, 'Días de atraso': 45 });
  assert.equal(result.standardized[0].outstanding_balance, 1000);
  assert.equal(result.standardized[0].amount, 1500);
});

test('sinónimo exacto de monto original no se consume como saldo por coincidencia parcial', () => {
  const result = standardize({ Contrato: 'A', Cliente: 'Ana', Principal: 5000, 'Días de atraso': 0 });
  assert.equal(result.standardized[0].amount, 5000);
  assert.equal(result.standardized[0].outstanding_balance, null);
});

test('importes pagados y fechas de pago en inglés no se convierten en monto o fecha del crédito', () => {
  const result = standardize({ Contrato: 'A', Cliente: 'Ana', 'Saldo total': 900, 'Paid amount': 3000, 'Last payment date': '2026-08-15', 'Loan term': 360 });
  assert.equal(result.standardized[0].amount, null);
  assert.equal(result.standardized[0].start_date, null);
  assert.equal(result.standardized[0].end_date, null);
  assert.equal(result.standardized[0].days_overdue, null);
});

test('correcciones contradictorias se explican y nunca se elige silenciosamente la primera', () => {
  const headers = ['Saldo A', 'Saldo B'];
  const overrides = { [mappingHeaderKey('Saldo A')]: 'outstanding_balance', [mappingHeaderKey('Saldo B')]: 'outstanding_balance' } as const;
  assert.equal(validateMappingOverrides(headers, overrides).length, 1);
  assert.throws(() => standardizeLoanTape([{ 'Saldo A': 100, 'Saldo B': 200 }], '', overrides), /Elige una sola columna/);
});

test('la revisión manual detecta conceptos incompatibles y conserva las correcciones históricas para validación', () => {
  const headers = ['No. pagos vencidos'];
  const overrides = { [mappingHeaderKey(headers[0])]: 'days_overdue' } as const;
  assert.equal(validateMappingOverrides(headers, overrides, true).length, 1);
  assert.deepEqual(validateMappingOverrides(headers, overrides), []);
});

test('recuperar DPD por evidencia nunca usa el plazo ni columnas ignoradas', () => {
  const rows = Array.from({ length: 20 }, (_, i) => ({ Contrato: `A${i}`, Cliente: `Persona ${i}`, 'Saldo total': 1000,
    'Bucket mora': i < 10 ? '0-30 días' : '90+ días', 'Plazo días': i < 10 ? 15 : 120, Auxiliar: i < 10 ? 15 : 120 }));
  const result = standardizeLoanTape(rows, 'cartera_2026-08-31.xlsx', { auxiliar: 'ignore' });
  assert.ok(result.standardized.every(r => r.days_overdue === null));
});


test('el saldo total con moneda o unidades también prevalece sobre un componente aislado', () => {
  const result = standardize({ Contrato: 'A', Cliente: 'Ana', 'Saldo total (pesos)': 1000, 'Capital vigente': 800 });
  assert.equal(result.standardized[0].outstanding_balance, 1000);
});


test('fechas de pago genéricas tampoco se usan como inicio ni vencimiento', () => {
  for (const header of ['Fecha de pago', 'Payment date', 'Collection date']) {
    const result = standardize({ Contrato: 'A', Cliente: 'Ana', 'Saldo total': 1000, [header]: '2026-08-15' });
    assert.equal(result.standardized[0].start_date, null, header);
    assert.equal(result.standardized[0].end_date, null, header);
  }
});
