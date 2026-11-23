import test from 'node:test';
import assert from 'node:assert/strict';
import handler from '../api/admin/users/create';

test('el alta administrativa sólo confirma éxito con perfil de la organización correcto', async t => {
  for (const scenario of [
    { name: 'alta completa', expected: 200 },
    { name: 'perfil rechazado', profileStatus: 500, expected: 502 },
    { name: 'cuenta sin identificador', authBody: {}, expected: 502 },
    { name: 'organización ausente', org: '', expected: 403 },
    { name: 'analista sin permisos', role: 'analyst', expected: 403 },
    { name: 'correo inválido', email: 'inválido', expected: 400 },
  ]) await t.test(scenario.name, async () => {
    const originalFetch = globalThis.fetch;
    const savedUrl = process.env.SUPABASE_URL, savedKey = process.env.SUPABASE_SERVICE_KEY;
    process.env.SUPABASE_URL = 'https://db.test'; process.env.SUPABASE_SERVICE_KEY = 'test-only';
    let authWrites = 0, profileWrites = 0;
    globalThis.fetch = (async (input, init) => {
      const url = String(input);
      if (url.endsWith('/auth/v1/user')) return Response.json({ id: 'manager' });
      if (url.includes('select=role,org_id')) return Response.json([{ role: scenario.role || 'manager', org_id: scenario.org ?? 'propia' }]);
      if (url.endsWith('/auth/v1/admin/users')) { authWrites++; return Response.json(scenario.authBody || { id: 'nuevo', created_at: '2026-10-26' }); }
      assert.ok(url.endsWith('/rest/v1/profiles'));
      profileWrites++;
      const profile = JSON.parse(String(init?.body));
      assert.equal(profile.org_id, 'propia');
      assert.equal(profile.role, 'analyst');
      return Response.json({}, { status: scenario.profileStatus || 200 });
    }) as typeof fetch;
    const response = { code: 0, body: '', status(code: number) { this.code = code; return this; }, setHeader() { return this; }, end(body: string) { this.body = body; } };
    try {
      await handler({ method: 'POST', headers: { authorization: 'Bearer sesión-prueba' }, body: { name: 'Prueba', email: scenario.email || 'usuario@example.invalid', password: 'test-only-password', role: 'otro', org_id: 'ajena' } }, response);
      assert.equal(response.code, scenario.expected);
      if (scenario.profileStatus) assert.equal(JSON.parse(response.body).profilePending, true);
      if (scenario.expected === 403 || scenario.expected === 400) assert.equal(authWrites, 0);
      if (scenario.authBody) assert.equal(profileWrites, 0);
    } finally {
      globalThis.fetch = originalFetch;
      if (savedUrl === undefined) delete process.env.SUPABASE_URL; else process.env.SUPABASE_URL = savedUrl;
      if (savedKey === undefined) delete process.env.SUPABASE_SERVICE_KEY; else process.env.SUPABASE_SERVICE_KEY = savedKey;
    }
  });
});
