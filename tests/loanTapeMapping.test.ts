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

test('posiciones Capital X: saldo en "Capital MXN", días en "Atraso máx.", producto en "Libro" y sociedad en "Razón social"', () => {
  const H = ['Libro', 'Razón social', 'On / off balance', 'Línea', 'Cliente', 'Moneda', 'Capital MXN', 'En gracia MXN', 'En mora MXN (ya fuera de gracia)', 'Vencido MXN', 'Atraso máx. (días)'];
  const data: unknown[][] = [
    ['Factoraje', 'SCX', 'OFF', 'S-250', 'TEQUILERA TAP', 'MXN', 26882658.44, 0, 0, 0, 0],
    ['Crédito', 'RDF', 'ON', '(crédito)', 'HM CEDIS', 'MXN', 24000000, 0, 0, 0, 0],
    ['Factoraje', 'SCX', 'ON', 'S-11', 'GELATO', 'MXN', 16612045.55, 1067336.08, 0, 0, 11],
    ['Factoraje', 'CX F USA', 'ON', 'USDSCX-1', 'PUENTE INTERNACIONAL', 'USD', 2193929.68, 116317.42, 1410702.35, 0, 53],
    ['Crédito', 'SCX', 'ON', '(crédito)', 'RICARDO ELIAS', 'MXN', 120000, 0, 0, 120000, 304],
  ];
  const rows = data.map(r => Object.fromEntries(H.map((h, i) => [h, r[i]])));
  const { standardized, mappingReport } = standardizeLoanTape(rows, 'Tape oct26.xlsx');
  const src = (t: string) => mappingReport.find(m => m.target_term === t)?.source_header;
  assert.equal(src('outstanding_balance'), 'Capital MXN');
  assert.equal(src('days_overdue'), 'Atraso máx. (días)');
  assert.equal(src('loan_type'), 'Libro');
  assert.equal(src('entity'), 'Razón social');
  assert.equal(src('client'), 'Cliente');
  assert.deepEqual(standardized.map(r => r.entity), ['SCX', 'RDF', 'SCX', 'CX F USA', 'SCX']);
  assert.equal(standardized[4].days_overdue, 304);
  assert.equal(standardized[0].outstanding_balance, 26882658.44);
});

test('"Tipo de sociedad" del acreditado no es la sociedad originadora', () => {
  const rows = ['SA de CV', 'SAPI de CV', 'SA de CV', 'S de RL'].map((t, i) => ({ Contrato: `C${i}`, Cliente: `Cliente ${i}`, 'Tipo de sociedad': t, 'Saldo insoluto': 1000 + i }));
  const { mappingReport } = standardizeLoanTape(rows, 'cartera_2026-08-31.xlsx');
  assert.equal(mappingReport.find(m => m.target_term === 'entity'), undefined);
});
