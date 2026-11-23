import assert from 'node:assert/strict';
import test from 'node:test';
import { withEffectiveRates } from '../src/lib/referenceRates';

test('pasivo "tasa TIIE +7%" sin tasa capturada usa TIIE de Banxico + sobretasa; la tasa fija capturada manda', () => {
  const rows = [
    { lenderName: 'Banco Covalto', interestRate: null, rateDescription: 'tasa TIIE +7%', currentBalance: 195_312_500 },
    { lenderName: 'Grupo Olinx', interestRate: 0.18, rateDescription: null, currentBalance: 15_347_117 },
    { lenderName: 'ADN', interestRate: 0.20, rateDescription: 'TIIE + 8%', currentBalance: 14_640_586 },
  ];
  const { rows: out, info } = withEffectiveRates(rows, { tiie28: { '2026-08': 7.5, '2026-09': 7.25 } }, '2026-10');
  assert.equal(out[0].interestRate, 0.0725 + 0.07);   // última TIIE publicada (sep) + 7 pp
  assert.equal(out[1].interestRate, 0.18);
  assert.equal(out[2].interestRate, 0.20);
  assert.equal(info.variableCount, 2);
  assert.equal(info.variableBalance, 195_312_500 + 14_640_586);
  assert.deepEqual(info.tiieBySeries.tiie28, { month: '2026-09', pct: 7.25 });
});
