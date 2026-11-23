import type { FinancialStatement_DB } from '../db';

const totalNames = new Set(['capitalcontable', 'totalcapitalcontable', 'totaldecapitalcontable', 'totalcapital', 'totaldelcapital', 'sumadelcapital', 'sumadelcapitalcontable', 'patrimonio', 'patrimoniototal', 'totalpatrimonio', 'totaldelpatrimonio', 'totalequity', 'totalstockholdersequity', 'totalshareholdersequity', 'totalownersequity', 'totalownersequities']);

// El total explícito del balance manda sobre el resumen de extracción. No suma
// capital contribuido/ganado junto con sus componentes ni confunde pasivo + capital.
const key = (name: string) => name.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z]/g, '');
const isBalance = (type?: string) => !!type && /^balance_general$|balance/i.test(type);
const assetTotals = new Set(['totalactivo', 'totaldelactivo', 'sumadelactivo', 'activototal', 'activostotales', 'totalactivos']);
const liabilityTotals = new Set(['totalpasivo', 'totaldepasivo', 'totaldelpasivo', 'sumadelpasivo', 'pasivototal']);

export function reportedEquity(statement: FinancialStatement_DB): number | null | undefined {
  const balance = (statement.rawLineItems || []).filter(item => isBalance(item.statementType) && Number.isFinite(item.value));
  const matches = balance.filter(item => totalNames.has(key(item.name)));
  if (!matches.length) return undefined;
  if (matches.every(item => item.value === matches[0].value)) return matches[0].value;
  // Totales de capital distintos (Fondo Monei: "Total Capital" sin el resultado del ejercicio y "Suma del Capital" con él):
  // manda el que cuadra con activo total − pasivo total. Si ninguno cuadra, es ambiguo.
  const one = (names: Set<string>) => { const v = [...new Set(balance.filter(i => names.has(key(i.name))).map(i => i.value))]; return v.length === 1 ? v[0] : null; };
  const assets = one(assetTotals), liabilities = one(liabilityTotals);
  if (assets === null || liabilities === null) return null;
  const fit = matches.filter(item => Math.abs(item.value - (assets - liabilities)) < 1);
  return fit.length && fit.every(item => item.value === fit[0].value) ? fit[0].value : null;
}
