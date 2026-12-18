// Mínimo / máximo con un ciclo: `Math.min(...arreglo)` pasa cada valor como argumento y con cientos de miles de
// créditos (VEXI: 295k) revienta la pila ("Maximum call stack size exceeded") y la ficha del cliente queda en blanco.
// Arreglo vacío → Infinity / -Infinity, igual que Math.min() / Math.max().
export function minOf(values: number[]): number {
  let m = Infinity;
  for (const v of values) if (v < m) m = v;
  return m;
}

export function maxOf(values: number[]): number {
  let m = -Infinity;
  for (const v of values) if (v > m) m = v;
  return m;
}
