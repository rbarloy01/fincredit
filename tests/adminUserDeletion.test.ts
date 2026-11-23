import test from 'node:test';
import assert from 'node:assert/strict';
import handler from '../api/admin/users/delete';

const callerId = '11111111-1111-4111-8111-111111111111';
const targetId = '22222222-2222-4222-8222-222222222222';

test('eliminación administrativa: verifica pertenencia y falla sin eliminar ante errores', async t => {
  const scenarios = [
    { name: 'misma organización', profiles: [{ id: targetId, org_id: 'org-a' }], expected: 200, deletes: 1 },
    { name: 'otra organización', profiles: [{ id: targetId, org_id: 'org-b' }], expected: 404, deletes: 0 },
    { name: 'perfil ausente', profiles: [], expected: 404, deletes: 0 },
    { name: 'consulta fallida', lookupStatus: 500, expected: 502, deletes: 0 },
    { name: 'manager sin organización', org: '', expected: 403, deletes: 0 },
    { name: 'autoeliminación', userId: callerId, expected: 403, deletes: 0 },
    { name: 'identificador inválido', userId: '../users', expected: 400, deletes: 0 },
  ];
  for (const scenario of scenarios) await t.test(scenario.name, async () => {
    const originalFetch = globalThis.fetch;
    const originalUrl = process.env.SUPABASE_URL;
    const originalKey = process.env.SUPABASE_SERVICE_KEY;
    process.env.SUPABASE_URL = 'https://db.test';
    process.env.SUPABASE_SERVICE_KEY = 'test-only';
    let deletes = 0;
    globalThis.fetch = (async (input, init) => {
      const url = String(input);
      if (init?.method === 'DELETE') { deletes++; return new Response('{}'); }
      if (url.endsWith('/auth/v1/user')) return Response.json({ id: callerId });
      if (url.includes('select=role,org_id')) return Response.json([{ role: 'manager', org_id: scenario.org ?? 'org-a' }]);
      assert.ok(url.includes(`id=eq.${targetId}&org_id=eq.org-a`));
      return Response.json(scenario.profiles ?? [], { status: scenario.lookupStatus ?? 200 });
    }) as typeof fetch;
    const response = {
      code: 0, body: '',
      status(code: number) { this.code = code; return this; },
      setHeader() { return this; },
      end(body: string) { this.body = body; },
    };
    try {
      await handler({ method: 'POST', body: { userId: scenario.userId ?? targetId }, headers: { authorization: 'Bearer test-session' } }, response);
      assert.equal(response.code, scenario.expected);
      assert.equal(deletes, scenario.deletes);
    } finally {
      globalThis.fetch = originalFetch;
      if (originalUrl === undefined) delete process.env.SUPABASE_URL; else process.env.SUPABASE_URL = originalUrl;
      if (originalKey === undefined) delete process.env.SUPABASE_SERVICE_KEY; else process.env.SUPABASE_SERVICE_KEY = originalKey;
    }
  });
});
