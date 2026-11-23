import test from 'node:test';
import assert from 'node:assert/strict';
import { aforoObservedRatio, aforoHistoryForMonths, hasRecordedAforo, recordedAforoStatus } from '../src/lib/aforoMonitoring';
import { buildEvents, type LifeRow } from '../src/lib/lifecycleTimeline';
import type { Client } from '../src/db';

type Entry = Client['aforoHistory'][number];
const entry = (value: string, status: Entry['status'] = 'warning', transactionId = 'tx'): Entry => ({ month: '2026-06', transactionId, value, status });

test('sin aforo capturado no hay alerta, cumplimiento ni un cero supuesto', () => {
  for (const value of ['', ' ', 'N/D', 'N/A', '—', '-', 'sin dato']) {
    assert.equal(hasRecordedAforo(entry(value)), false);
    assert.equal(recordedAforoStatus(entry(value, 'bad')), 'sin_dato');
    assert.equal(recordedAforoStatus(entry(value, 'good')), 'sin_dato');
  }
  assert.equal(aforoObservedRatio(entry('0%')), 0);
  assert.equal(recordedAforoStatus(entry('0%', 'bad')), 'incumple');
  assert.equal(aforoObservedRatio(entry('125%')), 1.25);
  assert.equal(aforoObservedRatio(entry('1.25x')), 1.25);
  assert.equal(recordedAforoStatus(entry('125%')), 'alerta');
});

test('un cliente sin condición ni medición no recibe un bloque de aforo de alerta generado por la plantilla', () => {
  assert.deepEqual(aforoHistoryForMonths([], ['2026-06'], 'tx', false, false), []);
  assert.deepEqual(aforoHistoryForMonths([entry('')], ['2026-06'], 'tx', false, false), []);
  assert.deepEqual(aforoHistoryForMonths([entry('140%', 'bad', 'otra')], ['2026-06'], 'tx', false, false), []);
  const configured = aforoHistoryForMonths([], ['2026-06'], 'tx', false, true);
  assert.equal(configured.length, 1);
  assert.equal(recordedAforoStatus(configured[0]), 'sin_dato');
  const historical = aforoHistoryForMonths([entry('140%', 'good')], ['2026-06'], 'tx', false, false);
  assert.equal(recordedAforoStatus(historical[0]), 'cumple');
  assert.equal(aforoHistoryForMonths([entry('140%', 'good', '')], ['2026-06'], 'tx', false, false).length, 0);
  assert.equal(aforoHistoryForMonths([entry('140%', 'good', '')], ['2026-06'], 'tx', true, false).length, 1);
});

test('la línea de vida omite aforos vacíos pero conserva incumplimientos y alertas realmente capturados', () => {
  const row = { client: { id: 'c', aforoHistory: [entry(''), entry('N/D', 'bad'), entry('125%', 'bad'), { ...entry('130%', 'warning'), month: '2026-07' }] }, transactions: [{ id: 'tx', clientId: 'c', name: 'Contrato', signedAt: '2026-01-01' }], statements: [], covenants: [], loanTapes: [], dispositions: {}, pipelineMeta: {} } as unknown as LifeRow;
  const events = buildEvents(row, 'tx').filter(event => event.type === 'aforo');
  assert.equal(events.length, 2);
  assert.deepEqual(events.map(event => event.severity).sort(), ['bad', 'warning']);
  assert.ok(events.every(event => !event.detail.includes('N/D. Requerido')));
});

test('un aforo calculado pero no evaluable no se convierte en alerta por conservar su valor observado', () => {
  const value = { ...entry('125%'), evaluated: false };
  assert.equal(hasRecordedAforo(value), true);
  assert.equal(recordedAforoStatus(value), 'sin_dato');
  assert.deepEqual(aforoHistoryForMonths([value], ['2026-06'], 'tx', false, false), []);
});
