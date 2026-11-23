import assert from 'node:assert/strict';
import type { Covenant_DB } from '../src/db';
import test from 'node:test';
import { buildEvents, buildCovenantMatrix, type LifeRow } from '../src/lib/lifecycleTimeline';
import { withCovenantPeriodRules } from '../src/lib/covenantPeriodRules';

const statements = ['2023-12-31', '2024-03-31', '2024-09-30', '2025-03-31', '2026-09-30'].map(date => ({ id: date, clientId: 'c', period: date, periodDate: date, uploadDate: '2026-10-17', fileName: date, rawLineItems: [
  { name: 'Capital contable', value: 20, statementType: 'balance_general' },
  { name: 'Total activo', value: 100, statementType: 'balance_general' },
], mappedData: {}, extraAccounts: [] }));
const old = { id: 'old', clientId: 'c', name: 'Anterior', signedAt: '2024-01-01', maturityAt: '2024-12-31', createdAt: '2024-01-01' };
const current = { id: 'new', clientId: 'c', name: 'Nueva', signedAt: '2025-01-01', createdAt: '2025-01-01' };
const cov: Covenant_DB = { isCustom: true, id: 'old-cov', clientId: 'c', transactionId: 'old', name: 'Capitalización', type: 'financial', formula: 'ratio:equity/totalAssets', operator: 'gte', threshold: '0.30', description: '', createdAt: '2026-10-17', monitoringPaused: true };
const row: LifeRow = {
  client: { id: 'c', currency: 'MXN', paymentHistory: [{ transactionId: 'new', month: '2025-03', principalStatus: 'unpaid', interestStatus: 'paid' }, { month: '2024-03', principalStatus: 'unpaid', interestStatus: 'paid' }] },
  transactions: [old, current], statements,
  covenants: [cov, { ...cov, id: 'new-cov', transactionId: 'new', monitoringPaused: false }, { ...cov, id: 'general', transactionId: undefined, monitoringPaused: false }],
  loanTapes: [{ id: 'tape', periodDate: '2026-09-30', uploadDate: '2026-10-17', stats: { count: 10, total: 100, overdue: 2, severe: 1 } }],
  dispositions: { old: [{ id: 'd1', date: '2024-02-01', amount: '100', notes: 'Anterior', currency: 'MXN' }], new: [{ id: 'd2', date: '2025-02-01', amount: '200', notes: 'Nueva', currency: 'MXN' }] },
  pipelineMeta: { old: { pipelineStage: 'Terminado', monitoringHistory: [{ id: 'h1', type: 'default', date: '2024-08-01', createdAt: '2026-10-17', text: 'Falta de pago', status: 'Default' }] }, new: { pipelineStage: 'Monitoring' } },
  annotations: { 'old-cov': [{ id: 'a1', covenantId: 'old-cov', text: 'Comentario línea anterior', createdAt: '2026-01-01', userName: 'Analista' }], 'new-cov': [{ id: 'a2', covenantId: 'new-cov', text: 'Comentario línea nueva', createdAt: '2026-01-01', userName: 'Analista' }] },
} as any;

test('una línea seleccionada contiene solo hechos propios y excluye cargas y registros generales', () => {
  const events = buildEvents(row, 'old');
  assert.ok(events.some(e => e.id === 'disposition-old-d1'));
  assert.ok(events.some(e => e.type === 'default' && e.date === '2024-08-01'));
  assert.equal(events.find(e => e.type === 'maturity')?.severity, 'info');
  assert.ok(events.some(e => e.detail === 'Comentario línea anterior'));
  assert.ok(!events.some(e => e.detail === 'Comentario línea nueva'));
  assert.ok(!events.some(e => e.id.includes('new') || e.id.includes('general')));
  assert.ok(!events.some(e => e.type === 'statement' || e.type === 'loantape'));
  assert.ok(!events.some(e => e.title === 'Pago con atraso'));
});

test('incumplimientos se ubican en cada corte de vigencia y no en la carga o alta del covenant', () => {
  const allCuts = buildEvents(row, 'old').filter(e => e.type === 'covenant');
  // Solo cortes con EEFF o loan tape dentro de la vigencia (mar-24 y sep-24); los meses sin fuente no existen.
  assert.equal(allCuts.length, 2);
  assert.equal(allCuts.filter(e => e.title.startsWith('Sin dato')).length, 0);
  const events = allCuts.filter(e => e.severity === 'bad');
  assert.deepEqual(events.map(e => e.date), ['2024-09-30', '2024-03-31']);
  assert.ok(events.every(e => e.severity === 'bad' && e.title.startsWith('Incumplimiento')));
  const matrix = buildCovenantMatrix(row, old as any);
  assert.equal(matrix.rows[0].cells.filter(c => c.status === 'incumple').length, 2);
  assert.equal(matrix.rows[0].cells[1].display, '20.00%');
});

test('vista general conserva las cargas y aplica a cada covenant la vigencia de su propia línea', () => {
  const events = buildEvents(row, 'all');
  assert.ok(events.some(e => e.type === 'statement'));
  assert.ok(events.some(e => e.type === 'loantape'));
  assert.ok(!events.some(e => e.id.startsWith('covenant-old-cov') && e.date.startsWith('2025')));
  assert.deepEqual(buildEvents(row, 'inexistente'), []);
});

test('el cierre anticipado evita medir covenants después del cierre aunque venza más adelante', () => {
  const early = { ...row, pipelineMeta: { ...row.pipelineMeta, old: { pipelineStage: 'Terminado', closedAt: '2024-04-15' } } };
  assert.deepEqual(buildCovenantMatrix(early, old as any).periods, ['2024-03-31']);
  assert.ok(!buildEvents(early, 'old').some(e => e.type === 'covenant' && e.date === '2024-09-30'));
});

test('una línea sin covenants propios no hereda los generales y las unidades respetan su configuración', () => {
  const generalOnly = { ...row, covenants: row.covenants.filter(c => !c.transactionId) };
  assert.equal(buildCovenantMatrix(generalOnly, old as any).rows.length, 0);
  const numeric = { ...cov, name: 'Cobertura', description: 'Unidad de medición: veces.' };
  const matrix = buildCovenantMatrix({ ...row, covenants: [numeric] as any }, old as any);
  assert.equal(matrix.rows[0].cells[0].display, '0.20x');
});

test('la cronología y la matriz respetan vigencias, meses no aplicables y nivel 2', () => {
  const configured = { ...cov, formulaByPeriod: withCovenantPeriodRules(cov as any, [{ id: 'r', name: 'Regla', from: '2024-01', to: '2024-12', months: [3], applies: true, operator: 'gte', threshold: '0.30', level2: '0.25' }]) };
  const selected = { ...row, covenants: [configured] as any };
  const events = buildEvents(selected, 'old').filter(e => e.type === 'covenant');
  assert.ok(events.some(e => e.title.startsWith('Incumplimiento nivel 2') && e.date === '2024-03-31'));
  assert.ok(events.some(e => e.title.startsWith('No aplica') && e.severity === 'info'));
  const matrix = buildCovenantMatrix(selected, old as any);
  assert.equal(matrix.rows[0].cells[0].level, 2);           // mar-24: la regla aplica → nivel 2
  assert.equal(matrix.rows[0].cells[1].status, 'no_aplica'); // sep-24: la regla no aplica ese mes
});

test('obligaciones de hacer y no hacer muestran el incumplimiento del mes, sin mezclar otra línea', () => {
  const selected = { ...row, covenants: [{ ...cov, type: 'hacer', id: 'ob' }, { ...cov, id: 'otra-ob', transactionId: 'new', type: 'noHacer' }], complianceLog: {
    ob: { '2024-06': { status: 'incumple', reason: 'Certificado no entregado', userName: 'Analista', source: 'manual', updatedAt: '2026-10-17' }, '2025-06': { status: 'incumple', reason: 'Fuera de vigencia', userName: 'Analista', source: 'manual', updatedAt: '2026-10-17' } },
    'otra-ob': { '2025-03': { status: 'incumple', reason: 'Otra línea', userName: 'Analista', source: 'manual', updatedAt: '2026-10-17' } },
  } } as LifeRow;
  const events = buildEvents(selected, 'old').filter(e => e.type === 'covenant');
  assert.equal(events.length, 1);
  assert.equal(events[0].date, '2024-06-30');
  assert.equal(events[0].severity, 'bad');
  assert.equal(events[0].detail, 'Certificado no entregado');
});

 test('fechas de evento sin hora conservan su día en la etiqueta visible', () => {
  const dated = { ...row, pipelineMeta: { ...row.pipelineMeta, old: { ...row.pipelineMeta.old, monitoringHistory: [{ id: 'day', type: 'default' as const, date: '2024-03-15', createdAt: '2026-10-17', text: 'Prueba de fecha' }] } } };
  const event = buildEvents(dated, 'old').find(e => e.type === 'default');
  assert.match(event?.periodLabel || '', /\b15\b/);
});
