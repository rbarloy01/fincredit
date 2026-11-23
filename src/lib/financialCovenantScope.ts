import type { Covenant_DB, FinancialStatement_DB, Transaction } from '../db';
import { facilityLife, statementsDuringLife, type FacilityDisposition } from './facilityLife';

// Cada registro conserva su límite y su facility, aunque otro tenga el mismo nombre o fórmula.
// Solo se sustituye una sugerencia virtual por un indicador general ya guardado con esa fórmula exacta.
export function mergeFinancialCovenants(standard: Covenant_DB[], saved: Covenant_DB[]): Covenant_DB[] {
  const bases = standard.map(base => saved.find(c => !c.transactionId && c.formula === base.formula) || base);
  const byId = new Map<string, Covenant_DB>();
  for (const covenant of [...bases, ...saved]) byId.set(covenant.id, covenant);
  return [...byId.values()];
}

export function financialCovenantsForFacility(covenants: Covenant_DB[], scope: string): Covenant_DB[] {
  if (scope === 'all') return covenants;
  return covenants.filter(c => scope === 'general' || !scope ? !c.transactionId : c.transactionId === scope);
}

export function covenantCreationFacility(scope: string): string | undefined {
  return scope && scope !== 'all' && scope !== 'general' ? scope : undefined;
}

export function financialCovenantLabel(covenant: Pick<Covenant_DB, 'name' | 'transactionId'>, transactions: Array<{ id: string; name: string }>): string {
  const facility = covenant.transactionId ? transactions.find(t => t.id === covenant.transactionId)?.name || 'Facility sin nombre' : 'General del cliente';
  return `${covenant.name} · ${facility}`;
}

export function financialCovenantStatements(
  covenant: Pick<Covenant_DB, 'transactionId'>,
  statements: FinancialStatement_DB[],
  transactions: Transaction[],
  dispositions: Record<string, FacilityDisposition[]> = {},
  stages: Record<string, { pipelineStage?: string; closedAt?: string }> = {},
): FinancialStatement_DB[] {
  if (!covenant.transactionId) return statements;
  const tx = transactions.find(item => item.id === covenant.transactionId);
  if (!tx) return [];
  return statementsDuringLife(statements, facilityLife({ ...tx, closedAt: stages[tx.id]?.closedAt }, dispositions[tx.id] || [], stages[tx.id]?.pipelineStage));
}

// Compartir el cálculo crea aplicaciones independientes; nunca traslada el historial ni el estatus manual.
export function financialCovenantCopies(
  source: Covenant_DB,
  targetIds: string[],
  transactions: Transaction[],
  existing: Covenant_DB[],
): Array<Omit<Covenant_DB, 'id' | 'createdAt'>> {
  if (source.type !== 'financial') throw new Error('Solo se pueden compartir indicadores financieros.');
  if (!targetIds.length) throw new Error('Selecciona al menos una transacción.');
  return [...new Set(targetIds)].map(transactionId => {
    const tx = transactions.find(item => item.id === transactionId && item.clientId === source.clientId);
    if (!tx || transactionId === source.transactionId) throw new Error('Selecciona otra transacción del mismo cliente.');
    if (existing.some(c => c.transactionId === transactionId && c.type === 'financial' && c.name === source.name && c.formula === source.formula)) {
      throw new Error(`«${tx.name}» ya tiene este indicador. Revisa su límite antes de agregar otro.`);
    }
    return {
      clientId: source.clientId, transactionId, name: source.name, type: 'financial',
      formula: source.formula, threshold: source.threshold, operator: source.operator,
      description: source.description, isCustom: true,
    };
  });
}
