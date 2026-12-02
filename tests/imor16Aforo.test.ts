import assert from 'node:assert/strict';
import test from 'node:test';
import type { Covenant_DB } from '../src/db/index';
import { defaultAforoTerms, type AforoCut } from '../src/lib/aforo';
import { aforoConditionText, computeAforoForPeriod, withAforoPeriodRules } from '../src/lib/aforoPeriodRules';
import { COVENANT_RULES_KEY } from '../src/lib/covenantPeriodRules';
import type { StandardLoan } from '../src/lib/loanTapeAnalytics';
import { monthsBefore, tapePortfolioPoints } from '../src/lib/tapePortfolio';
import { setTapePortfolioCache, tapeRefValue } from '../src/lib/tapePortfolioCache';

const loan = (id: string, start: string, bal: number, dpd: number, cutoff = '2026-10-31'): StandardLoan => ({
  loan_id: id, client: `C${id}`, amount: bal, outstanding_balance: bal, interest_rate: 0.2, loan_status: null, start_date: start, end_date: '2030-01-01',
  loan_type: 'PYME', days_overdue: dpd, currency: 'MXN', industry: null, state: null, file_date: cutoff,
});

test('ventana de 16 meses: julio-2025 exclusive, octubre-2026 inclusive', () => {
  assert.equal(monthsBefore('2026-10-31', 16), '2025-06-30');
  assert.equal(monthsBefore('2026-03-31', 16), '2024-11-30');
});

test('IMOR 16 = vencida (>90, portfolioRules) de lo originado en 16 meses ÷ saldo originado en 16 meses', () => {
  const rows = [
    loan('1', '2025-06-30', 1_000, 200),   // fuera de la ventana (justo en el límite): no cuenta aunque esté vencido
    loan('2', '2025-07-01', 4_000, 0),
    loan('3', '2026-01-15', 3_000, 95),    // vencido dentro de la ventana
    loan('4', '2026-10-20', 2_000, 90),    // 90 días = atrasada (portfolioRules), no vencida
    loan('5', '2020-01-01', 10_000, 400),  // cosecha vieja: no entra
  ];
  const [p] = tapePortfolioPoints(rows, 'tape.xlsx');
  assert.equal(p.originated16Balance, 9_000);
  assert.equal(p.vencidaOriginated16, 3_000);
  setTapePortfolioCache('rg', { [p.cutoff]: p });
  assert.equal(tapeRefValue('rg', '2026-10-31', 'tape:imor16'), 3_000 / 9_000);
});

test('el límite de aforo sube a 1.5x solo si el IMOR 16 del corte pasa de 7.5%; sin dato exige 1.5x', () => {
  const cov = { id: 'af', clientId: 'rg', transactionId: 'tx', name: 'Aforo', type: 'financial', formula: 'aforo:facility', operator: 'gte', threshold: '1.35', description: '', isCustom: true, createdAt: '' } as Covenant_DB;
  const rule = { id: 'r1', name: 'Contrato', from: '2025-01', to: '2028-12', months: [1,2,3,4,5,6,7,8,9,10,11,12], applies: true, operator: 'gte' as const, threshold: '1.35', level2: '',
    condition: { ref: 'tape:imor16', operator: 'gt' as const, value: '7.5%', threshold: '1.5x' } };
  cov.formulaByPeriod = withAforoPeriodRules(cov, [rule]);
  assert.ok(cov.formulaByPeriod[COVENANT_RULES_KEY].includes('"threshold":"1.5"'));
  const cut = (cutoff: string) => ({ id: cutoff, transactionId: 'tx', cutoff, debtBalance: 100, createdAt: '', tapeSnapshot: [loan('9', '2026-01-01', 140, 0, cutoff)] }) as AforoCut;
  const pt = (cutoff: string, venc: number) => ({ cutoff, fileName: '', loans: 1, balance: 1000, vigente: 1000, atrasada: 0, vencida: venc, sinDato: 0, pastDue30: venc, originated16Balance: 1000, vencidaOriginated16: venc });
  setTapePortfolioCache('rg', { '2026-10-31': pt('2026-10-31', 9), '2025-08-31': pt('2025-08-31', 144) });
  const low = computeAforoForPeriod(cut('2026-10-31'), defaultAforoTerms(), [], cov);
  assert.equal(low.required, 1.35); assert.equal(low.condition?.met, false); assert.equal(low.status, 'cumple');
  assert.match(aforoConditionText(low.condition!), /0\.90%.*no se cumple.*1\.35x/);
  const high = computeAforoForPeriod(cut('2025-08-31'), defaultAforoTerms(), [], cov);
  assert.equal(high.required, 1.5); assert.equal(high.condition?.met, true); assert.equal(high.status, 'incumple');
  const none = computeAforoForPeriod(cut('2026-02-28'), defaultAforoTerms(), [], cov);
  assert.equal(none.required, 1.5); assert.equal(none.condition?.met, null);
});

import { withLiveDebt } from '../src/lib/aforoDebt';
test('el aforo del reporte del fiduciario es el oficial: su razón, su IMOR 16 y su saldo de principal', () => {
  const cov = { id: 'af', clientId: 'rg2', transactionId: 'tx', name: 'Aforo', type: 'financial', formula: 'aforo:facility', operator: 'gte', threshold: '1.35', description: '', isCustom: true, createdAt: '' } as Covenant_DB;
  cov.formulaByPeriod = withAforoPeriodRules(cov, [{ id: 'r', name: 'Contrato', from: '2025-01', to: '2028-12', months: [1,2,3,4,5,6,7,8,9,10,11,12], applies: true, operator: 'gte', threshold: '1.35', level2: '', condition: { ref: 'tape:imor16', operator: 'gt', value: '7.5%', threshold: '1.5' } }]);
  const cut = { id: 'c', transactionId: 'tx', cutoff: '2026-08-31', debtBalance: 36_400_000, debtSource: 'manual', createdAt: '', tapeSnapshot: [loan('9', '2026-01-01', 1, 0, '2026-08-31')],
    reported: { source: 'Fiduciario', fileName: '260831.xlsx', reportDate: '2026-08-31', ratio: 1.3097, principal: 36_400_000, collateral: 47_673_000, imor16: 0.0323 } } as AforoCut;
  const r = computeAforoForPeriod(cut, defaultAforoTerms(), [], cov);
  assert.equal(r.ratio, 1.3097);
  assert.equal(r.required, 1.35);
  assert.equal(r.status, 'incumple');
  assert.equal(r.condition?.value, 0.0323);
  assert.equal(r.totals.eligible, 47_673_000);
  assert.ok(Math.abs((r.excess as number) - (47_673_000 - 1.35 * 36_400_000)) < 1);
  // Con IMOR 16 del reporte > 7.5% exige 1.5x.
  const high = computeAforoForPeriod({ ...cut, reported: { ...cut.reported!, imor16: 0.0995 } }, defaultAforoTerms(), [], cov);
  assert.equal(high.required, 1.5);
  // Con deuda de disposiciones, el aforo oficial = colateral del fiduciario ÷ saldo de FinMonitor; la razón del fiduciario queda como referencia.
  const disp = [{ id: 'd', date: '2025-03-07', amount: '52000000', status: 'vigente', payments: [{ id: 'p', amount: '19066666.30', paidAt: '2026-08-31' }] }] as any;
  const live = withLiveDebt({ ...cut, debtSource: 'disposiciones' as const }, disp);
  assert.ok(Math.abs(live.debtBalance - 32_933_333.70) < 0.01);
  const mine = computeAforoForPeriod(live, defaultAforoTerms(), [], cov);
  assert.ok(Math.abs((mine.ratio as number) - 47_673_000 / 32_933_333.70) < 1e-9);
  assert.equal(mine.trusteeRatio, 1.3097);
  assert.equal(mine.status, 'cumple');
});
