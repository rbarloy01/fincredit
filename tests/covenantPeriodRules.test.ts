import assert from 'node:assert/strict';
import test from 'node:test';
import type { Covenant_DB, FinancialStatement_DB } from '../src/db';
import { covenantPeriodRules, withCovenantPeriodRules, validateCovenantPeriodRules, type CovenantPeriodRule } from '../src/lib/covenantPeriodRules';
import { evaluateCovenantAuto, evaluateCovenantForStatement, covenantPerformanceHistory } from '../src/lib/financialMetrics';
import { historicalCovenantResult } from '../src/lib/covenantPerformanceReport';
import { facilityFinancialSignal } from '../src/lib/facilityFinancialSignal';
import { forecastCovenant } from '../src/lib/covenantForecastModel';
import { buildCovenantsCalculados, buildMonitoreo, buildCovenantTraceability } from '../src/lib/export';
import { buildCovenantMatrix, buildEvents, type LifeRow } from '../src/lib/lifecycleTimeline';
import { db } from '../src/db';
import { supabase } from '../src/lib/supabase';
import { buildFavoriteInsights, indicatorKey } from '../src/lib/indicatorInsights';

const base: Covenant_DB = { id: 'cov', clientId: 'c', transactionId: 'tx', name: 'ICAP', type: 'financial', formula: 'ratio:equity/totalAssets', operator: 'gte', threshold: '0.30', description: 'Unidad de medición: porcentaje.', isCustom: true, createdAt: '' };
const rule: CovenantPeriodRule = { id: 'r1', name: 'Primer semestre', from: '2025-01', to: '2025-06', months: Array.from({ length: 12 }, (_, i) => i + 1), applies: true, operator: 'gte', threshold: '0.35', level2: '0.25' };
const withRules = (...rules: CovenantPeriodRule[]) => ({ ...base, formulaByPeriod: withCovenantPeriodRules(base, rules) });
function stmt(date: string, equity = 28): FinancialStatement_DB {
  return { id: date, clientId: 'c', period: date, periodDate: date, fileName: '', uploadDate: '', extraAccounts: [], mappedData: {} as FinancialStatement_DB['mappedData'], rawLineItems: [
    { name: 'Capital contable', value: equity, statementType: 'balance_general' },
    { name: 'Total activo', value: 100, statementType: 'balance_general' },
    { name: 'Pasivo total', value: 50, statementType: 'balance_general' },
  ] };
}

test('sin reglas conserva resultados; los extremos de vigencia son inclusivos y fuera aplica la global', () => {
  const configured = withRules(rule);
  for (const date of ['2024-12-31', '2025-07-31']) assert.deepEqual(evaluateCovenantForStatement(configured, stmt(date)), { ...evaluateCovenantForStatement(base, stmt(date)), rule: undefined });
  for (const date of ['2025-01-01', '2025-06-30']) {
    const result = evaluateCovenantForStatement(configured, stmt(date));
    assert.equal(result.status, 'incumple');
    assert.equal(result.breachLevel, 1);
    assert.equal(result.rule?.id, rule.id);
  }
});

test('dos niveles distinguen gravedad y respetan igualdad y operadores estrictos', () => {
  for (const [operator, first, second, values] of [
    ['gte', '0.35', '0.25', [[40, undefined], [35, undefined], [30, 1], [25, 1], [24, 2]]],
    ['gt', '0.35', '0.25', [[35, 1], [25, 2]]],
    ['lte', '0.35', '0.45', [[30, undefined], [35, undefined], [40, 1], [45, 1], [46, 2]]],
    ['lt', '0.35', '0.45', [[35, 1], [45, 2]]],
  ] as const) {
    const configured = withRules({ ...rule, operator, threshold: first, level2: second });
    for (const [value, level] of values) assert.equal(evaluateCovenantForStatement(configured, stmt('2025-03-31', value)).breachLevel, level, `${operator} ${value}`);
  }
});

test('meses excluidos y vigencia no aplicable nunca se presentan como cumplimiento ni falta de datos', () => {
  const configured = withRules({ ...rule, months: [3, 6] });
  assert.equal(evaluateCovenantAuto(configured, [stmt('2025-02-28')]).status, 'no_aplica');
  assert.equal(evaluateCovenantAuto({ ...configured, complianceStatus: 'manual:incumple' }, [stmt('2025-02-28')]).status, 'no_aplica');
  assert.equal(evaluateCovenantAuto(configured, [stmt('2025-03-31')]).status, 'incumple');
  assert.equal(evaluateCovenantForStatement(withRules({ ...rule, applies: false }), stmt('2025-03-31')).status, 'no_aplica');
});

test('cada corte usa su fórmula; la excepción de un periodo tiene prioridad y eliminarla restituye la vigencia', () => {
  const configured = withRules({ ...rule, formula: 'ratio:equity/totalLiabilities' });
  assert.equal(evaluateCovenantForStatement(configured, stmt('2025-03-31')).value, 0.56);
  assert.equal(evaluateCovenantForStatement(configured, stmt('2025-07-31')).value, 0.28);
  const exception = { ...configured, formulaByPeriod: { ...configured.formulaByPeriod, '2025-03-31': 'ratio:equity/totalAssets' } };
  assert.equal(evaluateCovenantForStatement(exception, stmt('2025-03-31')).value, 0.28);
  assert.equal(evaluateCovenantForStatement(configured, stmt('2025-03-31')).status, 'cumple');
});

test('editar la global conserva fórmulas explícitas de vigencias anteriores', () => {
  const configured = withRules({ ...rule, formula: base.formula });
  const changed = { ...configured, formula: 'ratio:equity/totalLiabilities' };
  assert.equal(evaluateCovenantForStatement(changed, stmt('2025-03-31')).value, 0.28);
  assert.equal(evaluateCovenantForStatement(changed, stmt('2025-07-31')).value, 0.56);
});

test('un cambio de fórmula no produce un falso deterioro entre magnitudes diferentes', () => {
  const configured = withRules({ ...rule, formula: 'ratio:equity/totalLiabilities' });
  const history = covenantPerformanceHistory(configured, [stmt('2025-06-30'), stmt('2025-07-31')]);
  assert.equal(history[1].movementLabel, 'Cambio de cálculo');
  assert.equal(history[1].delta, null);
  assert.equal(history[1].previousValue, null);
  assert.equal(forecastCovenant(configured, [stmt('2025-01-31'), stmt('2025-03-31'), stmt('2025-06-30')]), null);
});

test('un cambio de nivel contractual se refleja como deterioro aunque el valor no cambie', () => {
  const configured = withRules(rule, { ...rule, id: 'r2', from: '2025-07', to: '', level2: '0.30' });
  const history = covenantPerformanceHistory(configured, [stmt('2025-06-30'), stmt('2025-07-31')]);
  assert.equal(history[0].breachLevel, 1);
  assert.equal(history[1].breachLevel, 2);
  assert.equal(history[1].movement, 'deterioration');
});

test('favoritos distinguen meses no aplicables de datos faltantes', () => {
  const configured = withRules({ ...rule, months: [3, 6] });
  const insights = buildFavoriteInsights([configured], [stmt('2025-02-28')], [indicatorKey(configured)]);
  assert.equal(insights[0]?.status, 'no_aplica');
  assert.equal(insights[0]?.severity, 'no_aplica');
});

test('los promedios de favoritos no mezclan valores de fórmulas distintas', () => {
  const configured = withRules({ ...rule, formula: 'ratio:equity/totalLiabilities' });
  const cuts = [stmt('2025-01-31'), stmt('2025-03-31'), stmt('2025-06-30'), stmt('2025-07-31')];
  const insight = buildFavoriteInsights([configured], cuts, [indicatorKey(configured)])[0];
  assert.equal(insight.vsAverage, null);
  assert.ok(insight.lines.some(line => line.includes('Cambió la fórmula')));
});

test('el cierre pausa alertas actuales y conserva los niveles de incumplimiento históricos', () => {
  const closed = { ...withRules(rule), monitoringPaused: true };
  const cut = stmt('2025-03-31', 20);
  assert.equal(evaluateCovenantAuto(closed, [cut]).status, 'pausado');
  assert.equal(historicalCovenantResult(closed, cut, [cut]).breachLevel, 2);
  assert.equal(closed.monitoringPaused, true);
});

test('las transacciones evalúan el mismo nivel y no heredan las reglas de otra línea', () => {
  const tx = { id: 'tx', clientId: 'c', name: 'Actual', signedAt: '2025-01-01' } as any;
  const configured = withRules(rule);
  const signal = facilityFinancialSignal(tx, [configured], [stmt('2025-03-31', 20)], {}, {});
  assert.equal(signal.breaches, 1);
  assert.equal(signal.level2, 1);
  assert.equal(facilityFinancialSignal(tx, [{ ...configured, transactionId: 'otra' }], [stmt('2025-03-31', 20)], {}, {}).total, 0);
  const quarterly = withRules({ ...rule, months: [3, 6] });
  assert.equal(facilityFinancialSignal(tx, [quarterly], [stmt('2025-02-28')], {}, {}).status, 'no_aplica');
  const noGlobalLimit = { ...configured, operator: 'none' as const, threshold: '' };
  assert.equal(facilityFinancialSignal(tx, [noGlobalLimit], [stmt('2025-03-31', 20)], {}, {}).level2, 1);
});

test('serializa y vuelve a leer reglas sin perder excepciones existentes; borrar reglas no borra cortes', () => {
  const original = { ...base, formulaByPeriod: { marzo: 'ratio:equity/totalAssets' } };
  const saved = withCovenantPeriodRules(original, [rule]);
  assert.deepEqual(covenantPeriodRules({ formulaByPeriod: JSON.parse(JSON.stringify(saved)) }), [rule]);
  assert.deepEqual(withCovenantPeriodRules({ formulaByPeriod: saved }, []), original.formulaByPeriod);
  assert.deepEqual(original.formulaByPeriod, { marzo: 'ratio:equity/totalAssets' });
});

test('rechaza traslapes, fechas, meses, límites invertidos y cálculos incompletos', () => {
  const bad: CovenantPeriodRule[][] = [
    [rule, { ...rule, id: 'r2', from: '2025-06', to: '' }],
    [{ ...rule, from: '2025-13' }], [{ ...rule, to: '2024-12' }],
    [{ ...rule, months: [] }], [{ ...rule, months: [0, 13] }],
    [{ ...rule, threshold: '' }], [{ ...rule, level2: '0.4' }],
    [{ ...rule, formula: 'expr:["ref:equity","/"]' }],
    [{ ...rule, formula: 'expr:["(","ref:equity"]' }],
  ];
  for (const rules of bad) assert.throws(() => validateCovenantPeriodRules(rules));
  assert.doesNotThrow(() => validateCovenantPeriodRules([rule, { ...rule, id: 'r2', from: '2025-07', to: '' }]));
  assert.doesNotThrow(() => validateCovenantPeriodRules([{ ...rule, threshold: '500%', level2: '400%' }]));
  assert.doesNotThrow(() => validateCovenantPeriodRules([{ ...rule, applies: false, months: [] }]));
});

test('Excel usa el límite y la fórmula de cada corte y distingue no aplicación y nivel 2', () => {
  const configured = withRules({ ...rule, months: [3, 6], formula: 'ratio:equity/totalLiabilities' });
  const sheet = buildCovenantsCalculados([configured], [stmt('2025-02-28'), stmt('2025-03-31'), stmt('2025-07-31')]);
  const limit = sheet.rows.find(row => String(row[2]).startsWith('Límite >='));
  const status = sheet.rows.find(row => row[2] === 'Cumple');
  const value = sheet.rows.find(row => row[2] === 'Real');
  assert.equal(limit?.[5], null);
  assert.ok(JSON.stringify(limit?.[6]).includes('0.35'));
  assert.ok(JSON.stringify(limit?.[7]).includes('0.3'));
  assert.equal(status?.[5], 'NO APLICA');
  assert.ok(String(status?.[6]).includes('INCUMPLE NIVEL 2'));
  assert.notEqual(JSON.stringify(value?.[6]), JSON.stringify(value?.[7]));
  assert.ok(sheet.rows.some(row => row[2] === 'Límite nivel 2'));
  const monitoring = buildMonitoreo([configured], [stmt('2025-02-28'), stmt('2025-03-31')]);
  const monitoringStatus = monitoring.rows.find(row => row[2] === 'Cumplimiento');
  assert.equal(monitoringStatus?.[5], 'NO APLICA');
  assert.ok(String(monitoringStatus?.[6]).includes('INCUMPLE NIVEL 2'));
  const trace = buildCovenantTraceability([configured], [stmt('2025-03-31')]);
  assert.ok(trace.rows.some(row => String(row[2]).includes('equity/totalLiabilities')));
});

test('guardar y releer desde db conserva las reglas; un error de columna nunca las descarta en silencio', async () => {
  const original = supabase.from;
  let row: any;
  let fail = false;
  let writes = 0;
  supabase.from = ((table: string) => {
    let single = false;
    const query: any = {
      insert: (payload: any) => { writes++; row = { ...payload, id: 'cov', created_at: '' }; return query; },
      update: (payload: any) => { writes++; row = { ...row, ...payload }; return query; },
      select: () => query, eq: () => query, in: () => query, order: () => query,
      single: () => { single = true; return query; }, maybeSingle: () => { single = true; return query; },
      then: (resolve: any, reject: any) => Promise.resolve({ data: table === 'client_settings' ? [] : single ? row : [row], error: fail ? { message: 'column formula_by_period missing' } : null }).then(resolve, reject),
    };
    return query;
  }) as any;
  try {
    const configured = withRules(rule);
    const created = await db.createCovenant(configured);
    assert.deepEqual(covenantPeriodRules(created), [rule]);
    await db.updateCovenant(created.id, { formulaByPeriod: withCovenantPeriodRules(created, [{ ...rule, level2: '0.20' }]) });
    assert.equal(covenantPeriodRules((await db.getCovenantById(created.id))!)[0].level2, '0.20');
    fail = true;
    const previousWrites = writes;
    await assert.rejects(db.updateCovenant(created.id, { formulaByPeriod: configured.formulaByPeriod }), /formula_by_period/);
    assert.equal(writes, previousWrites + 1);
    await assert.rejects(db.createCovenant(configured), /formula_by_period/);
    assert.equal(writes, previousWrites + 2);
  } finally { supabase.from = original; }
});

test('un límite único no inventa nivel 1 en evaluación, matriz, timeline ni Excel', () => {
  const cut = stmt('2025-03-31', 20);
  for (const cov of [base, withRules({ ...rule, level2: '' })]) {
    assert.equal(evaluateCovenantForStatement(cov, cut).status, 'incumple');
    assert.equal(evaluateCovenantForStatement(cov, cut).breachLevel, undefined);
    assert.equal(evaluateCovenantAuto(cov, [cut]).breachLevel, undefined);
    const tx = { id: 'tx', clientId: 'c', name: 'Línea', signedAt: '2025-03-01', maturityAt: '2025-03-31' } as any;
    const row: LifeRow = { client: { id: 'c' } as any, transactions: [tx], statements: [cut], covenants: [cov], loanTapes: [], dispositions: {}, pipelineMeta: { tx: { pipelineStage: 'Terminado' } } };
    assert.equal(buildCovenantMatrix(row, tx).rows[0].cells[0].level, undefined);
    assert.equal(buildEvents(row, 'tx').find(e => e.type === 'covenant')?.title, 'Incumplimiento: ICAP');
    for (const sheet of [buildMonitoreo([cov], [cut]), buildCovenantsCalculados([cov], [cut])]) {
      const status = sheet.rows.find(r => r[2] === 'Cumple' || r[2] === 'Cumplimiento');
      assert.ok(JSON.stringify(status).includes('INCUMPLE'));
      assert.ok(!JSON.stringify(status).includes('NIVEL'));
    }
  }
});
