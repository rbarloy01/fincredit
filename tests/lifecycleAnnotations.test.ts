import assert from 'node:assert/strict';
import test from 'node:test';
import { db } from '../src/db';
import { supabase } from '../src/lib/supabase';

test('la carga de comentarios solo consulta covenants solicitados y conserva más de mil anotaciones', async () => {
  const original = supabase.from;
  let reads = 0;
  const fixture = Array.from({ length: 1005 }, (_, id) => ({ id: String(id), covenant_id: 'propio', text: `Comentario ${id}`, created_at: '2025-01-01' }));
  fixture.push({ id: 'otro', covenant_id: 'ajeno', text: 'No debe aparecer', created_at: '2025-01-01' });
  supabase.from = (() => {
    reads++;
    let rows = fixture;
    const query: any = {
      select: () => query, order: () => query,
      in: (_key: string, ids: string[]) => { rows = rows.filter(row => ids.includes(row.covenant_id)); return query; },
      range: (from: number, to: number) => { rows = rows.slice(from, to + 1); return query; },
      then: (resolve: any, reject: any) => Promise.resolve({ data: rows, error: null }).then(resolve, reject),
    };
    return query;
  }) as any;
  try {
    assert.deepEqual(await db.getAnnotationsForCovenants([]), {});
    assert.equal(reads, 0);
    const notes = await db.getAnnotationsForCovenants(['propio']);
    assert.equal(notes.propio.length, 1005);
    assert.equal(notes.ajeno, undefined);
    assert.equal(reads, 2);
  } finally { supabase.from = original; }
});
