import assert from 'node:assert/strict';
import test from 'node:test';
import { importLoanTapeSheets } from '../src/lib/loanTapeImport';

// Encabezados reales del tape de COFINE (perfil COFINE, sep-26).
const H = ['Id cliente', 'Número de Préstamo Intermediario ', 'Fecha de  Otorgamiento (dd/mm/aaaa)', 'Monto Otorgado  (pesos)', 'Indicador Moneda Extranjera', 'Plazo  Original (meses)', 'Tasa base ANUAL de interés', 'Tasa / Sobretasa Acreditado', 'Capital Vigente (pesos)', 'Intereses Vigentes (pesos)', 'Capital Moroso y vencido (pesos)', 'Intereses Morosos y vencidos (pesos)', 'Saldo Total (pesos)', 'Meses vencidos a "x" fecha', 'Tipo de Crédito', 'Días de Vencidos.', 'Estatus del Crédito', 'Sector'];
const row = (i: number, sector: string, tipo = 'C SIMPLE') => [null, `00${i} - 1`, '19/03/2024', 1_000_000, null, 36, 'TIIE', 7.5, 500_000 + i, 1000, 0, 0, 501_000 + i, 0, tipo, '0', 'VIGENTE', sector];

test('perfil COFINE: lee el sector y el plazo original', () => {
  const sectors = ['SERVICIOS', 'COMERCIO', 'INDUSTRIA'];
  const res = importLoanTapeSheets([{ name: 'PORTAFOLIO', rows: [H, ...Array.from({ length: 12 }, (_, i) => row(i + 1, sectors[i % 3]))] }], '260930 - LT Sep 26 - COFINE.xlsx');
  assert.deepEqual([...new Set(res.standardized.map(r => r.industry))].sort(), ['COMERCIO', 'INDUSTRIA', 'SERVICIOS']);
  assert.ok(res.standardized.every(r => r.term_months === 36));
  assert.ok(res.mappingReport.some(n => n.target_term === 'industry' && n.source_header === 'Sector'));
});

test('una columna "Sector" que repite el tipo de crédito se deja sin dato y se avisa', () => {
  const res = importLoanTapeSheets([{ name: 'PORTAFOLIO', rows: [H, ...Array.from({ length: 12 }, (_, i) => row(i + 1, 'C SIMPLE'))] }], '260831 COFINE.xlsx');
  assert.ok(res.standardized.every(r => r.industry === null));
  assert.match(res.reconciliation.messages.join(' '), /repite el tipo de crédito/);
});
