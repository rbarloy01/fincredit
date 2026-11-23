import test from 'node:test';
import assert from 'node:assert/strict';
import type { Covenant_DB } from '../src/db';
import { computeAforo, defaultAforoTerms, type AforoCut } from '../src/lib/aforo';
import { computeAforoForPeriod, withAforoPeriodRules } from '../src/lib/aforoPeriodRules';
import { covenantGateForCut, resolveAforoTier, validateStrictRatio, manualGate } from '../src/lib/aforoTiers';
import { matchPledgeBook, parsePledgeInput, pledgeBookFromLegacyCut, pledgedCollateral, pledgeEntryFromRow, activePledges, touchPledgeBook } from '../src/lib/aforoPledgeBook';
import { facilityDebtAt } from '../src/lib/aforoDebt';
import { pledgedPortfolioProfile } from '../src/lib/aforoProfile';

const loan = (loan_id: string, outstanding_balance: number, extra: Record<string, unknown> = {}) =>
  ({ loan_id, client: `Cliente ${loan_id}`, outstanding_balance, days_overdue: 0, file_date: '2026-10-31', loan_status: 'Vigente', amount: null, start_date: '2026-01-01', end_date: '2028-01-01', ...extra }) as any;

// ── Niveles de aforo ───────────────────────────────────────────────────────────────────────────────────────────────
const aforoCov = { id: 'aforo', transactionId: 'tx', clientId: 'c', type: 'financial', name: 'Aforo', formula: 'aforo:facility', threshold: '1.2', operator: 'gte' } as Covenant_DB;
const terms = { ...defaultAforoTerms(), requiredRatio: 1.2, maxDpdEligible: 30, strictRatio: 1.5 };
const capemCut = (extra: Partial<AforoCut> = {}): AforoCut => ({
  id: 'oct', transactionId: 'tx', cutoff: '2026-10-31', debtBalance: 50_000_000, createdAt: '',
  tapeSnapshot: [loan('1', 67_179_202.31)], ...extra,
});

test('niveles: con covenants en cumplimiento se exige el aforo laxo; si alguno falla, el estricto', () => {
  const ok = computeAforoForPeriod(capemCut(), terms, [], aforoCov, { status: 'cumplen', source: 'auto', statementDate: '2026-06-30', failing: [], missing: [], passing: ['ICAP'] });
  assert.equal(ok.required, 1.2);
  assert.equal(ok.tier?.applied, 'laxo');
  assert.equal(ok.status, 'cumple');
  const ko = computeAforoForPeriod(capemCut(), terms, [], aforoCov, { status: 'incumplen', source: 'auto', statementDate: '2026-06-30', failing: ['ICAP'], missing: [], passing: [] });
  assert.equal(ko.required, 1.5);
  assert.equal(ko.tier?.applied, 'estricto');
  assert.equal(ko.status, 'incumple');
  assert.equal(ko.requiredCollateral, 75_000_000);
  assert.equal(Number(ko.ratio!.toFixed(4)), 1.3436);
});

test('niveles CAPEM: covenants sin confirmar → se exige 1.50x y el corte de oct-26 (1.34x) incumple, como el cálculo manual', () => {
  const r = computeAforoForPeriod(capemCut(), terms, [], aforoCov, { status: 'sin_dato', source: 'auto', statementDate: '2026-06-30', failing: [], missing: ['ICAP'], passing: [] });
  assert.equal(r.required, 1.5);
  assert.equal(r.status, 'incumple');
  // El analista confirma en el corte que los covenants cumplen → 1.20x.
  const confirmed = computeAforoForPeriod(capemCut({ covenantGateOverride: 'cumplen' }), terms, [], aforoCov, { status: 'sin_dato', source: 'auto', statementDate: null, failing: [], missing: ['ICAP'], passing: [] });
  assert.equal(confirmed.required, 1.2);
  assert.equal(confirmed.status, 'cumple');
  assert.equal(confirmed.tier?.gate?.source, 'manual');
});

test('niveles: el laxo sale de la vigencia del corte; sin aforo estricto hay un solo nivel', () => {
  const ruled = { ...aforoCov, formulaByPeriod: withAforoPeriodRules(aforoCov, [{ id: 'r', name: 'Niveles', from: '2026-06', to: '', months: Array.from({ length: 12 }, (_, i) => i + 1), applies: true, operator: 'gte', threshold: '1.25', level2: '' }]) };
  const gateOk = { status: 'cumplen' as const, source: 'auto' as const, statementDate: null, failing: [], missing: [], passing: [] };
  assert.equal(computeAforoForPeriod(capemCut(), terms, [], ruled, gateOk).required, 1.25);
  assert.equal(computeAforoForPeriod(capemCut(), terms, [], ruled, { ...gateOk, status: 'incumplen' }).required, 1.5);
  const single = computeAforoForPeriod(capemCut(), { ...terms, strictRatio: null }, [], aforoCov, { ...gateOk, status: 'incumplen' });
  assert.equal(single.required, 1.2);
  assert.equal(resolveAforoTier(1.2, null, 'gte', null).applied, 'laxo');
  assert.equal(validateStrictRatio(1.2, 1.1, 'gte'), 'El aforo estricto debe ser mayor que el laxo.');
  assert.equal(validateStrictRatio(1.2, 1.5, 'gte'), null);
  assert.equal(manualGate('cumplen').status, 'cumplen');
});

test('covenants de la facility: incumple uno → incumplen; sin estado financiero → sin dato; la bitácora del mes prevalece', () => {
  const fin = (id: string, formula: string, threshold: string, extra: Partial<Covenant_DB> = {}) => ({ id, clientId: 'c', transactionId: 'tx', type: 'financial', name: id, formula, operator: 'gte', threshold, description: 'Unidad de medición: veces', ...extra }) as Covenant_DB;
  const stmt = { id: 's', clientId: 'c', period: 'jun 26', periodDate: '2026-06-30', rawLineItems: [], mappedData: {}, extraAccounts: [] } as any;
  const covenants = [aforoCov, fin('liquidez', 'expr:["num:2"]', '1.1'), fin('cobertura', 'expr:["num:1"]', '1.2'), fin('otra-tx', 'expr:["num:0"]', '1', { transactionId: 'otra' })];
  const gate = covenantGateForCut({ covenants, statements: [stmt], transactionId: 'tx', cutoff: '2026-10-31' });
  assert.equal(gate.status, 'incumplen');
  assert.deepEqual(gate.failing, ['cobertura']);
  assert.deepEqual(gate.passing, ['liquidez']);
  assert.equal(gate.statementDate, '2026-06-30');
  // Un estado posterior al corte no se usa.
  assert.equal(covenantGateForCut({ covenants, statements: [{ ...stmt, periodDate: '2026-11-30' }], transactionId: 'tx', cutoff: '2026-10-31' }).status, 'sin_dato');
  // Revisión del analista en la bitácora del mes: cobertura cumple → todos cumplen.
  const log = { cobertura: { '2026-10': { status: 'cumple' as const, source: 'manual' as const, userName: 'x', updatedAt: '' } } };
  assert.equal(covenantGateForCut({ covenants, statements: [stmt], log, transactionId: 'tx', cutoff: '2026-10-31' }).status, 'cumplen');
  // Una obligación de hacer incumplida en el mes también activa el estricto.
  const hacer = { id: 'h', clientId: 'c', transactionId: 'tx', type: 'affirmative', name: 'Entregar EEFF', formula: '', operator: 'none', threshold: '' } as any;
  const log2 = { ...log, h: { '2026-10': { status: 'incumple' as const, source: 'manual' as const, userName: 'x', updatedAt: '' } } };
  assert.equal(covenantGateForCut({ covenants: [...covenants, hacer], statements: [stmt], log: log2, transactionId: 'tx', cutoff: '2026-10-31' }).status, 'incumplen');
});

// ── Prenda parcial ─────────────────────────────────────────────────────────────────────────────────────────────────
test('prenda parcial: el aforo usa el monto prendado, no el saldo total', () => {
  assert.equal(pledgedCollateral({ pledgedPct: 0.6 }, 1000), 600);
  assert.equal(pledgedCollateral({ pledgedAmount: 400 }, 1000), 400);
  assert.equal(pledgedCollateral({ pledgedAmount: 400 }, 300), 300);   // amortizó por debajo del monto prendado
  assert.equal(pledgedCollateral({}, 1000), 1000);
  assert.deepEqual(parsePledgeInput('60%'), { pledgedPct: 0.6, pledgedAmount: null });
  assert.deepEqual(parsePledgeInput('$250,000'), { pledgedPct: null, pledgedAmount: 250000 });
  assert.deepEqual(parsePledgeInput('100%'), { pledgedPct: null, pledgedAmount: null });
  assert.equal(parsePledgeInput('-3'), null);

  const rows = [loan('A', 1000), loan('B', 2000), loan('C', 500)];
  const book = [pledgeEntryFromRow(rows[0], '2026-10-31', { pledgedPct: 0.5 }), pledgeEntryFromRow(rows[1], '2026-10-31', { pledgedAmount: 1500 }), pledgeEntryFromRow(rows[2], '2026-10-31')];
  const cut: AforoCut = { id: 'x', transactionId: 'tx', cutoff: '2026-10-31', debtBalance: 2000, createdAt: '', pledged: book };
  const r = computeAforo(cut, { ...defaultAforoTerms(), requiredRatio: 1.2 }, rows);
  assert.equal(r.mode, 'seleccion');
  assert.equal(r.totals.eligible, 500 + 1500 + 500);
  assert.equal(r.ratio, 1.25);
  assert.equal(r.rows.find(x => x.loanId === 'A')?.tapeBalance, 1000);
  assert.equal(r.rows.find(x => x.loanId === 'A')?.collateral, 500);
});

// ── Cartera prendada guardada y cruzada cada mes ───────────────────────────────────────────────────────────────────
test('cartera prendada: se cruza sola contra el tape del mes; los que desaparecen o se liquidan se marcan y aportan 0', () => {
  const oct = [loan('A', 1000), loan('B', 2000), loan('C', 500)];
  const book = oct.map(r => pledgeEntryFromRow(r, '2026-10-31'));
  const nov = [{ ...oct[0], outstanding_balance: 900, file_date: '2026-11-30' }, { ...oct[2], outstanding_balance: 0, loan_status: 'Liquidado', file_date: '2026-11-30' }, loan('Z', 9999, { file_date: '2026-11-30' })];
  const m = matchPledgeBook(book, nov);
  assert.deepEqual(m.map(x => x.status), ['encontrado', 'no_aparece', 'liquidado']);
  assert.deepEqual(m.map(x => x.collateral), [900, 0, 0]);
  const cut: AforoCut = { id: 'n', transactionId: 'tx', cutoff: '2026-11-30', debtBalance: 600, createdAt: '', pledged: book };
  const r = computeAforo(cut, defaultAforoTerms(), nov);
  assert.equal(r.totals.eligible, 900);                 // Z no está prendado
  assert.equal(r.totals.missing, 1);
  assert.equal(r.rows.find(x => x.loanId === 'B')?.status, 'no_aparece');
  assert.equal(r.rows.find(x => x.loanId === 'C')?.status, 'sin_saldo');
  // Dar de baja B desde noviembre: no cuenta en noviembre, pero sí en el corte de octubre.
  const withdrawn = book.map(e => e.loanId === 'B' ? { ...e, removedAt: '2026-11-30' } : e);
  assert.equal(activePledges(withdrawn, '2026-11-30').length, 2);
  assert.equal(activePledges(withdrawn, '2026-10-31').length, 3);
  assert.equal(touchPledgeBook(book, m, '2026-11-30').find(e => e.loanId === 'A')?.lastSeen, '2026-11-30');
});

test('cartera prendada sin ID: se cruza por huella (cliente, fechas, monto)', () => {
  const noId = (client: string, amount: number, bal: number, date: string) => ({ loan_id: null, client, amount, outstanding_balance: bal, days_overdue: 0, file_date: date, loan_status: 'Vigente', start_date: '2026-01-15', end_date: '2028-01-15' }) as any;
  const book = [pledgeEntryFromRow(noId('Uno SA', 1000, 800, '2026-10-31'), '2026-10-31')];
  const m = matchPledgeBook(book, [noId('Uno SA', 1000, 700, '2026-11-30'), noId('Dos SA', 5000, 4000, '2026-11-30')]);
  assert.equal(m[0].status, 'encontrado');
  assert.equal(m[0].balance, 700);
});

test('la selección de un corte anterior se convierte en cartera prendada', () => {
  const snap = [loan('A', 1), loan('B', 2), loan('C', 3)];
  const book = pledgeBookFromLegacyCut({ cutoff: '2026-10-31', selectedLoanIndexes: [0, 2], tapeSnapshot: snap });
  assert.deepEqual(book.map(e => e.loanId), ['A', 'C']);
  assert.equal(new Set(book.map(e => e.key)).size, 2);
});

// ── Saldo de la deuda automático ───────────────────────────────────────────────────────────────────────────────────
test('deuda al corte: Σ disposiciones a la fecha menos pagos de capital pagados a esa fecha', () => {
  const d = (id: string, date: string, amount: string, extra: Record<string, unknown> = {}) => ({ id, date, amount, currency: 'MXN', notes: '', ...extra }) as any;
  const dispositions = [
    d('1', '2026-06-09', '10,000,000', { payments: [{ id: 'p1', dueDate: '2026-09-30', amount: '1000000', paidAt: '2026-09-30' }, { id: 'p2', dueDate: '2026-11-30', amount: '1000000', paidAt: '2026-11-30' }] }),
    d('2', '2026-07-31', '11500000'),
    d('3', '2026-10-21', '13500000'),
    d('4', '2026-11-05', '15000000'),                                                     // posterior al corte
    d('5', '2026-06-01', '2000000', { status: 'pagada', closedAt: '2026-08-31' }),        // cerrada antes
    d('6', '2026-06-01', '3000000', { status: 'pagada', closedAt: '2026-12-15' }),        // cerrada después
  ];
  const r = facilityDebtAt(dispositions, '2026-10-31');
  assert.equal(r.debt, 9_000_000 + 11_500_000 + 13_500_000 + 0 + 3_000_000);
  assert.equal(r.lines.length, 5);
  assert.equal(facilityDebtAt(dispositions, '2026-12-31').debt, 8_000_000 + 11_500_000 + 13_500_000 + 15_000_000);
  assert.equal(facilityDebtAt([], '2026-10-31').debt, null);
  const noClose = facilityDebtAt([d('x', '2026-01-01', '100', { status: 'terminada' })], '2026-10-31');
  assert.equal(noClose.debt, 0);
  assert.equal(noClose.warnings.length, 1);
});

// ── Perfil de la cartera prendada ──────────────────────────────────────────────────────────────────────────────────
test('perfil: estado, tasa y plazo ponderados por colateral, buckets y mora previa del crédito o del cliente', () => {
  const rows = [
    { row: loan('A', 0, { state: 'SINALOA', interest_rate: 0.24, term_months: 24, end_date: '2027-10-31', days_overdue: 0 }), collateral: 300 },
    { row: loan('B', 0, { state: 'Jalisco', interest_rate: 26, start_date: '2026-01-01', end_date: '2030-01-01', days_overdue: 45, client: 'Cliente X' }), collateral: 100 },
    { row: loan('C', 0, { state: null, interest_rate: null, days_overdue: null }), collateral: 100 },
  ];
  const history = [
    loan('A', 1, { file_date: '2026-08-31', days_overdue: 95 }),
    loan('Q', 1, { file_date: '2026-09-30', days_overdue: 40, client: 'Cliente X' }),
    loan('B', 1, { file_date: '2026-11-30', days_overdue: 200 }),       // posterior: no cuenta
  ];
  const p = pledgedPortfolioProfile(rows, '2026-10-31', history);
  assert.equal(p.collateral, 500);
  assert.equal(p.byState[0].name, 'Sinaloa');
  assert.equal(p.byState[0].pct, 0.6);
  assert.equal(p.byState.find(s => s.name === 'Sin dato')?.collateral, 100);
  assert.equal(Number(p.rate.weighted!.toFixed(4)), 0.245);            // (0.24·300 + 0.26·100) / 400
  assert.equal(p.term.weightedMonths !== null && p.term.weightedMonths > 24, true);
  assert.ok(p.term.weightedRemainingMonths! > 17 && p.term.weightedRemainingMonths! < 18);   // (12·300 + 38·100 + 14·100) / 500
  assert.equal(p.buckets.find(b => b.label === '31-60')?.collateral, 100);
  assert.equal(p.buckets.find(b => b.label === 'Sin dato')?.count, 1);
  assert.deepEqual(p.prior.loans.map(x => [x.loanId, x.maxDpd]), [['A', 95]]);
  assert.deepEqual(p.prior.clients.map(x => [x.client, x.otherLoanId]), [['Cliente X', 'Q']]);
  assert.deepEqual(p.prior.cutsChecked, ['2026-08-31', '2026-09-30']);
});

// ── Prenda por ampliaciones y captura explícita ───────────────────────────────────────────────────────────────────
import { pledgeFromMode, pledgeTranches } from '../src/lib/aforoPledgeBook';
import { loadAforo } from '../src/lib/aforo';
import { db } from '../src/db';

test('prenda por ampliaciones: cada crédito cuenta desde su fecha de prenda; los cortes previos no lo incluyen', () => {
  const rows = (date: string) => [loan('A', 1000, { file_date: date }), loan('B', 2000, { file_date: date })];
  const book = [
    pledgeEntryFromRow(rows('2026-08-31')[0], '2026-08-31', { effectiveFrom: '2026-06-09', tranche: 'Contrato de prenda' }),
    pledgeEntryFromRow(rows('2026-10-31')[1], '2026-10-31', { effectiveFrom: '2026-10-07', tranche: 'Ampliación 07-10-2026' }),
  ];
  const at = (cutoff: string) => computeAforo({ id: cutoff, transactionId: 'tx', cutoff, debtBalance: 1000, createdAt: '', pledged: book }, defaultAforoTerms(), rows(cutoff));
  assert.equal(at('2026-09-30').totals.eligible, 1000);   // la ampliación de octubre aún no existe
  assert.equal(at('2026-10-31').totals.eligible, 3000);
  assert.deepEqual(pledgeTranches(book).map(t => [t.from, t.label, t.count]), [['2026-06-09', 'Contrato de prenda', 1], ['2026-10-07', 'Ampliación 07-10-2026', 1]]);
});

test('prenda con tipo explícito: % del saldo o monto tope, sin adivinar', () => {
  assert.deepEqual(pledgeFromMode('pct', '75'), { pledgedPct: 0.75, pledgedAmount: null });
  assert.deepEqual(pledgeFromMode('pct', '75%'), { pledgedPct: 0.75, pledgedAmount: null });
  assert.deepEqual(pledgeFromMode('pct', '100'), { pledgedPct: null, pledgedAmount: null });
  assert.equal(pledgeFromMode('pct', '120'), null);
  assert.deepEqual(pledgeFromMode('monto', '75'), { pledgedPct: null, pledgedAmount: 75 });
  assert.deepEqual(pledgeFromMode('monto', '$1,500,000'), { pledgedPct: null, pledgedAmount: 1500000 });
  assert.deepEqual(pledgeFromMode('total', ''), { pledgedPct: null, pledgedAmount: null });
});

test('al recargar se conserva la cartera prendada guardada', async () => {
  const original = (db as any).getClientSetting;
  (db as any).getClientSetting = async () => ({ terms: {}, cuts: [], books: { tx: [{ key: 'k', loanId: '1', client: 'X', addedAt: '2026-10-31' }] } });
  try {
    const store = await loadAforo('c');
    assert.equal(store.books?.tx?.length, 1);
  } finally { (db as any).getClientSetting = original; }
});

test('perfil: vencimientos por año, rangos de tasa, top clientes y colateral por acta', () => {
  const rows = [
    { row: loan('A', 0, { interest_rate: 0.24, end_date: '2028-05-01', client: 'Uno' }), collateral: 300, tranche: '2026-06-09 · Contrato' },
    { row: loan('B', 0, { interest_rate: 0.31, end_date: '2029-01-01', client: 'Dos' }), collateral: 100, tranche: '2026-10-14 · Ampliación' },
    { row: loan('C', 0, { interest_rate: null, end_date: null, client: 'Uno' }), collateral: 100, tranche: '2026-06-09 · Contrato' },
  ];
  const p = pledgedPortfolioProfile(rows, '2026-10-31');
  assert.deepEqual(p.maturities.map(m => [m.label, m.collateral]), [['2028', 300], ['2029', 100], ['Sin dato', 100]]);
  assert.deepEqual(p.rateBands.map(b => [b.label, b.collateral]), [['22% – 26%', 300], ['≥ 30%', 100], ['Sin dato', 100]]);
  assert.deepEqual(p.topClients.map(c => [c.label, c.collateral]), [['Uno', 400], ['Dos', 100]]);
  assert.deepEqual(p.tranches.map(t => [t.label, t.pct]), [['2026-06-09 · Contrato', 0.8], ['2026-10-14 · Ampliación', 0.2]]);
});

// ── Criterios de elegibilidad ────────────────────────────────────────────────────────────────────────────────────
import { evaluateEligibility, parsePct } from '../src/lib/aforoEligibility';

test('criterios por crédito: estado, producto, tasa, plazo y saldo excluyen el crédito y dicen por qué', () => {
  const rows = [
    loan('A', 1000, { state: 'Jalisco', loan_type: 'SIMPLE', interest_rate: 0.24, end_date: '2028-10-31' }),
    loan('B', 1000, { state: 'Sonora', loan_type: 'SIMPLE', interest_rate: 0.24, end_date: '2028-10-31' }),
    loan('C', 1000, { state: 'Jalisco', loan_type: 'PUENTE', interest_rate: 0.24, end_date: '2028-10-31' }),
    loan('D', 1000, { state: 'Jalisco', loan_type: 'SIMPLE', interest_rate: 0.15, end_date: '2028-10-31' }),
    loan('E', 1000, { state: 'Jalisco', loan_type: 'SIMPLE', interest_rate: 0.24, end_date: '2035-10-31' }),
    loan('F', 1000, { state: null, loan_type: 'SIMPLE', interest_rate: 0.24, end_date: '2028-10-31' }),
  ];
  const cut: AforoCut = { id: 'x', transactionId: 'tx', cutoff: '2026-10-31', debtBalance: 1000, createdAt: '' };
  const r = computeAforo(cut, { ...defaultAforoTerms(), requiredRatio: 1.2, criteria: { allowedStates: ['MX-JAL'], allowedProducts: ['simple'], minRate: 0.18, maxRemainingMonths: 60 } }, rows);
  assert.equal(r.totals.eligible, 1000);
  assert.equal(r.totals.ineligibleCriteria, 5000);
  const why = Object.fromEntries(r.rows.map(x => [x.loanId, x.reason || x.status]));
  assert.equal(why.A, 'elegible');
  assert.match(why.B, /Estado no permitido \(Sonora\)/);
  assert.match(why.C, /Producto no permitido/);
  assert.match(why.D, /Tasa 15.00% < 18.00%/);
  assert.match(why.E, /Plazo remanente/);
  assert.equal(why.F, 'Estado sin dato');
  assert.equal(r.eligibilityChecks?.every(c => c.id === 'estados' || c.id === 'productos' || c.id === 'tasa' || c.id === 'plazo'), true);
  assert.equal(r.eligibilityChecks?.filter(c => !c.ok).length, 4);
});

test('concentración: solo se descuenta el exceso sobre el límite por estado y por cliente', () => {
  const rows = [
    loan('A', 600, { state: 'Jalisco', client: 'Uno' }), loan('B', 200, { state: 'Sinaloa', client: 'Dos' }), loan('C', 200, { state: 'CDMX', client: 'Tres' }),
  ];
  const cut: AforoCut = { id: 'x', transactionId: 'tx', cutoff: '2026-10-31', debtBalance: 500, createdAt: '' };
  const r = computeAforo(cut, { ...defaultAforoTerms(), requiredRatio: 1.2, criteria: { maxStatePct: 0.4 } }, rows);
  assert.equal(r.totals.concentrationExcess, 200);       // Jalisco 600 − 40% × 1,000
  assert.equal(r.totals.eligible, 800);
  assert.equal(r.rows.find(x => x.loanId === 'A')?.concentrationHaircut, 200);
  assert.equal(r.eligibilityChecks?.[0].ok, false);
  const jal = computeAforo(cut, { ...defaultAforoTerms(), criteria: { stateLimits: { 'MX-JAL': 0.7 }, maxClientPct: 0.5 } }, rows);
  assert.equal(jal.totals.concentrationExcess, 100);     // Jalisco ok (60% ≤ 70%); cliente Uno 600 − 500
  assert.deepEqual(jal.eligibilityChecks?.map(c => c.ok), [true, false]);
  assert.equal(parsePct('40'), 0.4);
  assert.equal(parsePct('0.4'), 0.4);
  assert.equal(parsePct('140'), null);
  assert.equal(evaluateEligibility([], {}, '2026-10-31').checks.length, 0);
});

test('los criterios vigentes aplican también a cortes guardados antes', () => {
  const rows = [loan('A', 1000, { state: 'Sonora' })];
  const cut: AforoCut = { id: 'x', transactionId: 'tx', cutoff: '2026-10-31', debtBalance: 500, createdAt: '', termsSnapshot: { ...defaultAforoTerms(), requiredRatio: 1.2 }, tapeSnapshot: rows };
  const r = computeAforoForPeriod(cut, { ...defaultAforoTerms(), requiredRatio: 1.2, criteria: { allowedStates: ['MX-JAL'] } }, []);
  assert.equal(r.totals.eligible, 0);
});

test('contrato CAPEM: tope de $8 M sobre el monto prendado y $7.5 M por cliente desde el día 90', () => {
  const rows = [loan('9137', 10_000_000, { client: 'RF' }), loan('A', 5_000_000, { client: 'Uno' }), loan('B', 4_000_000, { client: 'Uno' })];
  const book = [pledgeEntryFromRow(rows[0], '2026-10-31', { pledgedAmount: 7_500_000 }), pledgeEntryFromRow(rows[1], '2026-10-31'), pledgeEntryFromRow(rows[2], '2026-10-31')];
  const criteria = { maxLoanBalance: 8_000_000, maxClientAmount: 7_500_000, maxClientFrom: '2026-09-07' };
  const at = (cutoff: string) => computeAforo({ id: cutoff, transactionId: 'tx', cutoff, debtBalance: 10_000_000, createdAt: '', pledged: book }, { ...defaultAforoTerms(), criteria }, rows.map(r => ({ ...r, file_date: cutoff })));
  const oct = at('2026-10-31');
  assert.equal(oct.rows.find(x => x.loanId === '9137')?.status, 'elegible');      // 7.5 M prendados ≤ 8 M
  assert.equal(oct.totals.concentrationExcess, 1_500_000);                         // Uno: 9 M − 7.5 M
  assert.equal(oct.totals.eligible, 15_000_000);
  assert.equal(at('2026-08-31').totals.concentrationExcess, 0);                    // antes del día 90
});

import { aforoMonths, monthLabel } from '../src/lib/aforoTimeline';
test('línea de tiempo: meses calculados, por calcular (hay tape) y sin dato desde el inicio de la prenda', () => {
  const months = aforoMonths(['2026-06-09'], [{ id: 'o', cutoff: '2026-10-31' }, { id: 'a', cutoff: '2026-08-31' }], ['2026-08-31', '2026-09-30', '2026-10-31', '2023-07-31']);
  assert.deepEqual(months.map(m => [m.month, m.status]), [['2026-06', 'sin_tape'], ['2026-07', 'sin_tape'], ['2026-08', 'calculado'], ['2026-09', 'pendiente'], ['2026-10', 'calculado']]);
  assert.equal(months[3].tapeCutoff, '2026-09-30');
  assert.equal(monthLabel('2026-09'), 'sep-26');
  assert.deepEqual(aforoMonths([], [], []), []);
});

test('límite por producto: reestructuras ≤ 25% del colateral elegible, se descuenta el exceso', () => {
  const rows = [loan('A', 600, { loan_type: 'SIMPLE' }), loan('B', 400, { loan_type: 'REESTRUCTURA' }), loan('C', 100, { loan_type: null })];
  const cut: AforoCut = { id: 'x', transactionId: 'tx', cutoff: '2026-10-31', debtBalance: 500, createdAt: '' };
  const r = computeAforo(cut, { ...defaultAforoTerms(), criteria: { productLimits: { REESTRUCTURA: 0.25 } } }, rows);
  assert.equal(Number(r.totals.concentrationExcess!.toFixed(2)), 125);   // 400 − 25% × 1,100
  assert.equal(r.eligibilityChecks?.[0].label, 'Concentración máxima en REESTRUCTURA');
  assert.equal(r.eligibilityChecks?.[0].ok, false);
});

test('límite por producto sin columna de producto en el tape: «sin dato», no «cumple»', () => {
  const rows = [loan('A', 600, { loan_type: null }), loan('B', 400, { loan_type: null })];
  const r = computeAforo({ id: 'x', transactionId: 'tx', cutoff: '2026-06-30', debtBalance: 500, createdAt: '' } as AforoCut, { ...defaultAforoTerms(), criteria: { productLimits: { REESTRUCTURA: 0.25 } } }, rows.map(x => ({ ...x, file_date: '2026-06-30' })));
  assert.equal(r.eligibilityChecks?.[0].unknown, true);
  assert.equal(r.totals.eligible, 1000);
});

import { formatAforoX } from '../src/lib/aforoMonitoring';
test('el aforo se muestra siempre como #.##x', () => {
  assert.equal(formatAforoX('124.71%'), '1.25x');
  assert.equal(formatAforoX('1.2'), '1.20x');
  assert.equal(formatAforoX('1.2936x'), '1.29x');
  assert.equal(formatAforoX(1.4425), '1.44x');
  assert.equal(formatAforoX(''), '—');
  assert.equal(formatAforoX('N/D'), 'N/D');
});
