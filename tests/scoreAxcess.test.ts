import assert from 'node:assert/strict';
import test from 'node:test';
import { indicatorScore, ratingFor, stageFor, scoreLifeline, scoreCut, SCORE_INDICATORS, emptyManualStore } from '../src/lib/scoreAxcess';

const bs = (date: string, v: { activo: number; pasivo: number; capital: number; cartera?: number; vencida?: number }) => ({
  id: date, clientId: 'c', period: date, periodDate: date, uploadDate: '', fileName: '', mappedData: {}, extraAccounts: [],
  rawLineItems: [
    { name: 'Cartera vigente', value: (v.cartera ?? 100) - (v.vencida ?? 0), statementType: 'balance_general', parent: 'Total cartera de crédito' },
    { name: 'Cartera vencida', value: v.vencida ?? 0, statementType: 'balance_general', parent: 'Total cartera de crédito' },
    { name: 'Total cartera de crédito', value: v.cartera ?? 100, statementType: 'balance_general', parent: 'Total activo', role: 'subtotal' },
    { name: 'Total activo', value: v.activo, statementType: 'balance_general', role: 'total' },
    { name: 'Total pasivo', value: v.pasivo, statementType: 'balance_general', role: 'total' },
    { name: 'Total capital contable', value: v.capital, statementType: 'balance_general', role: 'total' },
  ],
}) as any;

test('score de indicador con anclas (menos es mejor y más es mejor), acotado a 1–10, binarios y NR', () => {
  const imor = SCORE_INDICATORS.find(i => i.id === 'imor')!;           // ancla 10 = 1.5%, ancla 1 = 10%
  assert.equal(indicatorScore(imor, 0.015), 10);
  assert.equal(indicatorScore(imor, 0.1), 1);
  assert.equal(indicatorScore(imor, 0.2), 1);
  assert.ok(Math.abs(indicatorScore(imor, 0.0575)! - 5.5) < 1e-9);
  const roe = SCORE_INDICATORS.find(i => i.id === 'roe')!;             // más es mejor: 20% → 10, 0% → 1
  assert.equal(indicatorScore(roe, 0.2), 10);
  assert.equal(indicatorScore(roe, -Infinity), 1);
  assert.equal(indicatorScore({ a10: 1, a1: 0, fmt: 'bin' }, 0), 1);
  assert.equal(indicatorScore(imor, null), null);
});

test('escala AAA(ax)–C(ax) y ajustes del comité acotados a ±2 notches', () => {
  assert.equal(ratingFor(9.2), 'AAA');
  assert.equal(ratingFor(6.6), 'A');
  assert.equal(ratingFor(6.6, 1), 'A+');
  assert.equal(ratingFor(6.6, 5), 'AA-');      // máximo +2
  assert.equal(ratingFor(1.2), 'C');
  assert.equal(ratingFor(null), null);
});

test('etapa por meses desde la primera disposición', () => {
  assert.equal(stageFor(null, '2026-09-30'), 0);
  assert.equal(stageFor('2026-05-01', '2026-09-30'), 1);
  assert.equal(stageFor('2025-12-01', '2026-09-30'), 2);
  assert.equal(stageFor('2024-01-01', '2026-09-30'), 4);
});

test('rubro con más de 40% de su peso en NR no se califica; captura vigente desde su mes; veto IMOR > 8%', () => {
  const stmt = bs('2026-06-30', { activo: 100, pasivo: 70, capital: 30, cartera: 100, vencida: 12 });
  const cut = scoreCut('2026-06-30', { statements: [stmt] });
  assert.equal(cut.rubros.find(r => r.rubro === 'Regulatorio')!.score, null);
  assert.equal(cut.vetos.find(v => v.id === 'imor_8')!.status, 'no_pasa');
  assert.equal(cut.rating, 'V');
  const manual = emptyManualStore();
  manual.values.pld = [{ month: '2026-07', value: 0 }];
  const before = scoreCut('2026-06-30', { statements: [stmt], manual });
  assert.equal(before.indicators.find(i => i.def.id === 'pld')!.value, null);   // la captura de julio no aplica a junio
  const after = scoreCut('2026-07-31', { statements: [bs('2026-07-31', { activo: 100, pasivo: 70, capital: 30 })], manual });
  assert.equal(after.indicators.find(i => i.def.id === 'pld')!.score, 10);
});

test('línea de vida: un corte por mes con EEFF o loan tape, perspectiva contra ~6 meses antes', () => {
  const statements = [bs('2025-12-31', { activo: 100, pasivo: 80, capital: 20 }), bs('2026-06-30', { activo: 100, pasivo: 60, capital: 40 })];
  const tape = { '2026-03-31': { cutoff: '2026-03-31', fileName: 'LT mar', loans: 10, balance: 1000, vigente: 990, atrasada: 0, vencida: 10, sinDato: 0, pastDue30: 10 } };
  const manual = emptyManualStore();
  for (const [id, v] of [['roa', 0.02], ['roe', 0.1], ['eficiencia', 0.6], ['cobertura', 1.1]] as const) manual.values[id] = [{ month: '2025-01', value: v }];
  const life = scoreLifeline({ statements, tapePortfolio: tape as any, manual });
  assert.deepEqual(life.map(c => c.cutoff), ['2025-12-31', '2026-03-31', '2026-06-30']);
  assert.equal(life[1].indicators.find(i => i.def.id === 'imor')!.value, 0.01);       // IMOR del loan tape
  assert.equal(life[2].perspective, 'Positiva');                                          // capitalización 20% → 40%
});

test('simulación usa el mismo cálculo y no altera el corte real; factores de alza llegan al siguiente escalón', async () => {
  const { simulateCut, upgradeFactors, scoreCut, emptyManualStore: empty } = await import('../src/lib/scoreAxcess');
  const st = { id: 'x', clientId: 'c', period: 'x', periodDate: '2026-06-30', uploadDate: '', fileName: '', mappedData: {}, extraAccounts: [], rawLineItems: [
    { name: 'Cartera vigente', value: 97, statementType: 'balance_general', parent: 'Total cartera de crédito' },
    { name: 'Cartera vencida', value: 3, statementType: 'balance_general', parent: 'Total cartera de crédito' },
    { name: 'Total cartera de crédito', value: 100, statementType: 'balance_general', parent: 'Total activo', role: 'subtotal' },
    { name: 'Total activo', value: 100, statementType: 'balance_general', role: 'total' },
    { name: 'Total pasivo', value: 75, statementType: 'balance_general', role: 'total' },
    { name: 'Total capital contable', value: 25, statementType: 'balance_general', role: 'total' },
  ] } as any;
  const manual = empty();
  for (const [id, v] of [['roa', 0.02], ['roe', 0.1], ['eficiencia', 0.6], ['cobertura', 1.1]] as const) manual.values[id] = [{ month: '2026-01', value: v }];
  const inp = { statements: [st], manual };
  const real = scoreCut('2026-06-30', inp);
  const better = simulateCut('2026-06-30', inp, { roe: 0.2 });
  assert.ok(better.total! > real.total!);
  assert.equal(scoreCut('2026-06-30', inp).total, real.total);               // nada se guardó
  const ups = upgradeFactors(real);
  assert.ok(ups.length > 0);
  const u = ups[0];
  const after = simulateCut('2026-06-30', inp, { [u.id]: u.to });
  assert.ok(after.total! >= real.total! + 0.0001);
  assert.equal(after.rating, u.nextRating);
});
