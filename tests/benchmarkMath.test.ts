import assert from 'node:assert/strict';
import test from 'node:test';
import type { FinancialStatement_DB } from '../src/db/index';
import { benchmarkPeriodBasis, clientExposure, exposureWeightedAverage, monthsBetween, periodFromCutoff, sanitizeBenchmarkRatio } from '../src/lib/benchmarkMath';
import { buildBenchmarkContext } from '../src/lib/benchmarkContext';

const stmt = (id: string, periodDate: string, period: string, m: Record<string, number>): FinancialStatement_DB =>
  ({ id, clientId: 'c', period, periodDate, fileName: '', mappedData: m, rawLineItems: [] }) as unknown as FinancialStatement_DB;

test('el mes sale de la fecha de corte: "Acumulado Ene-Sep 2023" es septiembre y acumulado', () => {
  const s = stmt('a', '2023-09-30', 'Acumulado Ene-Sep 2023', { revenue: 90 });
  assert.deepEqual(periodFromCutoff(s.periodDate), { year: 2023, month: 9 });
  assert.equal(benchmarkPeriodBasis(s).type, 'acumulado');
  assert.equal(benchmarkPeriodBasis(s).months, 9);
  assert.equal(benchmarkPeriodBasis(stmt('b', '2024-05-31', 'Mensual mayo 2024', {})).type, 'mensual');
});

test('ratios con base negativa o cero no se comparan', () => {
  const lossNegEquity = stmt('a', '2025-12-31', 'Dic 2025', { netIncome: -10, equity: -50, ebitda: -5, totalDebt: 100 });
  assert.equal(sanitizeBenchmarkRatio('roe', 0.2, lossNegEquity), null);
  assert.equal(sanitizeBenchmarkRatio('debt_equity', -2, lossNegEquity), null);
  assert.equal(sanitizeBenchmarkRatio('debt_ebitda', -20, lossNegEquity), null);
  // ICAP negativo sí es información real (capital negativo): se conserva
  assert.equal(sanitizeBenchmarkRatio('capitalization', -0.1, lossNegEquity), -0.1);
  const healthy = stmt('b', '2025-12-31', 'Dic 2025', { netIncome: 10, equity: 50, ebitda: 20, totalDebt: 100 });
  assert.equal(sanitizeBenchmarkRatio('roe', 0.2, healthy), 0.2);
  assert.equal(sanitizeBenchmarkRatio('debt_ebitda', 5, healthy), 5);
});

test('el ponderado solo usa clientes con exposición; sin exposición no hay ponderado', () => {
  assert.equal(clientExposure({ totalCreditValue: 0 }, [{ originalAmount: 5 }, { originalAmount: 15 }]), 20);
  assert.equal(clientExposure({ totalCreditValue: 30 }, [{ originalAmount: 5 }]), 30);
  const r = exposureWeightedAverage([{ value: 0.1, weight: 30 }, { value: 0.4, weight: 10 }, { value: 0.9, weight: 0 }]);
  assert.ok(Math.abs((r.value as number) - 0.175) < 1e-12);
  assert.equal(r.weightedObservations, 2);
  assert.equal(exposureWeightedAverage([{ value: 0.5, weight: 0 }]).value, null);
  assert.equal(monthsBetween('2025-09-30', '2026-11-19'), 14);
});

test('el contexto del asistente deja N/D el ROE con capital negativo', () => {
  const c = (id: string) => ({ id, name: id.toUpperCase(), status: 'activo', industry: 'SOFOM', totalCreditValue: 1 }) as any;
  const pack = buildBenchmarkContext([
    { client: c('a'), statements: [stmt('a', '2026-06-30', 'Jun 2026', { netIncome: -10, equity: -50, totalAssets: 100 })] },
    { client: c('b'), statements: [stmt('b', '2026-06-30', 'Jun 2026', { netIncome: 10, equity: 50, totalAssets: 100 })] },
  ]);
  assert.match(pack.text, /ROE \| 1 \|/);
});

import { classifyLoanProduct, legalEntityFromName, mainProductFromMix, portfolioTicketRange, productMixOf } from '../src/lib/benchmarkMath';

test('la entidad jurídica se infiere de la razón social del estado financiero', () => {
  assert.equal(legalEntityFromName('COFINE, S.A.P.I. de C.V., SOFOM, ENR'), 'SOFOM');
  assert.equal(legalEntityFromName('ASTROCAP S.A.P.I. de C.V.'), 'SAPI');
  assert.equal(legalEntityFromName('Polígono Capital, S.A. de C.V.'), 'SA de CV');
  assert.equal(legalEntityFromName('6K Arrendamientos (6K Leasing)'), null);
});

test('el producto principal sale del loan tape por saldo; sin clasificación suficiente no se inventa', () => {
  assert.equal(classifyLoanProduct('FAC CON RECURSO'), 'Factoraje');
  assert.equal(classifyLoanProduct('Leasing'), 'Arrendamiento');
  assert.equal(classifyLoanProduct('C CUENTA CORRIENTE'), 'Cuenta Corriente');
  assert.equal(classifyLoanProduct('JIMS'), null);
  const mix = productMixOf([{ loan_type: 'C SIMPLE', outstanding_balance: 57 }, { loan_type: 'C CUENTA CORRIENTE', outstanding_balance: 29 }, { loan_type: 'C PUENTE', outstanding_balance: 14 }]);
  assert.equal(mainProductFromMix(mix), 'Crédito Simple'); // 86% clasificado; simple = 57/86 = 66%
});

test('mix y ticket de cartera', () => {
  assert.equal(mainProductFromMix({ 'Crédito Simple': 57, 'Cuenta Corriente': 29, 'Sin clasificar': 14 }), 'Crédito Simple');
  assert.equal(mainProductFromMix({ 'Crédito Simple': 45, Factoraje: 40, 'Sin clasificar': 15 }), 'Mix');
  assert.equal(mainProductFromMix({ 'Crédito Simple': 20, 'Sin clasificar': 80 }), null);
  assert.equal(portfolioTicketRange(1_456_000_000, 412), '1-5MM');
  assert.equal(portfolioTicketRange(50_000_000, 6170), '< 100 mil');
  assert.equal(portfolioTicketRange(0, 10), null);
});

import { nearestUsableTapePoint, productFromText } from '../src/lib/benchmarkMath';

test('producto por razón social o cuentas; cartera vencida del tape más cercano a ±3 meses', () => {
  assert.equal(productFromText(['Capix Leasing', 'CAPIX LEASING SAPI DE CV']), 'Arrendamiento');
  assert.equal(productFromText(['Finerik', 'cartera de arrendamiento (anexo 3)']), 'Arrendamiento');
  assert.equal(productFromText(['Factor Cargo']), 'Factoraje');
  assert.equal(productFromText(['RUEDATA, S.A. DE C.V.']), null);
  const pts = [
    { cutoff: '2026-02-28', balance: 100, sinDato: 0 },
    { cutoff: '2026-09-30', balance: 100, sinDato: 50 }, // sin días de atraso suficientes
  ];
  assert.equal(nearestUsableTapePoint(pts, '2026-04-30')?.cutoff, '2026-02-28');
  assert.equal(nearestUsableTapePoint(pts, '2026-08-31'), null);
});
