import test from 'node:test';
import assert from 'node:assert/strict';
import { cockpitDpdUsable, buildCockpitNarrative, type CockpitData, type CockpitPeriodPoint } from '../src/lib/loanTapeCockpit';

function point(overrides: Partial<CockpitPeriodPoint> = {}): CockpitPeriodPoint {
  return { period: '2025-01-31', label: 'ene 25', saldo: 100, creditos: 1, registros: 1, clientes: 1,
    wa_rate: null, vig: 100, atr: 0, ven: 0, sinDato: 0, vigPct: 1, atrPct: 0, venPct: 0,
    dpd: [], dpdPct: [], over180: 0, hhi: 1, top1: 1, top3: 1, top5: 1, top10: 1,
    runoff: null, isSummary: false, ...overrides };
}
function narrative(series: CockpitPeriodPoint[]) {
  return buildCockpitNarrative({ series, allRows: [], migration: [] } as unknown as CockpitData).join('\n');
}
test('mora: distingue cero reportado, DPD ausente, cobertura parcial y resumen', () => {
  assert.equal(cockpitDpdUsable(point()), true);
  assert.equal(cockpitDpdUsable(point({ sinDato: 100 })), false);
  assert.equal(cockpitDpdUsable(point({ sinDato: 21 })), false);
  assert.equal(cockpitDpdUsable(point({ sinDato: 20 })), true);
  assert.equal(cockpitDpdUsable(point({ saldo: 0 })), false);
  assert.equal(cockpitDpdUsable(point({ isSummary: true })), false);
  assert.equal(cockpitDpdUsable(point({ sinDato: NaN })), false);
});
test('narrativa no convierte falta de DPD en cero ni declara comparación de mora', () => {
  const text = narrative([point({ sinDato: 100 }), point({ period: '2025-02-28', sinDato: 100 })]);
  assert.match(text, /Comparación de mora N\/D/);
  assert.match(text, /Mora del último corte N\/D/);
  assert.doesNotMatch(text, /Cartera vencida.*0\.00%|Saldo con más de 180/);
  assert.match(narrative([point()]), /vencida.*0\.00%/);
});
test('variación con saldo base cero es N/D y atrasada respeta la regla central', () => {
  const text = narrative([point({ saldo: 0 }), point({ period: '2025-02-28', saldo: 100 })]);
  assert.match(text, /variación N\/D: sin saldo base positivo/);
  const valid = narrative([point(), point({ period: '2025-02-28', saldo: 120 })]);
  assert.match(valid, /\+20\.00%/);
  assert.match(valid, /Cartera atrasada \(31-90d\)/);
});

test('migración no declara curaciones si el corte anterior fuera de la selección carece de DPD', () => {
  const data = { series: [point({ sinDato: 100 }), point({ period: '2025-02-28' })], allRows: [],
    migration: [{ period: '2025-02-28', label: 'feb 25', deteriorated: 0, cured: 1, new_n: 0, gone_n: 0 }],
  } as unknown as CockpitData;
  assert.doesNotMatch(buildCockpitNarrative(data, ['2025-02-28']).join('\n'), /se curaron/);
  data.series[0].sinDato = 0;
  assert.match(buildCockpitNarrative(data, ['2025-02-28']).join('\n'), /1 se curaron/);
});
