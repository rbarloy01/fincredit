// Métricas de cartera tomadas DIRECTO del loan tape para los indicadores financieros.
//
// Regla (2026-10-12, el usuario): la cartera vencida y la cartera total de los indicadores salen del loan tape del
// mismo corte cuando existe; el estado financiero queda como respaldo. Clasificación con portfolioRules (vigente 0-30,
// atrasada 31-89, vencida 90+), solo créditos vivos (activeRows). Se guarda un resumen pequeño por corte en
// client_settings para no cargar los loan tapes completos al calcular indicadores (getMetric es síncrono).

import { db, type LoanTape_DB } from '../db/index';
import { loadAccountFeedback, loadAccountFeedbackForClients } from './accountFeedback';
import { activeRows, type MappingNote, type StandardLoan } from './loanTapeAnalytics';
import { rateIsSpreadColumn, rateProfile } from './loanTapeRates';
import { DPD_BUCKET_DEFS, classifyDpd } from './portfolioRules';
import { productMixOf } from './benchmarkMath';
import { TAPE_PORTFOLIO_KEY, setTapePortfolioCache, tapeBucketKey, tapePortfolioCached, type TapePortfolio, type TapePortfolioPoint } from './tapePortfolioCache';

export { TAPE_PORTFOLIO_KEY, tapeMetric, tapePointForPeriod, type TapePortfolio, type TapePortfolioPoint } from './tapePortfolioCache';

const bal = (r: StandardLoan) => (typeof r.outstanding_balance === 'number' && Number.isFinite(r.outstanding_balance) ? r.outstanding_balance : 0);

export function tapePortfolioPoints(rows: StandardLoan[], fileName: string, mappingReport: MappingNote[] = []): TapePortfolioPoint[] {
  const spreadColumn = rateIsSpreadColumn(mappingReport);
  const byCutoff = new Map<string, StandardLoan[]>();
  activeRows(rows).forEach(r => {
    if (!r.file_date) return;
    // push, no `[...lista, r]`: copiar la lista en cada renglón era O(n²) (4 min con los 295k créditos de VEXI).
    const list = byCutoff.get(r.file_date); if (list) list.push(r); else byCutoff.set(r.file_date, [r]);
  });
  return [...byCutoff.entries()].map(([cutoff, list]) => {
    const sum = (k: ReturnType<typeof classifyDpd>) => list.filter(r => classifyDpd(r.days_overdue) === k).reduce((a, r) => a + bal(r), 0);
    const atrasada = sum('atrasada'), vencida = sum('vencida');
    // Tasa activa de la cartera vigente: reportada + qué parte es TIIE + sobretasa (la TIIE se suma al consultar).
    const rp = rateProfile(list.filter(r => classifyDpd(r.days_overdue) === 'vigente'), spreadColumn);
    return {
      waRate: rp.waReported, variableShare: rp.variableShare, assumedVariable: rp.assumedShare,
      cutoff, fileName, loans: list.length,
      balance: list.reduce((a, r) => a + bal(r), 0),
      vigente: sum('vigente'), atrasada, vencida, sinDato: sum('sin_dato'), pastDue30: atrasada + vencida,
      productMix: productMixOf(list),
      ...tapeDetail(list, cutoff),
    };
  });
}

// Cobertura mínima de un campo (por saldo) para reportarlo; con menos, el dato queda sin dato en vez de parcial.
const FIELD_MIN_COVERAGE = 0.8;
// Ventana de cosecha para IMOR 16: créditos originados después de (corte − 16 meses) y hasta el corte.
export function monthsBefore(cutoff: string, months: number): string {
  const [y, m, d] = cutoff.slice(0, 10).split('-').map(Number);
  const total = y * 12 + (m - 1) - months;
  const yy = Math.floor(total / 12), mm = total % 12 + 1;
  const last = new Date(Date.UTC(yy, mm, 0)).getUTCDate();
  return `${yy}-${String(mm).padStart(2, '0')}-${String(Math.min(d, last)).padStart(2, '0')}`;
}

function tapeDetail(list: StandardLoan[], cutoff: string): Pick<TapePortfolioPoint, 'dpdBuckets' | 'top1' | 'top10' | 'originated' | 'originated16Balance' | 'vencidaOriginated16' | 'overdueByQuality'> {
  const total = list.reduce((a, r) => a + bal(r), 0);
  const covered = (pred: (r: StandardLoan) => boolean) => total > 0 && list.filter(pred).reduce((a, r) => a + bal(r), 0) / total >= FIELD_MIN_COVERAGE;
  const hasDpd = (r: StandardLoan) => typeof r.days_overdue === 'number' && Number.isFinite(r.days_overdue);
  const dpdBuckets = covered(hasDpd) ? Object.fromEntries(DPD_BUCKET_DEFS.map(d => [tapeBucketKey(d.min)!, list.filter(r => hasDpd(r) && r.days_overdue! >= d.min && r.days_overdue! <= d.max).reduce((a, r) => a + bal(r), 0)])) : null;
  const name = (r: StandardLoan) => String(r.client || '').trim().toUpperCase().replace(/\s+/g, ' ');
  let top1: number | null = null, top10: number | null = null;
  if (covered(r => !!name(r))) {
    const byClient = new Map<string, number>();
    list.filter(r => name(r)).forEach(r => byClient.set(name(r), (byClient.get(name(r)) || 0) + bal(r)));
    const sorted = [...byClient.values()].sort((a, b) => b - a);
    top1 = sorted[0] ?? 0; top10 = sorted.slice(0, 10).reduce((a, v) => a + v, 0);
  }
  const month = cutoff.slice(0, 7);
  const originated = covered(r => !!r.start_date) ? list.filter(r => String(r.start_date || '').slice(0, 7) === month).reduce((a, r) => a + (typeof r.amount === 'number' && Number.isFinite(r.amount) ? r.amount : 0), 0) : null;
  // IMOR 16 (contratos tipo Red Girasol): vencida (portfolioRules) de lo originado en los últimos 16 meses ÷ saldo de lo
  // originado en esos 16 meses. Requiere fecha de inicio y días de atraso para la gran mayoría del saldo.
  let originated16Balance: number | null = null, vencidaOriginated16: number | null = null;
  if (covered(r => !!r.start_date) && covered(hasDpd)) {
    const from = monthsBefore(cutoff, 16), to = cutoff.slice(0, 10);
    const window = list.filter(r => { const sd = String(r.start_date || '').slice(0, 10); return sd > from && sd <= to; });
    originated16Balance = window.reduce((a, r) => a + bal(r), 0);
    vencidaOriginated16 = window.filter(r => hasDpd(r) && classifyDpd(r.days_overdue) === 'vencida').reduce((a, r) => a + bal(r), 0);
  }
  // Monto exigible no pagado por calidad de cartera: de un crédito vencido con saldo 5 solo 2 están realmente sin pagar.
  // Se toma la columna del tape (nunca más que el saldo del crédito). Requiere el dato para la gran mayoría del saldo.
  const hasOverdue = (r: StandardLoan) => typeof r.overdue_amount === 'number' && Number.isFinite(r.overdue_amount);
  let overdueByQuality: TapePortfolioPoint['overdueByQuality'] = null;
  if (covered(hasOverdue)) {
    const due = (r: StandardLoan) => Math.min(bal(r), Math.max(0, r.overdue_amount ?? 0));
    const by = (k: ReturnType<typeof classifyDpd>) => list.filter(r => classifyDpd(r.days_overdue) === k).reduce((a, r) => a + due(r), 0);
    overdueByQuality = { vigente: by('vigente'), atrasada: by('atrasada'), vencida: by('vencida'), sinDato: by('sin_dato'), total: list.reduce((a, r) => a + due(r), 0) };
  }
  return { dpdBuckets, top1, top10, originated, originated16Balance, vencidaOriginated16, overdueByQuality };
}

export function tapePortfolioFromTapes(tapes: LoanTape_DB[]): TapePortfolio {
  const out: TapePortfolio = {};
  tapes.forEach(t => {
    const rows = t.extractedData?._standardized;
    if (!Array.isArray(rows) || !rows.length) return;
    tapePortfolioPoints(rows, t.fileName || t.name || '', t.extractedData?._mappingReport || []).forEach(p => { out[p.cutoff] = p; });
  });
  return out;
}

// También hidrata las correcciones de cuentas del analista (accountFeedback): todas las vistas que calculan indicadores
// cargan el tape antes de calcular, así que aquí la deuda/capital corregidos valen igual en todas las pantallas.
export async function loadTapePortfolio(clientId: string): Promise<TapePortfolio> {
  const [v] = await Promise.all([
    db.getClientSetting<TapePortfolio>(clientId, TAPE_PORTFOLIO_KEY, {}).catch(() => ({} as TapePortfolio)),
    loadAccountFeedback(clientId).catch(() => null),
  ]);
  setTapePortfolioCache(clientId, v);
  return v;
}

export async function loadTapePortfolioForClients(clientIds: string[]): Promise<void> {
  if (!clientIds.length) return;
  const [all] = await Promise.all([
    db.getClientSettingsForClients<TapePortfolio>(clientIds, TAPE_PORTFOLIO_KEY).catch(() => ({} as Record<string, TapePortfolio>)),
    loadAccountFeedbackForClients(clientIds).catch(() => undefined),
  ]);
  clientIds.forEach(id => setTapePortfolioCache(id, all[id] || {}));
}

// Se llama cuando el panel de loan tapes tiene los tapes completos (al cargar o subir): recalcula y guarda solo si cambió.
export async function syncTapePortfolio(clientId: string, tapes: LoanTape_DB[]): Promise<void> {
  const fresh = tapePortfolioFromTapes(tapes);
  const current = tapePortfolioCached(clientId);
  setTapePortfolioCache(clientId, fresh);
  if (JSON.stringify(current || {}) === JSON.stringify(fresh)) return;
  await db.setClientSetting(clientId, TAPE_PORTFOLIO_KEY, fresh).catch(() => undefined);
}

