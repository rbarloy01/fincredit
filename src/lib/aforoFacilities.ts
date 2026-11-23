import type { Covenant_DB, Transaction } from '../db';
import { parseNullableFinancialNumber } from './numberParsing';
import { covenantPeriodRules } from './covenantPeriodRules';

export const AFORO_FACILITY_FORMULA = 'aforo:facility';

// El colateral se captura en Aforo; nunca se sustituye por activo total ni por pasivos.
export function facilityAforoDraft(clientId: string, transactionId: string, input: string): Omit<Covenant_DB, 'id' | 'createdAt'> {
  if (!clientId || !transactionId) throw new Error('Selecciona una transacción del cliente.');
  const raw = input.trim().replace(/x$/i, '').replace(',', '.');
  const number = Number(raw.replace(/%$/, ''));
  const ratio = raw.endsWith('%') ? number / 100 : number;
  if (!raw || !Number.isFinite(ratio) || ratio <= 0) throw new Error('Captura un aforo positivo, por ejemplo 1.3x o 130%.');
  return { clientId, transactionId, name: 'Aforo', type: 'financial', formula: AFORO_FACILITY_FORMULA, operator: 'gte', threshold: String(ratio), description: 'Colateral elegible ÷ deuda de esta facility. Se mide con los cortes guardados en Aforo.\nUnidad de medición: veces.', isCustom: true };
}

const hasLimit = (operator: string, threshold: string) => {
  const value = parseNullableFinancialNumber(String(threshold || '').trim().replace(/x$/i, ''));
  return ['gt', 'gte', 'lt', 'lte'].includes(operator) && value !== null && value > 0;
};

// Un límite general o una línea de pasivos no habilitan el aforo de otra transacción.
export function aforoCovenantForFacility(covenants: Covenant_DB[], clientId: string, transactionId: string) {
  if (!transactionId) return undefined;
  return covenants.find(cov => {
    if (cov.clientId !== clientId || cov.transactionId !== transactionId || cov.type !== 'financial' || !/\baforo\b/i.test(cov.name)) return false;
    if (hasLimit(cov.operator, cov.threshold)) return true;
    try { return covenantPeriodRules(cov).some(rule => rule.applies && hasLimit(rule.operator, rule.threshold)); }
    catch { return false; }
  });
}

export function eligibleAforoFacilities(transactions: Transaction[], covenants: Covenant_DB[], clientId: string): Transaction[] {
  return transactions.filter(tx => tx.clientId === clientId && aforoCovenantForFacility(covenants, clientId, tx.id));
}
