import test from 'node:test';
import assert from 'node:assert/strict';
import { mergeAccountRows, undoAccountMerge } from '../src/lib/accountRowMerge';
const rows = [{ name: 'A', value: 10 }, { name: 'B', value: 20 }, { name: 'C', value: 30 }];
const selected = new Set(['otro||A', 'otro||B']);
test('fusion sums only selected accounts and preserves other rows', () => {
  const change = mergeAccountRows(rows, selected, 'AB', 'otro')!;
  assert.equal(change.merged.value, 30);
  assert.deepEqual(change.after[0], rows[2]);
  assert.deepEqual(undoAccountMerge(change.after, change), rows);
});
test('undo preserves subsequent edits and newly added accounts', () => {
  const change = mergeAccountRows(rows, selected, 'AB', 'otro')!;
  const current = [{ name: 'C', value: 99 }, change.merged, { name: 'D', value: 40 }];
  assert.deepEqual(undoAccountMerge(current, change), [current[0], current[2], rows[0], rows[1]]);
});
test('undo refuses to overwrite edited merged or recreated original accounts', () => {
  const change = mergeAccountRows(rows, selected, 'AB', 'otro')!;
  assert.throws(() => undoAccountMerge([rows[2], { ...change.merged, value: 45 }], change));
  assert.throws(() => undoAccountMerge([...change.after, rows[0]], change));
});
test('existing destination and invalid amounts are rejected without changing input', () => {
  assert.throws(() => mergeAccountRows(rows, selected, 'C', 'otro'));
  assert.throws(() => mergeAccountRows([{ name: 'A', value: NaN }], selected, 'AB', 'otro'));
  assert.equal(rows.length, 3);
});
