// Acota las lecturas simultáneas y conserva el orden original, aunque terminen en distinto orden.
export async function concurrentReads<T, R>(
  items: readonly T[],
  read: (item: T, index: number) => Promise<R>,
  concurrency = 3,
  signal?: AbortSignal,
): Promise<R[]> {
  if (!Number.isInteger(concurrency) || concurrency < 1) throw new Error('La concurrencia debe ser un entero positivo.');
  signal?.throwIfAborted();
  const results = new Array<R>(items.length);
  let next = 0;
  let failed = false;
  const worker = async () => {
    while (!failed) {
      signal?.throwIfAborted();
      const index = next++;
      if (index >= items.length) return;
      try { results[index] = await read(items[index], index); }
      catch (error) { failed = true; throw error; }
    }
  };
  await Promise.all(Array.from({ length: Math.min(concurrency, items.length) }, worker));
  return results;
}
