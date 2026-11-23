import test from 'node:test';
import assert from 'node:assert/strict';
import { db } from '../src/db';
import { supabase } from '../src/lib/supabase';
import { buildPipelineSummary } from '../src/lib/pipelineAnalytics';

// Datos simulados: no se modifica ninguna cuenta ni transacción real.
test('CRM y dashboard releen cambios de transacciones y ajustes sin sincronizar copias', async () => {
  const original = supabase.from;
  const fixtures: Record<string, any[]> = {
    transactions: [{ id: 'a', client_id: 'c', name: 'Línea', original_amount: 100, currency: 'MXN' }, { id: 'b', client_id: 'otro', name: 'Línea', original_amount: 900 }],
    client_settings: [
      { client_id: 'c', key: 'master_org_pipeline', value: { underwriting: null, monitoring: [], historial: [] } },
      { client_id: 'c', key: 'finmonitor_transaction_pipeline_meta_c', value: { a: { currentBalance: '25', pipelineStage: 'Monitoring', monitoringStatus: 'Cumplimiento' } } },
      { client_id: 'otro', key: 'finmonitor_transaction_pipeline_meta_otro', value: { a: { currentBalance: '999', pipelineStage: 'Terminado' } } },
    ],
  };
  let failSettings = false;
  supabase.from = ((table: string) => {
    let rows = fixtures[table] || [];
    const query: any = {
      select: () => query, order: () => query,
      range: (start: number, end: number) => { rows = rows.slice(start, end + 1); return query; },
      in: (key: string, values: unknown[]) => { rows = rows.filter(row => values.includes(row[key])); return query; },
      then: (resolve: any, reject: any) => Promise.resolve({ data: rows, error: table === 'client_settings' && failSettings ? { message: 'falló lectura' } : null }).then(resolve, reject),
    };
    return query;
  }) as any;
  try {
    let result = await db.getCrmPipelinesForClients(['c', 'otro']);
    assert.equal(result.c.monitoring[0].saldoActual, 25);
    assert.equal(result.c.monitoring[0].estatus, 'Cumplimiento');
    assert.equal(result.otro.monitoring[0].transactionId, 'b');
    fixtures.transactions[0].original_amount = 200;
    fixtures.transactions[0].name = 'Nombre actualizado';
    fixtures.client_settings[1].value.a = { currentBalance: '80', pipelineStage: 'Terminado', monitoringStatus: 'Incumplimiento' };
    result = await db.getCrmPipelinesForClients(['c']);
    assert.equal(result.c.monitoring[0].monto, 200);
    assert.equal(result.c.monitoring[0].contrato, 'Nombre actualizado');
    assert.equal(result.c.monitoring[0].saldoActual, 80);
    assert.equal(result.c.monitoring[0].estatus, 'Sin monitoreo');
    const summary = buildPipelineSummary([{ id: 'c', name: 'Cliente', status: 'activo' }] as any, {}, result);
    assert.equal(summary.monitoring.creditosActivos, 0);
    assert.equal(summary.monitoring.clientesIncumplimiento.length, 0);
    failSettings = true;
    await assert.rejects(db.getCrmPipelinesForClients(['c'], { c: [] }), /falló lectura/);
  } finally { supabase.from = original; }
});
