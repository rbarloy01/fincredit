// Co-acreditados de una facility.
//
// Reglas del usuario (2026-11-09):
//  C1. Una facility vive en UN cliente (el titular) y puede tener co-acreditados, que siempre son clientes dados de alta.
//      Los co-acreditados no copian la facility: el titular guarda la lista y cada co-acreditado guarda solo un vínculo
//      {titular, facility}, para que ningún total cuente la misma línea dos veces.
//  C2. Cada disposición dice quién dispuso (borrowerClientId). Sin dato, se atribuye al titular y se marca como tal.
//  C3. La deuda se reparte por lo que dispuso cada acreditado; la suma entre todos nunca supera la línea autorizada:
//      si entre los dos dispusieron 20 M de una línea de 20 M, el total es 20 M, no 40 M. Si las disposiciones capturadas
//      exceden el autorizado, el total se topa en el autorizado y se avisa (cada parte se ajusta en proporción).
//  C4. Los acreditados unidos por al menos una facility forman un grupo de co-acreditados que se monitorea en conjunto.

import { dispositionBalance, dispositionStatus, facilityUsage, type FacilityDisposition, type FacilityLike } from './facilityLife';
import { parseFinancialNumber } from './numberParsing';

export const coBorrowersKey = (clientId: string) => `finmonitor_transaction_coborrowers_${clientId}`;
export const coBorrowerLinksKey = (clientId: string) => `finmonitor_coborrower_links_${clientId}`;

/** En el titular: facility → clientes co-acreditados (sin el titular). */
export type CoBorrowerMap = Record<string, string[]>;
/** En el co-acreditado: facilities de otros clientes en las que participa. */
export interface CoBorrowerLink { ownerClientId: string; transactionId: string }

export interface BorrowerShare {
  clientId: string;
  isOwner: boolean;
  /** Σ histórica de lo que dispuso (sin tope) */
  disbursed: number;
  /** saldo vigente atribuido (después del tope de la línea) */
  outstanding: number;
  /** saldo vigente capturado antes del tope */
  rawOutstanding: number;
  share: number | null;
  /** disposiciones sin "quién dispuso" que se atribuyeron al titular */
  inferredCount: number;
}

export interface FacilitySplit {
  transactionId: string;
  ownerClientId: string;
  participants: string[];
  authorized: number;
  /** saldo vigente de la facility contado UNA vez y topado en la línea */
  outstanding: number;
  rawOutstanding: number;
  capped: boolean;
  shares: BorrowerShare[];
  notes: string[];
}

const amount = (d: FacilityDisposition) => parseFinancialNumber(d.amount) || 0;

export function facilityParticipants(ownerClientId: string, coBorrowers: string[] = []): string[] {
  return [ownerClientId, ...coBorrowers.filter((id, i, arr) => id && id !== ownerClientId && arr.indexOf(id) === i)];
}

export function splitFacility(tx: FacilityLike & { id: string }, dispositions: FacilityDisposition[], ownerClientId: string, coBorrowers: string[] = []): FacilitySplit {
  const participants = facilityParticipants(ownerClientId, coBorrowers);
  const usage = facilityUsage(tx, dispositions);
  const notes: string[] = [];
  const who = (d: FacilityDisposition) => (d.borrowerClientId && participants.includes(d.borrowerClientId) ? d.borrowerClientId : ownerClientId);
  const raw = participants.map(clientId => {
    const mine = dispositions.filter(d => who(d) === clientId);
    return {
      clientId,
      isOwner: clientId === ownerClientId,
      disbursed: mine.reduce((s, d) => s + amount(d), 0),
      rawOutstanding: mine.filter(d => dispositionStatus(d) === 'vigente').reduce((s, d) => s + dispositionBalance(d), 0),
      inferredCount: clientId === ownerClientId ? dispositions.filter(d => !d.borrowerClientId || !participants.includes(d.borrowerClientId)).length : 0,
    };
  });
  const rawOutstanding = raw.reduce((s, r) => s + r.rawOutstanding, 0);
  const authorized = usage.authorized;
  const capped = authorized > 0 && rawOutstanding > authorized + 0.5;
  const outstanding = capped ? authorized : rawOutstanding;
  const factor = rawOutstanding > 0 ? outstanding / rawOutstanding : 0;
  if (capped) notes.push(`Las disposiciones vigentes capturadas (${rawOutstanding.toLocaleString('es-MX', { maximumFractionDigits: 2 })}) exceden la línea autorizada: el total se topa en ${authorized.toLocaleString('es-MX', { maximumFractionDigits: 2 })} y cada parte se ajusta en proporción.`);
  const inferred = raw.find(r => r.isOwner)?.inferredCount || 0;
  if (inferred && participants.length > 1) notes.push(`${inferred} disposición(es) sin "quién dispuso" se atribuyen al titular.`);
  return {
    transactionId: tx.id, ownerClientId, participants, authorized, outstanding, rawOutstanding, capped, notes,
    shares: raw.map(r => {
      const value = r.rawOutstanding * factor;
      return { ...r, outstanding: value, share: outstanding > 0 ? value / outstanding : null };
    }),
  };
}

/** Exposición conjunta de varias facilities: cada facility cuenta una sola vez aunque aparezca en varios acreditados. */
export function jointExposure(splits: FacilitySplit[]): { authorized: number; outstanding: number; byClient: Record<string, number> } {
  const seen = new Set<string>();
  const byClient: Record<string, number> = {};
  let authorized = 0, outstanding = 0;
  splits.forEach(s => {
    if (seen.has(s.transactionId)) return;
    seen.add(s.transactionId);
    authorized += s.authorized;
    outstanding += s.outstanding;
    s.shares.forEach(sh => { byClient[sh.clientId] = (byClient[sh.clientId] || 0) + sh.outstanding; });
  });
  return { authorized, outstanding, byClient };
}

/** Grupos de acreditados unidos por al menos una facility compartida (componentes conexos). */
export function coBorrowerGroups(facilities: Array<{ ownerClientId: string; coBorrowers: string[] }>): string[][] {
  const parent = new Map<string, string>();
  const find = (x: string): string => { const p = parent.get(x) ?? x; if (p === x) return x; const r = find(p); parent.set(x, r); return r; };
  const union = (a: string, b: string) => { parent.set(a, find(a)); parent.set(b, find(b)); const ra = find(a), rb = find(b); if (ra !== rb) parent.set(rb, ra); };
  facilities.forEach(f => facilityParticipants(f.ownerClientId, f.coBorrowers).forEach(id => union(f.ownerClientId, id)));
  const groups = new Map<string, string[]>();
  [...parent.keys()].forEach(id => { const r = find(id); if (!groups.has(r)) groups.set(r, []); groups.get(r)!.push(id); });
  return [...groups.values()].filter(g => g.length > 1);
}

/** Vínculos que debe tener cada co-acreditado después de guardar la lista de una facility (alta y baja). */
export function syncCoBorrowerLinks(current: CoBorrowerLink[], link: CoBorrowerLink, isMember: boolean): CoBorrowerLink[] {
  const others = current.filter(l => !(l.ownerClientId === link.ownerClientId && l.transactionId === link.transactionId));
  return isMember ? [...others, link] : others;
}
