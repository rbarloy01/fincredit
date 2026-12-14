import test from 'node:test';
import assert from 'node:assert/strict';
import { withReportRetry } from '../src/lib/reportLoadRetry.ts';

test('reintenta una lectura cancelada y termina cargando', async () => {
  let calls = 0;
  const value = await withReportRetry(async () => {
    calls += 1;
    if (calls < 3) throw Object.assign(new Error('lectura cancelada'), { name: 'AbortError' });
    return 'ok';
  }, () => false, { delayMs: 1 });
  assert.equal(value, 'ok');
  assert.equal(calls, 3);
});

test('si sigue fallando, lanza el error en vez de quedarse esperando', async () => {
  let calls = 0;
  await assert.rejects(withReportRetry(async () => { calls += 1; throw new Error('red'); }, () => false, { delayMs: 1 }), /red/);
  assert.equal(calls, 3);
});

test('no reintenta si la pantalla ya se cerró', async () => {
  let calls = 0;
  await assert.rejects(withReportRetry(async () => { calls += 1; throw new Error('x'); }, () => true, { delayMs: 1 }));
  assert.equal(calls, 1);
});
