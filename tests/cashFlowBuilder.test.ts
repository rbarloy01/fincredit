import assert from 'node:assert/strict';
import test from 'node:test';
import { buildHistoricalCashFlow, defaultAssumptions, projectCashFlow, tapeCollections, type ProjectionAssumptions } from '../src/lib/cashFlowBuilder';
import { buildCashFlowSheets } from '../src/lib/cashFlowExport';

const bal = (name: string, value: number, parent: string | null, role = 'detail') => ({ name, value, parent, role, statementType: 'balance_general' as const });
const er = (name: string, value: number, parent: string | null = null, role = 'detail') => ({ name, value, parent, role, statementType: 'estado_resultados' as const });
const stmt = (periodDate: string, items: any[], period = `acumulado ${periodDate}`) =>
  ({ id: periodDate, clientId: 'cf-test', period, periodDate, fileName: 'x.pdf', uploadDate: '', rawLineItems: items, mappedData: {}, extraAccounts: [] }) as any;

// Balance de una SOFOM con jerarquía: efectivo, cartera, estimación, activo fijo, IVA, acreedores, préstamos por fondeador y capital.
function sofom(o: { cash: number; cartera: number; estim: number; equipo: number; deprec: number; iva: number; cxp: number; hex: number; inversionistas: number; capital: number; aport: number; anteriores: number; ejercicio: number; niYtd: number }, periodDate: string, extra: any[] = []) {
  const circ = o.cash + o.cartera + o.estim + o.iva;
  const fijo = o.equipo + o.deprec;
  const pas = o.cxp + o.hex + o.inversionistas;
  const cap = o.capital + o.aport + o.anteriores + o.ejercicio;
  return stmt(periodDate, [
    bal('Efectivo en caja y bancos', o.cash, 'Activo circulante'),
    bal('Cartera de crédito', o.cartera, 'Activo circulante'),
    bal('Estimación preventiva para riesgos crediticios', o.estim, 'Activo circulante'),
    bal('IVA acreditable', o.iva, 'Activo circulante'),
    bal('Activo circulante', circ, 'Total activo', 'subtotal'),
    bal('Equipo de transporte', o.equipo, 'Inmuebles, maquinaria y equipo, neto'),
    bal('Depreciaciones acumuladas', o.deprec, 'Inmuebles, maquinaria y equipo, neto'),
    bal('Inmuebles, maquinaria y equipo, neto', fijo, 'Total activo', 'subtotal'),
    bal('Total activo', circ + fijo, null, 'total'),
    bal('Otras cuentas por pagar', o.cxp, 'Total pasivo'),
    bal('Acreedores inversionistas', o.inversionistas, 'Total pasivo'),
    bal('Préstamos bancarios y de otros organismos de corto plazo', o.hex, 'Total pasivo'),
    bal('Hexágono Capital', o.hex, 'Préstamos bancarios y de otros organismos de corto plazo'),
    bal('Total pasivo', pas, 'Total pasivo y capital contable', 'subtotal'),
    bal('Capital social', o.capital, 'Total capital contable'),
    bal('Aportaciones para futuros aumentos de capital', o.aport, 'Total capital contable'),
    bal('Utilidades de ejercicios anteriores', o.anteriores, 'Total capital contable'),
    bal('Utilidad del ejercicio', o.ejercicio, 'Total capital contable'),
    bal('Total capital contable', cap, 'Total pasivo y capital contable', 'subtotal'),
    bal('Total pasivo y capital contable', pas + cap, null, 'total'),
    er('Ingresos por intereses', 1000 + Math.abs(o.niYtd) * 3, 'Total de ingresos', 'subtotal'),
    er('Utilidad antes de impuestos', o.niYtd, 'Utilidad neta', 'subtotal'),
    er('Utilidad neta', o.niYtd, null, 'total'),
    ...extra,
  ]);
}

const base = { cash: 100, cartera: 1000, estim: -50, equipo: 200, deprec: -40, iva: 30, cxp: 60, hex: 300, inversionistas: 500, capital: 300, aport: 0, anteriores: 80, ejercicio: 0, niYtd: 0 };

test('flujo construido: utilidad del periodo con ER acumulado (mismo año = resta; previo = cierre anterior = acumulado completo)', () => {
  const dic = sofom({ ...base, ejercicio: 120, niYtd: 120, anteriores: -40 }, '2025-12-31');
  // ene-abr 2026: utilidad acumulada 40; la utilidad 2025 pasa a resultados de ejercicios anteriores.
  const abr = sofom({ ...base, anteriores: 80, ejercicio: 40, niYtd: 40, cash: 110, cartera: 1100, estim: -60, deprec: -45, hex: 340, inversionistas: 505, cxp: 70 }, '2026-01-31');
  // feb: acumulado 55 → utilidad del periodo 15.
  const may = sofom({ ...base, anteriores: 80, ejercicio: 55, niYtd: 55, cash: 125, cartera: 1100, estim: -60, deprec: -45, hex: 340, inversionistas: 505, cxp: 70 }, '2026-02-28');
  const h = buildHistoricalCashFlow([may, dic, abr]);
  assert.equal(h.mode, 'jerarquia');
  assert.deepEqual(h.cuts.map(c => c.label), ['dic-25', 'ene-26', 'feb-26']);
  const [p1, p2] = h.periods;
  assert.equal(p1.netIncomeMode, 'acumulado_completo');
  assert.equal(p1.netIncome, 40);
  assert.equal(p2.netIncomeMode, 'resta_mismo_anio');
  assert.equal(p2.netIncome, 15);
  // dic→abr: 40 + Δestim 10 + deprec 5 − cartera 100 + cxp 10 = −35 op; 0 inversión; +40 Hexágono + 5 inversionistas = 45 fin.
  assert.equal(p1.operating, -35);
  assert.equal(p1.investing, 0);
  assert.equal(p1.financing, 45);
  assert.equal(p1.total, 10);
  assert.equal(p1.cashChange, 10);
  assert.equal(p1.explained.resultsGap, 0);
  assert.equal(p1.unreconciled, 0);
  assert.ok(p1.reconciled);
  // abr→may cuadra exacto.
  assert.equal(p2.total, 15);
  assert.equal(p2.cashChange, 15);
  assert.equal(p2.unreconciled, 0);
  assert.ok(p2.reconciled);
  // Clasificación por jerarquía: Hexágono es deuda por estar bajo "Préstamos bancarios"; el padre no se cuenta dos veces.
  const byName = new Map(h.accounts.map(a => [a.name, a]));
  assert.equal(byName.get('Hexágono Capital')?.category, 'deuda');
  assert.equal(byName.get('Préstamos bancarios y de otros organismos de corto plazo'), undefined);
  assert.equal(byName.get('Acreedores inversionistas')?.category, 'deuda');
  assert.equal(byName.get('Otras cuentas por pagar')?.category, 'capital_trabajo_pasivo');
  assert.equal(byName.get('Depreciaciones acumuladas')?.category, 'depreciacion');
  assert.equal(byName.get('Equipo de transporte')?.category, 'activo_fijo');
  assert.equal(byName.get('Estimación preventiva para riesgos crediticios')?.category, 'estimacion');
  assert.equal(byName.get('Cartera de crédito')?.category, 'cartera');
  assert.equal(byName.get('Efectivo en caja y bancos')?.category, 'efectivo');
  assert.equal(byName.get('IVA acreditable')?.category, 'capital_trabajo_activo');
});

test('resultados acumulados que se mueven sin pasar por el ER: partida no conciliada explicada al peso', () => {
  const dic = sofom({ ...base, ejercicio: 120, niYtd: 120, anteriores: -40 }, '2025-12-31');
  // dic-24 de Ideaconv: los resultados de ejercicios anteriores saltan +120 sin utilidad que los explique.
  const abr = sofom({ ...base, anteriores: 200, ejercicio: 40, niYtd: 40, cash: 230, cartera: 1100, estim: -60, deprec: -45, hex: 340, inversionistas: 505, cxp: 70 }, '2026-01-31');
  const p = buildHistoricalCashFlow([dic, abr]).periods[0];
  assert.equal(p.total, 10);
  assert.equal(p.cashChange, 130);
  assert.equal(p.unreconciled, 120);
  assert.equal(p.explained.resultsGap, 120);
  assert.equal(p.explained.missingData, 0);
  assert.equal(p.reconciled, false);
});

test('saltos de capital aportado: partidas no conciliadas por omisión, financiamiento si el analista lo confirma', () => {
  const a = sofom({ ...base, anteriores: 70, niYtd: 10, ejercicio: 10 }, '2026-05-31');
  const b = sofom({ ...base, anteriores: 70, niYtd: 20, ejercicio: 20, aport: 200, cash: 310 }, '2026-06-30');
  const h = buildHistoricalCashFlow([a, b]);
  const p = h.periods[0];
  assert.equal(p.netIncome, 10);
  assert.equal(p.cashChange, 210);
  assert.equal(p.explained.capitalMoves, 200);
  assert.equal(p.unreconciled, 200);
  assert.equal(p.reconciled, false);
  assert.ok(h.alerts.some(x => x.kind === 'capital'));
  assert.ok(h.alerts.some(x => x.kind === 'no_cuadra' && /capital aportado/.test(x.message)));
  const confirmed = buildHistoricalCashFlow([a, b], { capitalAsFinancing: true }).periods[0];
  assert.equal(confirmed.financing, 200);
  assert.equal(confirmed.unreconciled, 0);
  assert.ok(confirmed.reconciled);
});

test('sin cierre del año entre cortes la utilidad del periodo es "sin dato", nunca un supuesto', () => {
  const a = sofom({ ...base, niYtd: 10, ejercicio: 10 }, '2024-06-30');
  const b = sofom({ ...base, niYtd: 30, ejercicio: 30 }, '2025-06-30');
  const h = buildHistoricalCashFlow([a, b]);
  assert.equal(h.periods[0].netIncome, null);
  assert.equal(h.periods[0].netIncomeMode, 'sin_dato');
  assert.equal(h.periods[0].operating, null);
  assert.equal(h.periods[0].unreconciled, null);
  assert.ok(h.alerts.some(x => x.kind === 'utilidad'));
});

test('solo cortes secuenciales o comparables (mismo mes de otro año); los demás dicen "sin flujo disponible"', () => {
  const ago = sofom({ ...base, anteriores: 70, niYtd: 10, ejercicio: 10 }, '2025-08-31');
  const sep = sofom({ ...base, anteriores: 70, niYtd: 12, ejercicio: 12, cash: 102 }, '2025-09-30');
  const feb = sofom({ ...base, anteriores: 70, niYtd: 5, ejercicio: 5, cash: 95 }, '2026-02-28');
  const sep26 = sofom({ ...base, anteriores: 70, niYtd: 20, ejercicio: 20, cash: 110 }, '2026-09-30');
  const h = buildHistoricalCashFlow([ago, sep, feb]);
  assert.equal(h.periods[0].available, true);                // ago → sep: secuencial
  assert.equal(h.periods[0].total, 2);
  const noFlow = h.periods[1];                                // sep → feb: ni secuencial ni comparable
  assert.equal(noFlow.available, false);
  assert.equal(noFlow.total, null);
  assert.equal(noFlow.cashChange, null);
  assert.equal(noFlow.unreconciled, null);
  assert.deepEqual(noFlow.flows, {});
  assert.ok(h.alerts.some(a => a.periodLabel === 'sep-25 → feb-26' && /Sin flujo disponible: cortes no secuenciales ni comparables/.test(a.message)));
  assert.ok(!h.alerts.some(a => a.periodLabel === 'sep-25 → feb-26' && a.kind === 'no_cuadra'));
  // Mismo mes de otro año: comparable.
  assert.equal(buildHistoricalCashFlow([sep, sep26]).periods[0].available, true);
  const [sheet] = buildCashFlowSheets(h, null, 'Demo');
  assert.ok(sheet.rows.some(r => r[0] === 'Flujo disponible' && r[3] === 'Sin flujo disponible: cortes no secuenciales ni comparables'));
  const cuadre = sheet.rows.find(r => /^CUADRE/.test(String(r[0])))!;
  assert.equal(cuadre[3], 'Sin flujo disponible');
  assert.notEqual(cuadre[2], 'Sin flujo disponible');
});

test('subtotal que no es la suma de sus cuentas: la diferencia queda como renglón propio y el balance cuadra', () => {
  const a = sofom({ ...base, anteriores: 70, niYtd: 10, ejercicio: 10 }, '2026-05-31');
  const b = sofom({ ...base, anteriores: 70, niYtd: 10, ejercicio: 10 }, '2026-06-30');
  const circ = b.rawLineItems.find((i: any) => i.name === 'Activo circulante');
  circ.value += 70;   // el subtotal reportado trae 70 que no están en ninguna cuenta…
  b.rawLineItems.find((i: any) => i.name === 'Total activo').value += 70;
  b.rawLineItems.find((i: any) => i.name === 'Otras cuentas por pagar').value += 70;   // …y el pasivo los compensa
  b.rawLineItems.find((i: any) => i.name === 'Total pasivo').value += 70;
  b.rawLineItems.find((i: any) => i.name === 'Total pasivo y capital contable').value += 70;
  const h = buildHistoricalCashFlow([a, b]);
  const resto = h.accounts.find(x => x.residual);
  assert.ok(resto);
  assert.match(resto!.name, /no desglosada en Activo circulante/);
  assert.deepEqual(resto!.balances, [0, 70]);
  assert.equal(h.periods[0].unreconciled, 0);
});

test('reclasificación dentro del ER acumulado se expone como alerta', () => {
  const a = sofom({ ...base, anteriores: 70, niYtd: 10, ejercicio: 10 }, '2026-06-30', [er('Gastos de administración', -27_000), er('Gastos financieros', -6_000)]);
  const b = sofom({ ...base, anteriores: 70, niYtd: 12, ejercicio: 12, cash: 102 }, '2026-07-31', [er('Gastos de administración', -22_000), er('Gastos financieros', -24_000)]);
  const h = buildHistoricalCashFlow([a, b]);
  const alert = h.alerts.find(x => x.kind === 'reclasificacion');
  assert.ok(alert);
  assert.match(alert!.message, /Gastos de administración/);
});

test('hoja de Excel: subtotales con =SUM, cuadre contra el cambio real en efectivo y validaciones verde/rojo', () => {
  const dic = sofom({ ...base, ejercicio: 120, niYtd: 120, anteriores: -40 }, '2025-12-31');
  const abr = sofom({ ...base, anteriores: 200, ejercicio: 40, niYtd: 40, cash: 230, cartera: 1100, estim: -60, deprec: -45, hex: 340, inversionistas: 505, cxp: 70 }, '2026-01-31');
  const h = buildHistoricalCashFlow([dic, abr]);
  const d = defaultAssumptions({ statements: [dic, abr] }, 12);
  const p = projectCashFlow(d.start, d.assumptions);
  const [hist, proj] = buildCashFlowSheets(h, p, 'Demo', d.sources);
  assert.equal(hist.name, 'Flujo construido');
  assert.equal(proj.name, 'Flujo proyectado');
  const raw = (c: any) => (c && typeof c === 'object' && c.__fmtNum ? c.raw : c);
  const row = (s: typeof hist, label: RegExp) => s.rows.find(r => typeof r[0] === 'string' && label.test(String(r[0]).trim()))!;
  assert.match(String(raw(row(hist, /^Flujo de inversión$/)[2])), /^=SUM\(/);
  assert.match(String(raw(row(hist, /^Flujo de financiamiento$/)[2])), /^=SUM\(/);
  assert.match(String(raw(row(hist, /^Flujo de operación$/)[2])), /SUM\(/);
  assert.match(String(raw(row(hist, /^Utilidad neta del periodo$/)[2])), /^=C\d+$/);   // previo = cierre: acumulado completo
  const cuadre = row(hist, /^CUADRE/);
  assert.match(String(raw(cuadre[2])), /^=IFERROR\(C\d+-C\d+/);
  assert.equal((cuadre[2] as any).result, 120);
  const cuadreRow = hist.rows.indexOf(cuadre) + 1;
  assert.ok(hist.conditionalFormats!.some(cf => cf.ref === `C${cuadreRow}:C${cuadreRow}`));
  assert.ok(row(hist, /^Resultados acumulados del balance − utilidad/));
  assert.ok(row(hist, /^Validación: partidas no conciliadas − total explicado/));
  assert.ok(hist.rows.some(r => /ALERTAS/.test(String(r[0]))));
  // Proyectado: supuestos como valores, todo lo demás fórmulas y validaciones de cierre.
  assert.match(String(raw(row(proj, /^Efectivo final$/)[1])), /^=B\d+\+B\d+$/);
  assert.match(String(raw(row(proj, /^Necesidad de fondeo nuevo \(\+\)$/)[1])), /^=MAX\(0,\$B\$\d+-/);
  assert.ok(row(proj, /^Efectivo final − \(efectivo inicial \+ Σ flujo neto\)$/));
  assert.ok(row(proj, /^DSCR proyectado/));
});

test('proyección: crecimiento de cartera financiado con fondeo nuevo, DSCR y cierre de efectivo', () => {
  const a: ProjectionAssumptions = {
    horizonMonths: 12, portfolioGrowthAnnual: 0, yieldAnnual: 0.24, fundingCostAnnual: 0.12, opexMonthly: 5, opexGrowthAnnual: 0,
    otherIncomeMonthly: 0, creditLossAnnual: 0, taxRate: 0.3, collectionRateMonthly: 0.05, rolloverPct: 0, minCash: 0,
    maturities: [0, 0, 0, 0, 0, 0, 500, 0, 0, 0, 0, 0],
  };
  const p = projectCashFlow({ asOf: '2026-08-31', cash: 100, portfolio: 1000, debt: 800, equity: 300 }, a);
  const m1 = p.months[0];
  assert.equal(m1.label, 'sep-26');
  assert.ok(Math.abs(m1.interestIncome - 20) < 1e-9);    // 1000 × 24% / 12
  assert.ok(Math.abs(m1.interestExpense - 8) < 1e-9);    // 800 × 12% / 12
  assert.ok(Math.abs(m1.taxes - 2.1) < 1e-9);       // (20 − 5 − 8) × 30%
  assert.ok(Math.abs(m1.operatingCashFlow - 4.9) < 1e-9);
  assert.ok(Math.abs((m1.collections ?? 0) - 50) < 1e-9);
  assert.ok(Math.abs((m1.originations ?? 0) - 50) < 1e-9);               // cartera sin crecimiento: se origina lo que se cobra
  // Mes 7 vence 500: el efectivo no alcanza y la diferencia es necesidad de fondeo.
  const m7 = p.months[6];
  assert.equal(m7.maturities, 500);
  assert.ok(m7.newFunding > 0);
  assert.ok(Math.abs(m7.closingCash) < 1e-6);
  assert.ok(Math.abs(p.fundingNeed - m7.newFunding) < 1e-9);
  assert.ok(Math.abs(p.endingCash - (100 + p.months.reduce((s, r) => s + r.netCashFlow, 0))) < 1e-6);
  assert.equal(p.years.length, 1);
  assert.ok(p.years[0].dscr !== null && p.years[0].dscr < 1);   // amortización de 500 > flujo del año
  assert.equal(p.endingCashWithoutFunding, p.endingCash - p.fundingNeed);
});

test('supuestos por defecto salen de la historia; lo que falta se marca "sin dato"', () => {
  const dic = sofom({ ...base, ejercicio: 120, niYtd: 120, anteriores: -40 }, '2025-12-31');
  const ago = sofom({ ...base, anteriores: 80, ejercicio: 40, niYtd: 40, cartera: 1210 }, '2026-08-31');
  const d = defaultAssumptions({ statements: [dic, ago] });
  assert.equal(d.start.portfolio, 1210);
  assert.equal(d.start.cash, 100);
  const growth = d.sources.find(s => s.key === 'portfolioGrowthAnnual')!;
  assert.equal(growth.missing, false);                                  // dic-25 está a 8 meses (≥ 6)
  assert.ok(Math.abs(d.assumptions.portfolioGrowthAnnual - (Math.pow(1.21, 12 / 8) - 1)) < 1e-9);
  assert.equal(d.sources.find(s => s.key === 'maturities')!.missing, true);
  assert.equal(d.assumptions.maturities, null);
  assert.equal(d.assumptions.collectionRateMonthly, null);
});

test('cobranza del loan tape: solo cartera vigente, capital lineal a vencimiento', () => {
  const asOf = new Date('2026-08-31T00:00:00');
  const rows: any[] = [
    { outstanding_balance: 1200, days_overdue: 0, interest_rate: 0.24, end_date: '2027-08-31' },
    { outstanding_balance: 500, days_overdue: 120, interest_rate: 0.24, end_date: '2027-08-31' },   // vencida: no cobra
  ];
  const c = tapeCollections(rows, asOf, 24)!;
  assert.equal(c.balance, 1700);
  assert.equal(c.performing, 1200);
  assert.ok(Math.abs(c.principal[1] - 100) < 1e-9);
  assert.ok(Math.abs(c.interest[1] - 24) < 1e-9);
  assert.ok(Math.abs((c.monthlyPrincipalRate ?? 0) - 1200 / 12 / 1200) < 1e-3);
});
