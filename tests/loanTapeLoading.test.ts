import assert from 'node:assert/strict';
import test from 'node:test';
import { db } from '../src/db';
import { supabase } from '../src/lib/supabase';

test('loan tapes: índice ligero paginado, lecturas individuales y errores visibles sin mezclar clientes', async () => {
  const original = supabase.from;
  const row = (id: string, client = 'rg', cutoff = '2026-09-30') => ({ id, client_id: client, upload_date: id, file_name: `${id}.xlsx`, name: id, extracted_data: { _standardized: [{ file_date: cutoff, outstanding_balance: 10 }] } });
  let fixtures: any[] = Array.from({ length: 203 }, (_, i) => row(String(i).padStart(3, '0')));
  fixtures.push(row('ajeno', 'otro'));
  const calls: { columns: string; id?: string; client?: string; range?: number[] }[] = [];
  let failId = '';
  supabase.from = (() => {
    let rows = fixtures;
    let single = false;
    const call: typeof calls[number] = { columns: '' };
    const query: any = {
      select: (columns: string) => { call.columns = columns; return query; },
      order: () => query,
      eq: (key: string, value: string) => { rows = rows.filter(r => (r as any)[key] === value); if (key === 'id') call.id = value; if (key === 'client_id') call.client = value; return query; },
      range: (start: number, end: number) => { call.range = [start, end]; rows = rows.slice(start, end + 1); return query; },
      maybeSingle: () => { single = true; return query; },
      then: (resolve: any, reject: any) => {
        calls.push(call);
        // La consulta antigua que pedía todos los JSON falla, como el error reportado por el usuario.
        const error = (call.columns === '*' && !call.id) || call.id === failId ? { message: 'canceling statement due to statement timeout' } : null;
        const data = rows.map(r => call.columns === '*' ? r : call.columns.startsWith('standardized:')
          ? { standardized: r.extracted_data?._standardized, summary: r.extracted_data?._analysis?.summary, cutoff: r.extracted_data?._cutoff }
          : call.columns.startsWith('cutoff:') ? { cutoff: r.extracted_data._standardized[0].file_date } : { ...r, extracted_data: undefined });
        return Promise.resolve({ data: single ? data[0] : data, error }).then(resolve, reject);
      },
    };
    return query;
  }) as any;
  try {
    const progress: number[][] = [];
    const tapes = await db.getLoanTapes('rg', { onProgress: (completed, total) => progress.push([completed, total]) });
    assert.equal(tapes.length, 203);
    assert.ok(tapes.every(t => t.clientId === 'rg' && t.extractedData._standardized.length === 1));
    const indexQueries = calls.filter(c => c.range);
    assert.deepEqual(indexQueries.map(c => c.range), [[0, 199], [200, 399]]);
    // Solo la marca de edición (un texto) sale de extracted_data; nunca las filas.
    assert.ok(indexQueries.every(c => !c.columns.replace('edited_at:extracted_data->>_editedAt', '').includes('extracted_data')));
    assert.ok(calls.filter(c => c.columns === '*').every(c => c.id && c.client === 'rg'));
    assert.deepEqual(progress[0], [0, 203]);
    assert.deepEqual(progress.at(-1), [203, 203]);
    assert.deepEqual(progress.map(p => p[0]), Array.from({ length: 204 }, (_, i) => i));
    const canceled = new AbortController();
    canceled.abort();
    const beforeCancel = calls.length;
    await assert.rejects(db.getLoanTapes('rg', { signal: canceled.signal }), { name: 'AbortError' });
    assert.equal(calls.length, beforeCancel);

    calls.length = 0;
    const aforo = await db.getLoanTapesForAforo('rg');
    assert.equal(aforo.length, 203);
    assert.ok(aforo.every(tape => tape.clientId === 'rg' && tape.extractedData._standardized.length === 1));
    assert.equal(calls.filter(call => call.columns === '*').length, 0, 'aforo no descarga análisis ni tablas originales cuando hay filas estándar');
    assert.ok(calls.filter(call => !call.range).every(call => call.client === 'rg' && call.id));
    const beforeAforoCancel = calls.length;
    await assert.rejects(db.getLoanTapesForAforo('rg', canceled.signal), { name: 'AbortError' });
    assert.equal(calls.length, beforeAforoCancel);

    fixtures = [{ ...row('sin-fecha'), extracted_data: { _cutoff: '2026-08-31', _standardized: [{ outstanding_balance: 100 }] } }];
    const datedAforo = await db.getLoanTapesForAforo('rg');
    assert.equal(datedAforo[0].extractedData._cutoff, '2026-08-31');

    fixtures = [row('subido-ultimo', 'rg', '2026-01-31'), row('agosto', 'rg', '2026-08-31'), row('septiembre', 'rg', '2026-09-30'), row('ajeno', 'otro')];
    calls.length = 0;
    const detail = await db.getLoanTapesForDetail('rg');
    assert.equal(detail.length, 3);
    assert.deepEqual(calls.filter(c => c.columns === '*').map(c => c.id), ['septiembre', 'agosto']);
    assert.ok(calls.filter(c => c.columns.startsWith('cutoff:')).every(c => c.id && c.client === 'rg'));

    failId = 'septiembre';
    await assert.rejects(db.getLoanTapes('rg'), /statement timeout/);
    await assert.rejects(db.getLoanTapesForDetail('rg'), /statement timeout/);
    await assert.rejects(db.getLoanTapesForAforo('rg'), /statement timeout/);
    failId = '';
    assert.equal(await db.getLoanTapeById('ajeno', 'rg'), undefined);

    fixtures = [row('actual'), row('anterior'), row('ajeno', 'otro')];
    calls.length = 0;
    const timeline = await db.getLoanTapesForLifecycle('rg');
    assert.equal(timeline.length, 2);
    assert.ok(timeline.every(t => t.stats.total === 10 && t.periodDate === '2026-09-30'));
    assert.ok(timeline.every(t => !('extractedData' in t)));
    assert.equal(calls.filter(c => c.columns === '*').length, 0, 'la cronología no descarga documentos completos estandarizados');
    assert.ok(calls.filter(c => !c.range).every(c => c.id && c.client === 'rg'));

    fixtures.push({ ...row('antiguo'), extracted_data: { rows: [{ balance: 25, dpd: 91, file_date: '2025-12-31' }] } });
    calls.length = 0;
    const withLegacy = await db.getLoanTapesForLifecycle('rg');
    assert.deepEqual(withLegacy.find(t => t.id === 'antiguo')?.stats, { count: 1, total: 25, overdue: 1, severe: 1 });
    assert.deepEqual(calls.filter(c => c.columns === '*').map(c => c.id), ['antiguo']);
    calls.length = 0;
    const legacyAforo = await db.getLoanTapesForAforo('rg');
    assert.equal(legacyAforo.find(t => t.id === 'antiguo')?.extractedData.rows[0].balance, 25);
    assert.deepEqual(calls.filter(c => c.columns === '*').map(c => c.id), ['antiguo']);
    failId = 'actual';
    await assert.rejects(db.getLoanTapesForLifecycle('rg'), /statement timeout/);
  } finally {
    supabase.from = original;
  }
});
