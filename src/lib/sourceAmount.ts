// Monto original en dólares con saldo en pesos (CAPEM desde jul-26): el archivo convierte los saldos de los créditos USD a
// MXN pero deja "Monto Original" en dólares, así que un crédito de USD 250,000 parecía deber 5 veces lo que se le prestó.
// Se detecta por los datos (la mayoría de los créditos USD deben más que su monto) y se convierte con el tipo de cambio que
// trae el propio archivo. Sin tipo de cambio, el monto queda sin dato: nunca se comparan pesos contra dólares.
export interface SourceAmount {
  source_amount?: number | null;            // monto original en su moneda, tal como viene en el archivo
  source_amount_currency?: string | null;
}

const OVER = 1.05;
const isUsd = (c: string) => /\b(usd|dolar|dolares|dll|dlls|dollar|dollars)\b/.test(c);

// "TIPO CAMBIO:" arriba de la tabla, con el valor en la celda de abajo o en la de la derecha.
export function bannerFxRate(rows: any[][], headerIdx: number, normalize: (v: any) => string, parse: (v: any) => number | null): number | null {
  for (let i = 0; i < headerIdx; i++) {
    const j = (rows[i] || []).findIndex(c => /^tipo (de )?cambio$/.test(normalize(c)));
    if (j < 0) continue;
    for (const v of [rows[i + 1]?.[j], rows[i][j + 1]]) { const n = parse(v); if (n !== null && n >= 5 && n <= 50) return n; }
  }
  return null;
}

export function convertUsdAmounts<T extends { amount: number | null; outstanding_balance: number | null }>(loans: T[], currencies: any[], fx: number | null, normalize: (v: any) => string): { loans: Array<T & SourceAmount>; converted: number; withoutRate: number } {
  const usd = loans.map((l, i) => isUsd(normalize(currencies[i])) && l.amount !== null && l.amount > 0);
  const comparable = loans.filter((l, i) => usd[i] && (l.outstanding_balance || 0) > 0);
  const over = comparable.filter(l => (l.outstanding_balance as number) > (l.amount as number) * OVER).length;
  if (!comparable.length || over / comparable.length <= 0.5) return { loans, converted: 0, withoutRate: 0 };
  const count = usd.filter(Boolean).length;
  return {
    loans: loans.map((l, i) => (usd[i] ? { ...l, amount: fx ? Math.round((l.amount as number) * fx * 100) / 100 : null, source_amount: l.amount, source_amount_currency: 'USD' } : l)),
    converted: fx ? count : 0, withoutRate: fx ? 0 : count,
  };
}
