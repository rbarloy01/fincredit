import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';

// Cada proceso bloquea la red, incluso si una regresión elimina alguna validación del destino.
test('el ensayo RLS no puede usar la base configurada ni un destino QA sin confirmación', () => {
  const base = {
    ...process.env, SUPABASE_URL: 'https://app.test', VITE_SUPABASE_URL: 'https://app.test',
    RLS_QA_SUPABASE_URL: '', RLS_QA_SERVICE_KEY: '', RLS_QA_ANON_KEY: '', RLS_QA_CONFIRM_HOST: '',
  };
  for (const [overrides, reason] of [
    [{}, /Configura RLS_QA/],
    [{ RLS_QA_SUPABASE_URL: 'https://app.test', RLS_QA_SERVICE_KEY: 'prueba', RLS_QA_ANON_KEY: 'prueba', RLS_QA_CONFIRM_HOST: 'app.test' }, /coincide con la base/],
    [{ RLS_QA_SUPABASE_URL: 'https://qa.test', RLS_QA_SERVICE_KEY: 'prueba', RLS_QA_ANON_KEY: 'prueba' }, /Confirma el host/],
    [{ RLS_QA_SUPABASE_URL: 'http://qa.test', RLS_QA_SERVICE_KEY: 'prueba', RLS_QA_ANON_KEY: 'prueba' }, /HTTPS/],
  ] as const) {
    const result = spawnSync(process.execPath, [
      '--import=data:text/javascript,globalThis.fetch=()=>{throw new Error("RED_BLOQUEADA_EN_PRUEBA")}',
      'scripts/verify-authenticated-rls.mjs',
    ], { env: { ...base, ...overrides }, encoding: 'utf8' });
    assert.equal(result.status, 1);
    assert.match(result.stderr, reason);
    assert.doesNotMatch(result.stderr, /RED_BLOQUEADA_EN_PRUEBA/);
  }
});
