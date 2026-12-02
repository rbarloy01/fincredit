import type { Covenant_DB } from '../db';
import { parseNullableFinancialNumber } from './numberParsing';

// Se conserva en el JSON existente; no requiere columnas ni migraciones.
export const COVENANT_RULES_KEY = '__finmonitor_rules_v1__';
export interface CovenantPeriodRule {
  id: string;
  name: string;
  from: string;
  to: string;
  months: number[];
  applies: boolean;
  formula?: string;
  operator: Covenant_DB['operator'];
  threshold: string;
  level2: string;
  // Límite condicionado (aforo Red Girasol: 1.35x, pero 1.5x si el IMOR 16 > 7.5%): si la referencia del loan tape del
  // corte cumple la condición, el límite de la regla pasa a `threshold` de la condición.
  condition?: { ref: string; operator: 'gt' | 'gte' | 'lt' | 'lte'; value: string; threshold: string };
}
export function covenantPeriodRules(cov: Pick<Covenant_DB, 'formulaByPeriod'>): CovenantPeriodRule[] {
  const stored = cov.formulaByPeriod?.[COVENANT_RULES_KEY];
  if (!stored) return [];
  const value = JSON.parse(stored);
  if (!Array.isArray(value)) throw new Error('Las reglas por vigencia no tienen un formato válido.');
  validateCovenantPeriodRules(value);
  return value;
}
const monthValid = (value: string) => /^\d{4}-(0[1-9]|1[0-2])$/.test(value);
const dateValid = (value: string) => /^\d{4}-\d{2}-\d{2}$/.test(value) && Number.isFinite(Date.parse(value)) && new Date(value).toISOString().slice(0, 10) === value;
// Las vigencias mensuales existentes siguen incluyendo todo el mes.
export function covenantRuleBoundary(value: string, end = false): string {
  if (!monthValid(value)) return value;
  return end ? new Date(Date.UTC(Number(value.slice(0, 4)), Number(value.slice(5, 7)), 0)).toISOString().slice(0, 10) : `${value}-01`;
}
export function validateCovenantRuleFormula(formula: string): void {
  if (!formula.startsWith('expr:')) return;
  let tokens: string[];
  try { tokens = JSON.parse(formula.slice(5)); } catch { throw new Error('El cálculo no tiene un formato válido.'); }
  if (!Array.isArray(tokens) || !tokens.length) throw new Error('Completa el cálculo de la regla.');
  let operand = true;
  let depth = 0;
  for (const token of tokens) {
    if (token === '(' && operand) { depth++; continue; }
    if (token === ')' && !operand && depth > 0) { depth--; continue; }
    if (typeof token === 'string' && operand && (/^ref:.+/.test(token) || (token.startsWith('num:') && token.slice(4).trim() && Number.isFinite(Number(token.slice(4)))))) { operand = false; continue; }
    if (!operand && ['+', '-', '*', '/', '^'].includes(token)) { operand = true; continue; }
    throw new Error('Revisa los operadores y paréntesis del cálculo.');
  }
  if (operand || depth) throw new Error('Completa los operadores y paréntesis del cálculo.');
}
// "7.5%" → 0.075; "0.075" → 0.075 (valor de la condición, en la unidad del indicador del loan tape).
export const conditionValue = (value: string): number | null => {
  const raw = String(value || '').trim();
  if (!raw) return null;
  const n = Number(raw.replace(/[%,\s]/g, ''));
  if (!Number.isFinite(n)) return null;
  return raw.endsWith('%') ? n / 100 : n;
};
const ruleNumber = (value: string) => {
  const number = parseNullableFinancialNumber(value);
  return number === null ? null : /%/.test(value) ? number / 100 : number;
};
export function validateCovenantPeriodRules(rules: CovenantPeriodRule[]): void {
  const ids = new Set<string>();
  for (const rule of rules) {
    if (!rule.id || ids.has(rule.id)) throw new Error('Cada regla debe tener un identificador único.');
    ids.add(rule.id);
    if (!rule.name?.trim() || !(monthValid(rule.from) || dateValid(rule.from)) || (rule.to && (!(monthValid(rule.to) || dateValid(rule.to)) || covenantRuleBoundary(rule.to, true) < covenantRuleBoundary(rule.from)))) throw new Error('Indica un nombre y una vigencia válida para cada regla.');
    if (!Array.isArray(rule.months) || (rule.applies && !rule.months.length) || rule.months.some(m => !Number.isInteger(m) || m < 1 || m > 12)) throw new Error('Selecciona los meses de evaluación.');
    if (typeof rule.applies !== 'boolean' || !['none', 'gt', 'gte', 'lt', 'lte'].includes(rule.operator)) throw new Error('La condición de la regla no es válida.');
    if (typeof rule.threshold !== 'string' || typeof rule.level2 !== 'string' || (rule.formula !== undefined && typeof rule.formula !== 'string')) throw new Error('La fórmula o los límites de la regla no son válidos.');
    if (rule.formula) validateCovenantRuleFormula(rule.formula);
    if (rule.condition) {
      const c = rule.condition;
      if (!c.ref?.startsWith('tape:') || !['gt', 'gte', 'lt', 'lte'].includes(c.operator) || conditionValue(c.value) === null || ruleNumber(c.threshold) === null) throw new Error('Completa la condición del límite: indicador, valor y límite que aplica.');
    }
    const first = ruleNumber(rule.threshold);
    const second = ruleNumber(rule.level2);
    if (rule.applies && rule.operator !== 'none') {
      if (first === null) throw new Error('Captura el límite del primer nivel.');
      if (rule.level2.trim() && second === null) throw new Error('El límite del nivel 2 no es válido.');
      if (second !== null && ((['gt', 'gte'].includes(rule.operator) && second >= first) || (['lt', 'lte'].includes(rule.operator) && second <= first))) throw new Error('El nivel 2 debe representar un incumplimiento más severo que el nivel 1.');
    }
  }
  for (let i = 0; i < rules.length; i++) for (let j = i + 1; j < rules.length; j++) {
    if (covenantRuleBoundary(rules[i].from) <= covenantRuleBoundary(rules[j].to || '9999-12-31', true) && covenantRuleBoundary(rules[j].from) <= covenantRuleBoundary(rules[i].to || '9999-12-31', true)) throw new Error('Las vigencias de las reglas no deben traslaparse.');
  }
}
export function withCovenantPeriodRules(cov: Pick<Covenant_DB, 'formulaByPeriod'>, rules: CovenantPeriodRule[]): Record<string, string> {
  validateCovenantPeriodRules(rules);
  const next = { ...cov.formulaByPeriod };
  if (rules.length) next[COVENANT_RULES_KEY] = JSON.stringify(rules);
  else delete next[COVENANT_RULES_KEY];
  return next;
}

export function resolveCovenantPeriod(cov: Covenant_DB, periodDate: string, period: string) {
  const month = periodDate.slice(0, 7);
  const date = monthValid(periodDate) ? covenantRuleBoundary(periodDate, true) : periodDate.slice(0, 10);
  const rule = covenantPeriodRules(cov).find(item => date >= covenantRuleBoundary(item.from) && (!item.to || date <= covenantRuleBoundary(item.to, true)));
  const applicable = !rule || (rule.applies && rule.months.includes(Number(month.slice(5, 7))));
  const effective: Covenant_DB = rule ? {
    ...cov, formula: rule.formula || cov.formula, operator: rule.operator, threshold: rule.threshold,
  } : { ...cov };
  // Una excepción de un corte concreto prevalece sobre la fórmula de su vigencia.
  effective.formula = cov.formulaByPeriod?.[period] || effective.formula || cov.name;
  return { covenant: effective, rule, applicable };
}

export function meetsCovenantLimit(value: number, operator: Covenant_DB['operator'], limit: number): boolean {
  return operator === 'gt' ? value > limit : operator === 'gte' ? value >= limit : operator === 'lt' ? value < limit : operator === 'lte' ? value <= limit : true;
}
