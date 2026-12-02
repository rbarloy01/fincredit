import assert from 'node:assert/strict';
import test from 'node:test';
import { db } from '../src/db';

test('un ajuste sólo actualiza la caché tras persistir; un fallo no borra el respaldo anterior', async t => {
  for (const scenario of [
    { name: 'guardado principal', primaryOk: true, succeeds: true },
    { name: 'actualización del respaldo', primaryOk: false, backupOk: true, succeeds: true },
    { name: 'fallo total', primaryOk: false, backupOk: false, succeeds: false },
  ]) await t.test(scenario.name, async () => {
    const originalFetch = globalThis.fetch;
    const storageDescriptor = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
    const values = new Map([['clave::cliente', JSON.stringify({ anterior: true })]]);
    const methods: string[] = [];
    let backupValue = JSON.stringify({ anterior: true });
    Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: { getItem: (key: string) => values.get(key) ?? null, setItem: (key: string, value: string) => values.set(key, value), removeItem: (key: string) => values.delete(key) } });
    globalThis.fetch = (async (input, init) => {
      const url = String(input), method = init?.method || 'GET';
      methods.push(`${method} ${url.split('?')[0]}`);
      assert.ok(url.startsWith('http://localhost/rest/v1/'));
      if (url.includes('/client_settings')) {
        if (method === 'GET') return Response.json([]);
        return scenario.primaryOk ? new Response(null, { status: 201 }) : Response.json({ message: 'No disponible', code: 'PGRST_TEST' }, { status: 400 });
      }
      assert.ok(url.includes('/custom_fields'));
      if (method === 'GET') return Response.json(url.includes('select=value') ? [{ value: backupValue }] : [{ id: 'respaldo-propio' }]);
      assert.equal(method, 'PATCH');
      assert.ok(url.includes('client_id=eq.cliente'));
      if (scenario.backupOk) backupValue = JSON.parse(String(init?.body)).value;
      return scenario.backupOk ? new Response(null, { status: 204 }) : Response.json({ message: 'Guardado rechazado', code: 'PGRST_TEST' }, { status: 400 });
    }) as typeof fetch;
    try {
      const save = db.setClientSetting('cliente', 'clave', { actual: true });
      if (scenario.succeeds) await save; else await assert.rejects(save, /Guardado rechazado/);
      assert.deepEqual(JSON.parse(values.get('clave::cliente')!), scenario.succeeds ? { actual: true } : { anterior: true });
      if (scenario.succeeds && !scenario.primaryOk) assert.deepEqual(await db.getClientSetting('cliente', 'clave', {}), { actual: true });
      // El respaldo nunca se borra; la fila vieja de client_settings sí, para que la lectura no devuelva el valor anterior.
      assert.ok(!methods.some(m => m.startsWith('DELETE') && m.includes('/custom_fields')));
      if (!scenario.primaryOk && scenario.backupOk) assert.ok(methods.some(m => m.startsWith('DELETE') && m.includes('/client_settings')));
    } finally {
      globalThis.fetch = originalFetch;
      if (storageDescriptor) Object.defineProperty(globalThis, 'localStorage', storageDescriptor); else Reflect.deleteProperty(globalThis, 'localStorage');
    }
  });
});
