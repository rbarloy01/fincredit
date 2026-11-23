// Datos del bloque "Co-acreditados" del reporte de monitoreo: facilities compartidas (propias con co-acreditados y de
// otros titulares donde participa el cliente), reparto de la deuda por quién dispuso y los indicadores de cada
// acreditado lado a lado. Cada facility cuenta una sola vez (coBorrowers.ts, regla C3).

import { db, type Transaction } from '../../db';
import type { FacilityDisposition } from '../../lib/facilityLife';
import { coBorrowersKey, jointExposure, splitFacility, type CoBorrowerMap, type FacilitySplit } from '../../lib/coBorrowers';
import { loadSharedFacilities } from '../transactions/CoBorrowersEditor';
import { evaluateCovenantAuto, getMetric } from '../../lib/financialMetrics';

export interface CoBorrowerParticipant {
  id: string;
  name: string;
  latestPeriod: string | null;
  totalAssets: number | null;
  equity: number | null;
  totalDebt: number | null;
  netIncome: number | null;
  covenants: { total: number; cumple: number; alerta: number; incumple: number; sinDato: number };
}

export interface CoBorrowerReport {
  facilities: Array<{ tx: Transaction; split: FacilitySplit }>;
  participants: CoBorrowerParticipant[];
  joint: ReturnType<typeof jointExposure>;
}

export async function loadCoBorrowerReport(clientId: string, transactions: Transaction[]): Promise<CoBorrowerReport> {
  const [map, dispositions, shared, clients] = await Promise.all([
    db.getClientSetting<CoBorrowerMap>(clientId, coBorrowersKey(clientId), {}),
    db.getClientSetting<Record<string, FacilityDisposition[]>>(clientId, `finmonitor_transaction_dispositions_${clientId}`, {}),
    loadSharedFacilities(clientId),
    db.getClientsLight(),
  ]);
  const own = transactions.filter(tx => (map[tx.id] || []).length).map(tx => ({ tx, split: splitFacility(tx, dispositions[tx.id] || [], clientId, map[tx.id]) }));
  const facilities = [...own, ...shared];
  const ids = [...new Set(facilities.flatMap(f => f.split.participants))];
  const participants = await Promise.all(ids.map(async id => {
    const [statements, covenants] = await Promise.all([db.getStatements(id), db.getCovenants(id)]);
    const sorted = [...statements].sort((a, b) => a.periodDate.localeCompare(b.periodDate));
    const latest = sorted.at(-1);
    const counts = { total: 0, cumple: 0, alerta: 0, incumple: 0, sinDato: 0 };
    covenants.filter(c => c.type === 'financial').forEach(c => {
      const r = evaluateCovenantAuto(c, sorted);
      counts.total += 1;
      if (r.status === 'cumple') counts.cumple += 1;
      else if (r.status === 'alerta') counts.alerta += 1;
      else if (r.status === 'incumple') counts.incumple += 1;
      else if (r.status === 'sin_dato') counts.sinDato += 1;
    });
    const m = (k: string) => (latest ? getMetric(latest, k) : null);
    return {
      id, name: clients.find(c => c.id === id)?.name || 'Cliente sin nombre', latestPeriod: latest?.periodDate ?? null,
      totalAssets: m('totalAssets'), equity: m('equity'), totalDebt: m('totalDebt'), netIncome: m('netIncome'), covenants: counts,
    };
  }));
  return { facilities, participants, joint: jointExposure(facilities.map(f => f.split)) };
}
