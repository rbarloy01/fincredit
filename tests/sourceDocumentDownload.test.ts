import test from 'node:test';
import assert from 'node:assert/strict';
import { db } from '../src/db';

test('descarga el original mediante su URL privada y rechaza respuestas fallidas', async () => {
  const originalUrl = db.createSignedDocumentUrl;
  const originalFetch = globalThis.fetch;
  let status = 200;
  db.createSignedDocumentUrl = async (id, expires) => {
    assert.equal(id, 'documento-propio');
    assert.equal(expires, 180);
    return 'https://storage.test/archivo-privado';
  };
  globalThis.fetch = (async input => {
    assert.equal(input, 'https://storage.test/archivo-privado');
    return new Response('original', { status });
  }) as typeof fetch;
  try {
    assert.equal(await (await db.downloadSourceDocument('documento-propio')).text(), 'original');
    status = 403;
    await assert.rejects(db.downloadSourceDocument('documento-propio'), /No se pudo descargar/);
  } finally {
    db.createSignedDocumentUrl = originalUrl;
    globalThis.fetch = originalFetch;
  }
});
