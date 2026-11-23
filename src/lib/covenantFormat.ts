import type { Covenant_DB } from '../db';
import { covenantDeclaredUnit, isPercentCovenant, resolveCovenantThreshold, standardRatioFormula } from './financialMetrics';
import { resolveCovenantPeriod } from './covenantPeriodRules';

export function formatStandardMetricValue(key: string, value: number | null): string {
  if (value === null || !Number.isFinite(value)) return 'N/D';
  if (key === 'revenue' || key === 'ebitda') return value.toLocaleString('es-MX', { style: 'currency', currency: 'MXN', maximumFractionDigits: 0 });
  return formatCovenantValue(value, { name: '', formula: standardRatioFormula(key), description: '' });
}

export interface CovenantFormatConfig {
  displayMode?: 'auto' | 'number' | 'percent';
  decimals?: number;
}

export function withCovenantUnit(description: string | undefined, unit: 'percent' | 'number'): string {
  const text = (description || '').replace(/(?:\n|^)?Unidad de medición: (?:porcentaje|veces)\.?/gi, '').trim();
  return `${text}${text ? '\n' : ''}Unidad de medición: ${unit === 'percent' ? 'porcentaje' : 'veces'}.`;
}

// Una misma unidad y precisión en Transacciones, Indicadores y sus límites.
export function formatCovenantValue(value: number | null, cov: Pick<Covenant_DB, 'name' | 'formula' | 'description'>, config: CovenantFormatConfig = {}): string {
  if (value === null || !Number.isFinite(value)) return 'N/D';
  const declared = config.displayMode && config.displayMode !== 'auto' ? null : covenantDeclaredUnit(cov);
  // Montos en pesos (p. ej. utilidad neta mínima): compactos con 2 decimales.
  if (declared === 'money') {
    const abs = Math.abs(value), sign = value < 0 ? '-' : '';
    return abs >= 1e6 ? `${sign}$${(abs / 1e6).toFixed(2)}M` : abs >= 1e3 ? `${sign}$${(abs / 1e3).toFixed(2)}K` : `${sign}$${abs.toFixed(2)}`;
  }
  const percent = config.displayMode === 'percent' || ((!config.displayMode || config.displayMode === 'auto') && isPercentCovenant(cov));
  const decimals = Math.max(0, Math.min(6, Number.isFinite(config.decimals) ? Number(config.decimals) : 2));
  const formatted = (percent ? value * 100 : value).toLocaleString('es-MX', { minimumFractionDigits: decimals, maximumFractionDigits: decimals });
  const ratio = /^(ratio:|expr:|aforo:)/.test(cov.formula || '') || (!percent && declared === 'times');
  return `${formatted}${percent ? '%' : ratio ? 'x' : ''}`;
}

export function formatCovenantRequirement(cov: Covenant_DB, config: CovenantFormatConfig = {}): string {
  if (cov.operator === 'none' || !cov.threshold?.trim()) return 'Sin umbral';
  const operators: Record<string, string> = { gte: '≥', gt: '>', lte: '≤', lt: '<' };
  const threshold = resolveCovenantThreshold(cov);
  return `${operators[cov.operator] || ''} ${threshold === null ? 'N/D' : formatCovenantValue(threshold, cov, config)}`.trim();
}

// Límite de la regla vigente en un corte (dispensas o escalones por fecha), no el límite base del contrato.
export function formatCovenantRequirementAt(cov: Covenant_DB, period: string, config: CovenantFormatConfig = {}): string {
  if (!/^\d{4}-\d{2}/.test(period || '')) return formatCovenantRequirement(cov, config);
  const resolved = resolveCovenantPeriod(cov, period, period.slice(0, 7));
  return resolved.applicable ? formatCovenantRequirement(resolved.covenant, config) : 'No aplica';
}

export function parseCovenantLimit(input: string, unit: 'percent' | 'number'): { store: string | null; display: string; error: string } {
  const raw = input.trim();
  if (!raw) return { store: null, display: '', error: '' };
  const cleaned = raw.replace(/\s/g, '').replace(/x$/i, '').replace(/,(?=\d{1,2}$)/, '.').replace(/,/g, '');
  const hasPct = cleaned.endsWith('%');
  const numeric = cleaned.replace(/%$/, '');
  const n = Number(numeric);
  if (!numeric || !Number.isFinite(n) || (unit === 'number' && hasPct) || (unit === 'percent' && /x$/i.test(raw))) return { store: null, display: '', error: 'Escribe un límite con la unidad seleccionada: porcentaje (%) o veces (x).' };
  const value = unit === 'percent' && (hasPct || Math.abs(n) > 1.5) ? n / 100 : n;
  const store = String(Math.round(value * 1e8) / 1e8);
  const display = `${(unit === 'percent' ? value * 100 : value).toLocaleString('es-MX', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}${unit === 'percent' ? '%' : 'x'}`;
  return { store, display, error: '' };
}
