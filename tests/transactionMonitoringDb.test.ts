import assert from 'node:assert/strict';
import test from 'node:test';
import { db } from '../src/db';
import { supabase } from '../src/lib/supabase';

test('las lecturas individuales y del dashboard reciben el cierre de la transacción desde ajustes', async () => {
  const original = supabase.from;
  const fixtures: Record<string, any[]> = {
    client_settings: [{ client_id: 'c', key: 'finmonitor_transaction_pipeline_meta_c', value: { cerrada: { pipelineStage: 'Terminado' } } }, { client_id: 'otro', key: 'finmonitor_transaction_pipeline_meta_otro', value: { cerrada: { pipelineStage: 'Monitoring' } } }],
    transactions: [{ id: 'cerrada', client_id: 'c', name: 'Cerrada' }, { id: 'activa', client_id: 'c', name: 'Activa' }],
    covenants: [{ id: 'cerrado', client_id: 'c', transaction_id: 'cerrada', type: 'financial' }, { id: 'activo', client_id: 'c', transaction_id: 'activa', type: 'financial' }, { id: 'otro', client_id: 'otro', transaction_id: 'cerrada', type: 'financial' }],
  };
  // El reemplazo vive solo en este proceso de prueba; no consulta ni modifica datos reales.
  supabase.from = ((table: string) => {
    let rows = fixtures[table] || [];
    let single = false;
    const query: any = {
      select: () => query, order: () => query, range: () => query,
      eq: (key: string, value: unknown) => { rows = rows.filter(r => r[key] === value); return query; },
      in: (key: string, values: unknown[]) => { rows = rows.filter(r => values.includes(r[key])); return query; },
      maybeSingle: () => { single = true; return query; },
      then: (resolve: any, reject: any) => Promise.resolve({ data: single ? rows[0] : rows, error: null }).then(resolve, reject),
    };
    return query;
  }) as any;
  try {
    assert.deepEqual((await db.getTransactions('c')).map(t => t.monitoringPaused), [true, false]);
    assert.deepEqual((await db.getCovenants('c')).map(c => c.monitoringPaused), [true, false]);
    assert.equal((await db.getTransactionById('cerrada'))?.monitoringPaused, true);
    assert.equal((await db.getCovenantById('cerrado'))?.monitoringPaused, true);
    assert.deepEqual((await db.getTransactionsForClients(['c'])).c.map(t => t.monitoringPaused), [true, false]);
    const covenants = await db.getCovenantsForClients(['c', 'otro']);
    assert.deepEqual(covenants.c.map(c => c.monitoringPaused), [true, false]);
    assert.equal(covenants.otro[0].monitoringPaused, false);
  } finally {
    supabase.from = original;
  }
});
