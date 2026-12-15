import type { Covenant_DB } from '../db';

// Margen de alerta (amarillo) de cada covenant: qué tan cerca del límite tiene que estar un valor que cumple para
// marcarse "alerta". Se guarda por covenant en formulaByPeriod, en las mismas unidades del umbral guardado
// (covenants en %: fracción, 0.05 = 5 puntos porcentuales).
// Regla del usuario (2026-12-15): la alerta es por covenant; los de % usan 5 puntos porcentuales por omisión.
// Antes era 15% relativo al límite (con un límite de 80% todo arriba de 68% salía amarillo).
export const ALERT_MARGIN_KEY = '__finmonitor_alert_margin__';
export const DEFAULT_PERCENT_ALERT_PP = 0.05;
export const DEFAULT_RELATIVE_ALERT = 0.15;

export function storedAlertMargin(cov: Pick<Covenant_DB, 'formulaByPeriod'>): number | null {
  const raw = cov.formulaByPeriod?.[ALERT_MARGIN_KEY];
  if (raw === undefined || raw === null || String(raw).trim() === '') return null;
  const n = Number(raw);
  return Number.isFinite(n) && n >= 0 ? n : null;
}

// Margen absoluto (unidades del umbral) que aplica a este covenant.
export function alertMarginFor(cov: Pick<Covenant_DB, 'formulaByPeriod'>, threshold: number, percent: boolean): number {
  const stored = storedAlertMargin(cov);
  if (stored !== null) return stored;
  // Límite en 0 (p. ej. pérdidas ≤ 0%): sin margen propio no hay "cerca del límite", como antes.
  if (threshold === 0) return 0;
  return percent ? DEFAULT_PERCENT_ALERT_PP : Math.abs(threshold) * DEFAULT_RELATIVE_ALERT;
}

// Un valor que cumple está en alerta si queda dentro del margen del límite.
export function isNearLimit(value: number, threshold: number, margin: number): boolean {
  return margin > 0 && Math.abs(value - threshold) < margin - 1e-12;
}

export function withAlertMargin(cov: Pick<Covenant_DB, 'formulaByPeriod'>, margin: number | null): Record<string, string> {
  const next = { ...(cov.formulaByPeriod || {}) };
  if (margin === null) delete next[ALERT_MARGIN_KEY];
  else next[ALERT_MARGIN_KEY] = String(margin);
  return next;
}
