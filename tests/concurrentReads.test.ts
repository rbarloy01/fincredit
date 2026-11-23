import assert from 'node:assert/strict';
import test from 'node:test';
import { concurrentReads } from '../src/lib/concurrentReads';

const turn = () => new Promise<void>(resolve => setImmediate(resolve));

test('lecturas acotadas avanzan en paralelo y devuelven el orden original', async () => {
  const started: number[] = [];
  const finish = new Map<number, (value: string) => void>();
  const result = concurrentReads([0, 1, 2, 3], async value => {
    started.push(value);
    return new Promise<string>(resolve => finish.set(value, resolve));
  });
  assert.deepEqual(started, [0, 1, 2]);
  finish.get(2)!('dos');
  await turn();
  assert.deepEqual(started, [0, 1, 2, 3]);
  finish.get(3)!('tres');
  finish.get(1)!('uno');
  finish.get(0)!('cero');
  assert.deepEqual(await result, ['cero', 'uno', 'dos', 'tres']);
});

test('un error no publica resultados parciales ni inicia el resto de las lecturas', async () => {
  const started: number[] = [];
  await assert.rejects(concurrentReads([0, 1, 2, 3, 4, 5], async value => {
    started.push(value);
    if (value === 0) throw new Error('No se pudo leer el archivo');
    await turn();
    return value;
  }), /No se pudo leer/);
  await turn();
  assert.deepEqual(started, [0, 1, 2]);
});

test('cancelar la pantalla detiene las lecturas pendientes; una carga cancelada no empieza consultas', async () => {
  const controller = new AbortController();
  const started: number[] = [];
  const finish: Array<() => void> = [];
  const result = concurrentReads([0, 1, 2, 3, 4], async value => {
    started.push(value);
    await new Promise<void>(resolve => finish.push(resolve));
    return value;
  }, 3, controller.signal);
  controller.abort();
  finish.forEach(resolve => resolve());
  await assert.rejects(result, { name: 'AbortError' });
  assert.deepEqual(started, [0, 1, 2]);
  await assert.rejects(concurrentReads([1], async () => { throw new Error('No debe ejecutarse'); }, 3, controller.signal), { name: 'AbortError' });
});
