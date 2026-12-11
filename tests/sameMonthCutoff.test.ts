import assert from 'node:assert/strict';
import test from 'node:test';
import { unifySameMonthCutoffs } from '../src/lib/loanTapeImport';

test('un archivo con hojas al 30 y al 31 del mismo mes queda como un solo corte (APEM oct-26)', () => {
  const rows = [
    ...Array.from({ length: 3 }, () => ({ file_date: '2026-10-30' })),
    ...Array.from({ length: 2 }, () => ({ file_date: '2026-10-31' })),
  ];
  const msgs: string[] = [];
  assert.equal(unifySameMonthCutoffs(rows, msgs), 3);
  assert.deepEqual([...new Set(rows.map(r => r.file_date))], ['2026-10-31']);
  assert.match(msgs[0], /2026-10-30/);
});

test('meses distintos no se juntan y un solo corte no cambia nada', () => {
  const rows = [{ file_date: '2026-09-30' }, { file_date: '2026-10-31' }, { file_date: null }];
  assert.equal(unifySameMonthCutoffs(rows), 0);
  assert.deepEqual(rows.map(r => r.file_date), ['2026-09-30', '2026-10-31', null]);
});
