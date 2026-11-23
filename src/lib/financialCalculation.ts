// Caché limitada a un cálculo síncrono. No sobrevive a cambios de cuentas, reglas o fuentes.
type Values = WeakMap<object, Map<string, number | null>>;
let active: Values | undefined;

export function withFinancialCalculation<T>(calculate: () => T): T {
  if (active) return calculate();
  active = new WeakMap();
  try { return calculate(); }
  finally { active = undefined; }
}

export function financialCalculationValue(source: object, key: string, calculate: () => number | null): number | null {
  if (!active) return calculate();
  let values = active.get(source);
  if (!values) { values = new Map(); active.set(source, values); }
  if (values.has(key)) return values.get(key)!;
  const value = calculate();
  values.set(key, value);
  return value;
}
