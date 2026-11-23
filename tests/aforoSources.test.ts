import assert from 'node:assert/strict';
import test from 'node:test';
import { availableAforoSources } from '../src/lib/aforoSources';
import type { LoanTape_DB } from '../src/db';
const tape = (extractedData: unknown, fileName = 'RedGirasol_agosto_2026.xlsx', clientId = 'rg') => ({ id: 't1', clientId, name: 'Red Girasol', fileName, uploadDate: '2026-10-15', extractedData }) as LoanTape_DB;
const raw = { Contrato: 'RG-1', Cliente: 'Ana', 'Saldo total': 1000, 'Días de atraso': 0 };

test('aforo reconoce cargas antiguas en rows y en arreglos sin exigir _standardized', () => {
  for (const data of [[raw], { rows: [raw] }, { _standardized: [], rows: [raw] }]) {
    const [source] = availableAforoSources([tape(data)], 'rg');
    assert.equal(source.rows[0].outstanding_balance, 1000);
    assert.deepEqual(source.cutoffs, ['2026-08-31']);
    assert.equal(source.problem, '');
  }
});

test('aforo conserva los valores ya estandarizados y recupera el corte explícito faltante', () => {
  const [source] = availableAforoSources([tape({ _cutoff: '2026-07-31', _standardized: [{ loan_id: 'A', outstanding_balance: 500, days_overdue: 45, file_date: null }] })], 'rg');
  assert.equal(source.rows[0].outstanding_balance, 500);
  assert.deepEqual(source.cutoffs, ['2026-07-31']);
});

test('tapes de otros clientes no aparecen; archivos sin detalle o corte se muestran con explicación', () => {
  const sources = availableAforoSources([
    tape({ rows: [raw] }, 'cartera.xlsx'),
    { ...tape(null, 'archivo.xlsx'), id: 'sin-detalle' },
    tape({ rows: [raw] }, 'otro_agosto_2026.xlsx', 'otro-cliente'),
  ], 'rg');
  assert.equal(sources.length, 2);
  assert.match(sources[0].problem, /Sin fecha de corte/);
  assert.match(sources[1].problem, /Sin detalle/);
  assert.deepEqual(sources[0].cutoffs, []);
});

test('se conservan cortes individuales de un archivo con varios periodos', () => {
  const rows = ['2026-07-31', '2026-08-31'].map(file_date => ({ loan_id: 'A', outstanding_balance: 100, file_date }));
  const [source] = availableAforoSources([tape({ _standardized: rows })], 'rg');
  assert.deepEqual(source.cutoffs, ['2026-07-31', '2026-08-31']);
});

test('aforo recupera tablas de origen y respeta el mapeo corregido del cliente', () => {
  const data = { _source: [{ sheet: 'Cartera', headers: ['Contrato', 'Saldo insoluto', 'Saldo alterno', 'Días de atraso'], rows: [['RG-1', 1000, 700, 0]] }] };
  const [source] = availableAforoSources([tape(data)], 'rg', { 'saldo alterno': 'outstanding_balance', 'saldo insoluto': 'ignore' });
  assert.equal(source.rows[0].outstanding_balance, 700);
  assert.deepEqual(source.cutoffs, ['2026-08-31']);
  assert.equal(source.problem, '');
});
