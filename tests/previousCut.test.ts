import test from 'node:test';
import assert from 'node:assert/strict';
import { balanceChange, balanceChangeMessage, tapeCuts } from '../src/lib/previousCut';

const rows = (cutoff: string | null, ...b: number[]) => b.map(outstanding_balance => ({ file_date: cutoff, outstanding_balance }));

test('compara contra el corte anterior por fecha, no contra el último archivo subido', () => {
  const others = [{ fileName: '231031 - Cartera.xlsx', cutoff: '2023-10-31', total: 1244 }, { fileName: 'oct.xlsx', cutoff: '2026-10-31', total: 2000 }, { fileName: 'dic.xlsx', cutoff: '2026-12-31', total: 9000 }];
  const c = balanceChange('nov.xlsx', rows('2026-11-30', 1000, 1100), others)!;
  assert.equal(c.previousCutoff, '2026-10-31');
  assert.ok(Math.abs(c.deltaPct - 0.05) < 1e-9);
  assert.equal(balanceChangeMessage(c), null);
  assert.match(balanceChangeMessage(balanceChange('nov.xlsx', rows('2026-11-30', 1000), others))!, /-50\.00% vs\. oct-26 \(\$2,000\)/);
});

test('sin corte anterior, sin fecha o con otra versión del mismo mes no compara', () => {
  const same = [{ fileName: 'nov v1.xlsx', cutoff: '2026-11-28', total: 10 }];
  assert.equal(balanceChange('nov.xlsx', rows('2026-11-30', 1000), same), null);
  assert.equal(balanceChange('x.xlsx', rows(null, 1000), [{ fileName: 'a', cutoff: '2026-10-31', total: 5 }]), null);
});

test('más de 3 meses entre cortes no se compara', () => {
  const at = (cutoff: string) => balanceChange('nov.xlsx', rows('2026-11-30', 1000), [{ fileName: 'a', cutoff, total: 100 }]);
  assert.ok(at('2026-08-31'));
  assert.equal(at('2026-07-31'), null);
});

test('varios archivos en el mes anterior: usa el del mismo tipo o no compara', () => {
  const others = [{ fileName: '260131 - Loan Tape - Crédito - CX.xlsx', cutoff: '2026-01-31', total: 100 }, { fileName: '260131 - Loan Tape - Factoraje - CX.xlsx', cutoff: '2026-01-31', total: 900 }];
  assert.equal(balanceChange('260228 - Loan Tape - Factoraje - CX.xlsx', rows('2026-02-28', 990), others)!.previousTotal, 900);
  assert.equal(balanceChange('Cartera total.xlsx', rows('2026-02-28', 990), others), null);
  assert.equal(balanceChange('260228 - Loan Tape - Crédito - CX.xlsx', rows('2026-02-28', 95), [others[1]]), null);
});

test('un archivo con varios meses da un total por mes', () => {
  assert.deepEqual(tapeCuts('m', [...rows('2026-02-28', 5), ...rows('2026-01-31', 1, 2)]).map(c => [c.cutoff, c.total]), [['2026-01-31', 3], ['2026-02-28', 5]]);
});
