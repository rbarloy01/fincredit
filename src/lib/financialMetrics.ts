import type { Covenant_DB, FinancialStatement_DB } from '../db/index';
import { accountFeedbackFor, feedbackValue } from './accountFeedback';
import { financialCalculationValue } from './financialCalculation';
import { reportedEquity } from './reportedEquity';
import { readClientConcepts } from './clientConcepts';
import { isTapeOnlyCut, tapeCutsAfter } from './tapeOnlyCut';
import { TAPE_MAX_BALANCE_GAP, TAPE_REF_LABELS, TAPE_REF_PREFIX, isTapePointUsable, tapeBalanceGap, tapeIsOffBalanceManaged, tapeDpdCoverage, tapeMetric, tapePointForPeriod, tapeRefValue } from './tapePortfolioCache';
import { findConsolidatedMetricValue, metricAliases } from './accountConsolidation';
import { parseNullableFinancialNumber } from './numberParsing';
import { resolveCovenantPeriod, meetsCovenantLimit, type CovenantPeriodRule } from './covenantPeriodRules';

export type RatioStatus = 'cumple' | 'alerta' | 'incumple' | 'sin_dato' | 'pausado' | 'no_aplica';
export type CovenantMovement = 'betterment' | 'deterioration' | 'stable' | 'new' | 'insufficient';

// Unidad declarada en la descripción del covenant ("Unidad de medición: %" / "x" / "$" / "veces" / "porcentaje").
export function covenantDeclaredUnit(cov: Pick<Covenant_DB, 'description'>): 'percent' | 'times' | 'money' | 'rating' | null {
  const raw = cov.description?.match(/Unidad de medici[oó]n:\s*([^\n/;]+)/i)?.[1]?.trim().replace(/\.$/, '').toLowerCase();
  if (!raw) return null;
  if (/^(porcentaje|%)/.test(raw)) return 'percent';
  if (/^(veces|x)\b/.test(raw)) return 'times';
  if (/^(\$|pesos|mxn|monto|importe)/.test(raw)) return 'money';
  if (/^(rating|calificaci)/.test(raw)) return 'rating';
  return null;
}

export function isPercentCovenant(cov: Pick<Covenant_DB, 'name' | 'formula' | 'description'>) {
  const declaredUnit = covenantDeclaredUnit(cov);
  if (declaredUnit === 'percent') return true;
  if (declaredUnit === 'times' || declaredUnit === 'money' || declaredUnit === 'rating') return false;
  // La fórmula conocida manda sobre palabras ambiguas como «capital» o «cobertura».
  const numberKeys = ['debt_equity', 'debt_ebitda', 'dscr', 'current_ratio', 'immediate_liquidity', 'debt_coverage_productive_assets'];
  const percentKeys = ['capitalization', 'adjusted_capitalization', 'leverage', 'roa', 'roe', 'ifnb_net_margin', 'ifnb_financial_margin', 'ifnb_operating_efficiency', 'past_due_portfolio', 'past_due_30_portfolio', 'net_past_due_portfolio', 'past_due_to_equity', 'ifnb_operating_profitability', 'past_due_coverage', 'portfolio_yield', 'funding_cost', 'financial_spread'];
  if (numberKeys.some(key => standardRatioFormula(key) === cov.formula)) return false;
  if (percentKeys.some(key => standardRatioFormula(key) === cov.formula)) return true;
  const text = `${cov.name} ${cov.formula} ${cov.description || ''}`.toLowerCase();
  if (/^icap(?:\s+ajustado)?$/i.test((cov.name || '').trim())) return true;
  return text.includes('%') || text.includes('capital') || text.includes('roa') || text.includes('roe') || text.includes('margen') || text.includes('margin')
    || text.includes('rentabilidad') || text.includes('eficiencia');
}

export interface RatioResult {
  key: string;
  label: string;
  value: number | null;
  formula: string;
  missing: string[];
  // El dato existe pero el cociente no se puede leer (capital contable ≤ 0): se muestra "NM · capital negativo", no "sin dato".
  notMeaningful?: 'capital_negativo';
  // Trazabilidad: de dónde sale cada insumo ("Cartera vencida = 4.70 M · renglón «Cartera vencida» (balance)").
  sources?: string[];
  // Regla lógica violada (fuera de rango o inconsistente con el balance): el valor se muestra con "⚠ revisar".
  warning?: string;
}

export interface CovenantPeriodPerformance {
  covenantId: string;
  covenantName: string;
  period: string;
  periodDate: string;
  value: number | null;
  previousValue: number | null;
  delta: number | null;
  deltaPct: number | null;
  status: RatioStatus;
  previousStatus: RatioStatus | null;
  breachLevel?: 1 | 2;
  movement: CovenantMovement;
  movementLabel: string;
  threshold: string;
  operator: Covenant_DB['operator'];
  formula: string;
}

export interface PrioritizedCovenantPerformance extends CovenantPeriodPerformance {
  isContractCovenant: boolean;
  priority: number;
}

export interface CovenantAnalystInsight {
  headline: string;
  bullets: string[];
}

const norm = (v: string) => v.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9]/g, '');

// norm() strips spaces entirely, so a single extra/missing letter anywhere in a
// phrase (most commonly Spanish plural/singular agreement \u2014 "credito" vs
// "creditos", "cuenta" vs "cuentas") shifts every character after it and silently
// breaks substring matching, even though the two phrases mean the same thing.
// This word-level fallback tokenizes on real word boundaries first, strips a
// trailing pluralizing "s"/"es", and drops connector words, so "cartera de
// creditos vencida" still matches the alias "cartera de credito vencida".
const SPANISH_STOPWORDS = new Set(['de', 'la', 'el', 'los', 'las', 'y', 'a', 'por', 'para', 'con', 'en', 'del', 'al', 'o', 'u', 'e']);

function singularizeWord(word: string): string {
  if (word.length > 5 && word.endsWith('ces')) return `${word.slice(0, -3)}z`;
  if (word.length > 4 && word.endsWith('es')) return word.slice(0, -2);
  if (word.length > 3 && word.endsWith('s')) return word.slice(0, -1);
  return word;
}

function wordSet(value: string): Set<string> {
  return new Set(
    value
      .toLowerCase()
      .normalize('NFD').replace(/[\u0300-\u036f]/g, '')
      .split(/[^a-z0-9]+/)
      .filter(Boolean)
      .filter(w => !SPANISH_STOPWORDS.has(w))
      .map(singularizeWord),
  );
}
const contractNameKey = (v: string) => v.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9]+/g, ' ').trim();

function asArray<T>(value: unknown): T[] {
  if (Array.isArray(value)) return value as T[];
  if (typeof value === 'string') {
    try {
      const parsed = JSON.parse(value);
      return Array.isArray(parsed) ? parsed as T[] : [];
    } catch {
      return [];
    }
  }
  return [];
}

function asObject<T extends Record<string, any>>(value: unknown): T {
  if (value && typeof value === 'object' && !Array.isArray(value)) return value as T;
  if (typeof value === 'string') {
    try {
      const parsed = JSON.parse(value);
      return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed as T : {} as T;
    } catch {
      return {} as T;
    }
  }
  return {} as T;
}

// Algunos estados vienen con el tipo escrito ("Balance General", "Estado de Resultados") en lugar de la clave interna:
// sin normalizar, ninguna cuenta del balance se encontraba (ABONITOS dic-23: sin capital ni cartera vencida).
const canonicalTypeCache = new WeakMap<object, FinancialStatement_DB['rawLineItems']>();
export function canonicalStatementType(type: string | undefined): string | undefined {
  if (!type || type === 'balance_general' || type === 'estado_resultados') return type;
  const t = type.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
  if (/balance|situacion financiera|posicion financiera/.test(t)) return 'balance_general';
  if (/resultado/.test(t)) return 'estado_resultados';
  return type;
}
function rawLineItems(stmt: FinancialStatement_DB): FinancialStatement_DB['rawLineItems'] {
  const items = asArray<FinancialStatement_DB['rawLineItems'][number]>((stmt as any).rawLineItems);
  if (items.every(i => !i.statementType || i.statementType === 'balance_general' || i.statementType === 'estado_resultados')) return items;
  const cached = canonicalTypeCache.get(items);
  if (cached) return cached;
  const fixed = items.map(i => ({ ...i, statementType: canonicalStatementType(i.statementType) as typeof i.statementType }));
  canonicalTypeCache.set(items, fixed);
  return fixed;
}

// Activo total − pasivo total, solo con renglones de total explícitos del balance (nunca la deuda como pasivo).
function balanceIdentityEquity(stmt: FinancialStatement_DB): number | null {
  const assets = findRaw(stmt, ['total activo', 'activos totales', 'suma del activo', 'activo total'], ['balance_general'], PARTIAL_TOTAL_RE);
  // "Total pasivo y capital" es el total del balance, no el pasivo (CRESER abr-25 daba capital = 0).
  const liabilities = findRaw(stmt, ['total de pasivo', 'total pasivo', 'suma del pasivo', 'pasivo total'], ['balance_general'], new RegExp(`${PARTIAL_TOTAL_RE.source}|capital|patrimonio`));
  return assets !== null && liabilities !== null && assets > 0 && liabilities > 0 && Math.abs(assets - liabilities) > 0.5 ? assets - liabilities : null;
}

export const metricLabels: Record<string, string> = {
  revenue: 'Ingresos',
  interestIncome: 'Ingresos por intereses',
  feeIncome: 'Ingresos por comisiones',
  coreBusinessIncome: 'Ingresos core del negocio',
  adjustedFinancialMargin: 'Margen financiero ajustado',
  adjustedOperatingIncome: 'Utilidad operativa ajustada',
  adminSellingOperatingExpenses: 'Gastos adm., venta y operación',
  ebitda: 'EBITDA',
  interestExpense: 'Gasto financiero',
  netIncome: 'Utilidad neta',
  currentAssets: 'Activo corriente',
  currentLiabilities: 'Pasivo corriente',
  totalDebt: 'Deuda total',
  banksFundsShortTerm: 'Bancos y fondos CP',
  banksFundsLongTerm: 'Bancos y fondos LP',
  totalLiabilities: 'Total pasivo',
  totalAssets: 'Total activo',
  equity: 'Capital contable',
  cash: 'Bancos / efectivo',
  availableInvestments: 'Inversiones disponibles no comprometidas',
  loanPortfolio: 'Cartera de crédito',
  netPortfolio: 'Cartera neta',
  managedPortfolio: 'Cartera administrada',
  pastDuePortfolio: 'Cartera vencida',
  pastDue30Portfolio: 'Cartera con atraso 30+ (loan tape)',
  loanLossReserves: 'Estimación preventiva',
  productiveAssets: 'Activos productivos',
  ...TAPE_REF_LABELS,
};

interface LocalConcept {
  id: string;
  name: string;
  tokens: string[];
}

function localConcepts(clientId: string): LocalConcept[] {
  try {
    return readClientConcepts(clientId, localStorage);
  } catch {
    return [];
  }
}

const resolvingConcepts = new WeakMap<FinancialStatement_DB, Set<string>>();
export function evaluateDefinedConcept(concept: LocalConcept | undefined, stmt: FinancialStatement_DB): number | null {
  if (!concept) return null;
  let active = resolvingConcepts.get(stmt);
  if (!active) { active = new Set(); resolvingConcepts.set(stmt, active); }
  if (active.has(concept.id)) return null;
  active.add(concept.id);
  try {
    // Una definición del analista requiere sus insumos; un dato ausente no se sustituye por cero.
    if (concept.tokens.some(token => token.startsWith('ref:') && getMetric(stmt, token.slice(4)) === null)) return null;
    return evaluateFormula(`expr:${JSON.stringify(concept.tokens)}`, stmt);
  } finally { active.delete(concept.id); }
}

export function rawAccountKey(item: FinancialStatement_DB['rawLineItems'][number]): string {
  return `${item.statementType || 'otro'}::${item.name}`;
}

export function accountOptions(statements: FinancialStatement_DB[]) {
  const seen = new Set<string>();
  const rows: Array<{ key: string; label: string }> = [];
  for (const stmt of statements) {
    for (const item of rawLineItems(stmt)) {
      const key = rawAccountKey(item);
      if (seen.has(key)) continue;
      seen.add(key);
      rows.push({ key, label: `${item.statementType || 'otro'} / ${item.name}` });
    }
  }
  return rows;
}

// Character-trigram Dice similarity (the same technique behind PostgreSQL's
// pg_trgm fuzzy search) — an unsupervised, untrained fallback that "learns"
// only from the two strings being compared, so it needs no labeled training
// data to auto-match an account name FinMonitor has never seen phrased that
// way before. It only fires once exact/contains/wordSet all fail, and scores
// below every other tier, so it can only ever win a match no rule caught.
function charTrigrams(value: string): Map<string, number> {
  const grams = new Map<string, number>();
  const padded = `  ${value}  `;
  for (let i = 0; i < padded.length - 2; i++) {
    const gram = padded.slice(i, i + 3);
    grams.set(gram, (grams.get(gram) || 0) + 1);
  }
  return grams;
}

// Performance: findRaw compares every line item × alias, and the same account names
// repeat across statements, so trigram sets are built once per distinct string.
const trigramCache = new Map<string, { grams: Map<string, number>; total: number }>();
function cachedTrigrams(value: string) {
  let hit = trigramCache.get(value);
  if (!hit) {
    const grams = charTrigrams(value);
    let total = 0;
    grams.forEach(count => { total += count; });
    hit = { grams, total };
    trigramCache.set(value, hit);
  }
  return hit;
}

function trigramSimilarity(a: string, b: string): number {
  if (!a || !b) return 0;
  const A = cachedTrigrams(a);
  const B = cachedTrigrams(b);
  let intersection = 0;
  A.grams.forEach((count, gram) => {
    const other = B.grams.get(gram);
    if (other) intersection += Math.min(count, other);
  });
  const total = A.total + B.total;
  return total === 0 ? 0 : (2 * intersection) / total;
}

// Normalized views of a statement's line items, computed once per rawLineItems array
// (WeakMap: released with the statement). Alias lists are likewise prepared once.
interface PreparedItem { value: number; n: string; words: Set<string>; section: string; parent: string; type: string; misc: boolean; digits: string }
const preparedItemsCache = new WeakMap<object, PreparedItem[]>();
function preparedItems(stmt: FinancialStatement_DB): PreparedItem[] {
  const items = rawLineItems(stmt);
  const cached = preparedItemsCache.get(items);
  if (cached) return cached;
  const prepared = items.map(item => {
    const n = norm(item.name);
    return { value: item.value, n, words: wordSet(item.name), section: norm(item.sectionPath || ''), parent: norm((item as any).parent || ''), type: item.statementType || 'otro', misc: hasMiscellaneousPrefix(n), digits: n.replace(/\D/g, '') };
  });
  preparedItemsCache.set(items, prepared);
  return prepared;
}

interface PreparedAlias { value: string; words: Set<string>; index: number; digits: string; misc: boolean }
const preparedAliasCache = new Map<string, PreparedAlias[]>();
function preparedAliases(names: string[]): PreparedAlias[] {
  const key = names.join('\u0001');
  let hit = preparedAliasCache.get(key);
  if (!hit) {
    hit = names
      .map((name, index) => { const value = norm(name); return { value, words: wordSet(name), index, digits: value.replace(/\D/g, ''), misc: hasMiscellaneousPrefix(value) }; })
      .filter(alias => alias.value);
    preparedAliasCache.set(key, hit);
  }
  return hit;
}

const FUZZY_MATCH_MIN_LENGTH = 6;
const FUZZY_MATCH_THRESHOLD = 0.55;
const FUZZY_MAX_SCORE = 485;

// Spanish accounting convention: an "otros/otras"-prefixed line ("Otros
// ingresos de la operación") is explicitly a residual/miscellaneous account,
// distinct from the primary concept it textually contains ("ingresos de la
// operación"). A plain substring/word-superset check can't tell the
// difference, so it treats "other operating income" as if it were core
// operating income. Guard the two match directions where the item is the
// superset (contains the alias, or has all the alias's words plus more).
function hasMiscellaneousPrefix(value: string): boolean {
  return value.startsWith('otros') || value.startsWith('otras');
}

// findRaw depends only on the line items + alias list + types, so its result is cached
// per rawLineItems array (getMetric re-asks the same lookups via recursive metrics).
const findRawCache = new WeakMap<object, Map<string, number | null>>();
// `parentExclude` descarta renglones cuyo padre (o ruta de sección) coincide: "Préstamos bancarios" bajo "Pasivo a largo
// plazo" no es fondeo de corto plazo aunque su nombre no diga el plazo (6K Leasing).
function findRaw(stmt: FinancialStatement_DB, names: string[], types?: string[], exclude?: RegExp, parentExclude?: RegExp): number | null {
  const items = rawLineItems(stmt);
  let perStmt = findRawCache.get(items);
  if (!perStmt) { perStmt = new Map(); findRawCache.set(items, perStmt); }
  const key = `${names.join('\u0001')}\u0002${types ? types.join(',') : '*'}\u0002${exclude ? exclude.source : ''}\u0002${parentExclude ? parentExclude.source : ''}`;
  if (perStmt.has(key)) return perStmt.get(key) as number | null;
  const result = findRawUncached(stmt, names, types, exclude, parentExclude);
  perStmt.set(key, result);
  return result;
}

function findRawUncached(stmt: FinancialStatement_DB, names: string[], types?: string[], exclude?: RegExp, parentExclude?: RegExp): number | null {
  const aliases = preparedAliases(names);
  let best: { value: number; score: number } | null = null;
  preparedItems(stmt).forEach((item, itemIndex) => {
    const { n, words: itemWords, section } = item;
    const typeOk = !types || types.includes(item.type);
    if (!typeOk) return;
    if (exclude && exclude.test(item.n)) return;
    // Si el nombre dice el plazo, manda el nombre (Liquidez Corporativa: "De largo plazo" extraído bajo "A corto plazo").
    if (parentExclude && !/plazo|circulante|corriente/.test(item.n) && parentExclude.test(`${item.parent}|${item.section}`)) return;
    const itemIsMiscellaneous = item.misc;
    const itemDigits = item.digits;
    aliases.forEach(alias => {
      // Un alias con número ("etapa 3") nunca debe emparejar con otro número ("etapa 1"): el match aproximado los confunde.
      if (alias.digits && alias.digits !== itemDigits) return;
      const aliasIsMiscellaneous = alias.misc;
      const blockMiscellaneous = itemIsMiscellaneous && !aliasIsMiscellaneous;
      const exact = n === alias.value;
      const contains = !blockMiscellaneous && n.includes(alias.value);
      // Only treat "alias contains item" as a match when the item name is a genuine
      // abbreviation of the alias (close in length) — otherwise a short generic
      // account like "TOTAL ACTIVO" spuriously matches a longer, more specific
      // alias like "total activo a corto plazo" just because it's a text prefix.
      const reverseContains = alias.value.includes(n) && n.length >= alias.value.length * 0.6;
      // Fallback for phrases that mean the same thing but don't line up character-
      // for-character (plural/singular agreement, stray connector words) — compare
      // word sets instead. Guarded the same way as contains/reverseContains: the
      // smaller side must cover the larger closely enough to avoid short generic
      // phrases fuzzy-matching much longer, unrelated ones.
      const wordMatch = !exact && !contains && !reverseContains && alias.words.size >= 2 && itemWords.size >= 2 && (
        (!blockMiscellaneous && [...alias.words].every(w => itemWords.has(w))) ||
        ([...itemWords].every(w => alias.words.has(w)) && itemWords.size >= alias.words.size * 0.6)
      );
      // A fuzzy hit scores at most 150+100+120+80+35 = 485, so once a match above that
      // exists it can never win — skip the (expensive) trigram comparison.
      const fuzzySimilarity = !exact && !contains && !reverseContains && !wordMatch && !blockMiscellaneous
        && (!best || best.score <= FUZZY_MAX_SCORE)
        && alias.value.length >= FUZZY_MATCH_MIN_LENGTH && n.length >= FUZZY_MATCH_MIN_LENGTH
        ? trigramSimilarity(alias.value, n)
        : 0;
      const fuzzyMatch = fuzzySimilarity >= FUZZY_MATCH_THRESHOLD;
      if (!exact && !contains && !reverseContains && !wordMatch && !fuzzyMatch) return;
      let score = exact ? 1000 : contains ? 700 : reverseContains ? 450 : wordMatch ? 300 : 150 + fuzzySimilarity * 100;
      score += Math.max(0, 120 - alias.index);
      if (n.includes('total') || n.includes('subtotal') || section.includes('total')) score += 80;
      if (n.includes('neto') || n.includes('neta')) score += 35;
      score -= itemIndex / 1000;
      if (!best || score > best.score) best = { value: item.value, score };
    });
  });
  return best?.value ?? null;
}

// findRaw's fuzzy tiers (reverseContains, wordMatch) match on character/word
// *coverage*, so dropping one qualifying word from a longer alias (e.g.
// "margen financiero ajustado" -> "Margen Financiero") still clears their
// ~60% threshold. That's fine for most aliases, but wrong when the dropped
// word is the one thing distinguishing two real, different accounts — like
// the risk-adjusted margin vs. the plain one. This bypasses the fuzzy tiers
// entirely and requires a literal substring match on the qualifying word.
function findRawRequiringSubstring(stmt: FinancialStatement_DB, requiredSubstrings: string[], types?: string[]): number | null {
  const needles = requiredSubstrings.map(norm);
  const match = rawLineItems(stmt).find(item => {
    const typeOk = !types || types.includes(item.statementType || 'otro');
    if (!typeOk) return false;
    const n = norm(item.name);
    return needles.some(needle => n.includes(needle));
  });
  return match?.value ?? null;
}

function firstValue(...values: Array<number | null | undefined>): number | null {
  const found = values.find(value => value !== null && value !== undefined);
  return found ?? null;
}

// Treat an exact 0 as "not present" so a downstream firstValue() fallback can
// fire. Used for mapped fields where 0 is an extraction artifact rather than a
// real reported figure — notably mapped_data.ebitda, which the ingestion prompt
// computes as revenue − cogs − operatingExpenses; for IFNBs/SOFOMes (structured
// around financial margin) those three are all 0, so a 0 EBITDA really means
// "never computed", and the raw "utilidad de operación" fallback should win.
function nz(value: number | null | undefined): number | null {
  return value === null || value === undefined || value === 0 ? null : value;
}

function addValues(...values: Array<number | null>): number | null {
  const present = values.filter((value): value is number => value !== null);
  return present.length ? present.reduce((sum, value) => sum + value, 0) : null;
}

function subtractValues(a: number | null, b: number | null): number | null {
  if (a === null || b === null) return null;
  return a - b;
}

function absoluteValue(value: number | null): number | null {
  return value === null ? null : Math.abs(value);
}

// Línea de cartera vencida literal ("Cartera vencida", "Total de cartera vencida", "Créditos vencidos"): prefiere el
// total sobre los tramos por días y descarta líneas que mezclan vigente ("Cartera total (Vigente y Vencida)").
function overduePortfolio(stmt: FinancialStatement_DB): number | null {
  const items = rawLineItems(stmt).filter(item => {
    if ((item.statementType || 'otro') !== 'balance_general' || typeof item.value !== 'number') return false;
    const n = norm(item.name);
    return n.includes('vencid') && !/(vigente|estimacion|reserva|interes|dias)/.test(n);
  });
  if (!items.length) return null;
  const total = items.find(item => norm(item.name).includes('total')) || items.find(item => /^(cartera|creditos?|saldo)vencid/.test(norm(item.name)));
  return (total || items[0]).value as number;
}

function stagedPortfolioItems(stmt: FinancialStatement_DB, stage: '1' | '2' | '3') {
  return rawLineItems(stmt).filter(item =>
    (item.statementType || 'otro') === 'balance_general'
    && typeof item.value === 'number'
    && norm(item.name).includes(`etapa${stage}`),
  );
}

function stageValue(stmt: FinancialStatement_DB, stage: '1' | '2' | '3'): number | null {
  const items = stagedPortfolioItems(stmt, stage).filter(i => !/estimacion|reserva|interes|deterioro/.test(norm(i.name)));
  if (!items.length) return null;
  const total = items.find(i => norm(i.name).includes('total'));
  if (total) return total.value as number;
  const names = new Set(items.map(i => i.name));
  return items.filter(i => !names.has((i as any).parent)).reduce((a, i) => a + (i.value as number), 0);
}
function stagedStageValues(stmt: FinancialStatement_DB): number[] {
  return (['1', '2', '3'] as const).map(st => stageValue(stmt, st)).filter((v): v is number => v !== null);
}
function stagedPortfolioTotal(stmt: FinancialStatement_DB): number | null {
  const values = stagedStageValues(stmt);
  return values.length >= 2 ? values.reduce((a, v) => a + v, 0) : null;
}

function stage3Portfolio(stmt: FinancialStatement_DB): number | null {
  const items = stagedPortfolioItems(stmt, '3');
  if (!items.length) return null;
  const total = items.find(item => norm(item.name).includes('total'));
  if (total) return total.value as number;
  // Subtotal de etapa 3 + sus renglones de detalle (Afix): sumar todo duplicaba la cartera vencida. Con jerarquía se
  // suman solo los renglones de etapa 3 cuyo padre no es otro renglón de etapa 3; sin jerarquía, si un renglón es igual a
  // la suma de los demás, ese es el subtotal.
  const names = new Set(items.map(i => i.name));
  if (items.some(i => (i as any).parent)) {
    return items.filter(i => !names.has((i as any).parent)).reduce((sum, i) => sum + (i.value as number), 0);
  }
  const sumAll = items.reduce((sum, i) => sum + (i.value as number), 0);
  const subtotal = items.find(i => Math.abs((i.value as number) * 2 - sumAll) < 1 && items.length > 1);
  return subtotal ? (subtotal.value as number) : sumAll;
}

function hasStagedPortfolio(stmt: FinancialStatement_DB): boolean {
  return stagedPortfolioItems(stmt, '1').length > 0 || stagedPortfolioItems(stmt, '2').length > 0;
}

const FLOW_METRIC_KEYS = new Set(['revenue', 'interestIncome', 'feeIncome', 'coreBusinessIncome', 'interestExpense', 'netIncome', 'ebitda', 'adminSellingOperatingExpenses', 'adjustedFinancialMargin', 'adjustedOperatingIncome', 'financialMargin', 'operatingIncome', 'pretaxIncome', 'provisions', 'loanLossProvisions', 'depreciation', 'taxes', 'cogs', 'operatingExpenses', 'grossProfit']);
const ABSOLUTE_KEYS = new Set(['interestExpense', 'adminSellingOperatingExpenses', 'loanLossReserves']);

// Reglas de deuda (2026-10-12, carga de acreditadas desde Drive):
//  - "Préstamos de corto plazo" no puede emparejar como largo plazo ni al revés (el match aproximado lo hacía y la deuda
//    salía al doble cuando el cliente solo reporta uno de los dos).
//  - Un subtotal parcial ("Total activo a corto plazo", "Total pasivo circulante") nunca es el total.
//  - El fondeo de una SOFOM no siempre es bancario: acreedores inversionistas, mutuos, pagarés, certificados bursátiles,
//    obligaciones y préstamos de socios también son pasivo con costo (Finet, GFI, Ideaconv, Kapital Partners, Lendmex).
const SHORT_TERM_RE = /cortoplazo|circulante|corriente/;
const LONG_TERM_RE = /largoplazo|nocirculante|nocorriente/;
// Un renglón de fondeo debe decir que es fondeo: "Total a corto plazo" (o peor, "Total ACTIVO a corto plazo") no es deuda.
const NOT_FUNDING = '^(?!.*(prestamo|banc|fondeo|fondos|deuda|financiamiento|certificado|obligacion|pasivoconcosto|credito|pagare|emision|bursatil))';
const ST_EXCLUDE_RE = new RegExp(`${NOT_FUNDING}|largoplazo|nocirculante|nocorriente|activo`);
const LT_EXCLUDE_RE = new RegExp(`${NOT_FUNDING}|cortoplazo|circulante|corriente|activo`);
// El plazo también lo da el padre: un préstamo bajo "Pasivo a largo plazo" no es de corto plazo y viceversa.
const LT_PARENT_RE = /largoplazo|nocirculante|nocorriente/;
const ST_PARENT_RE = /cortoplazo|(?<!no)circulante|(?<!no)corriente/;
// "Préstamos bancarios" sin plazo en el nombre: el plazo lo da el padre (se exige que lo diga).
const GENERIC_BANK_LOANS = ['prestamos bancarios', 'creditos bancarios', 'prestamos de instituciones financieras', 'prestamos bancarios y de otros organismos'];
const GENERIC_BANK_LOANS_EXCLUDE_RE = /^(?!.*(prestamo|credito))|intereses|activo|cartera|total|plazo|circulante|corriente|porcion/;
// Resultado de operación: el renglón debe hablar de operación (o EBIT/EBITDA) y no ser un gasto ni la utilidad neta. El
// match aproximado tomaba "Gastos de operación" o "Utilidad o (pérdida) neta" cuando faltaba el renglón (Fisurja).
const OPERATING_RESULT_EXCLUDE_RE = /^(?!.*(operac|operc|operativ|ebit))|gasto|costo|ingreso|egreso|otros|comision|perdidaneta|utilidadneta|resultadoneto/;
const PARTIAL_TOTAL_RE = /cortoplazo|largoplazo|circulante|corriente|fijo|diferido|nomonetario|menos/;
const INCOME_LINE_RE = /ingreso|ganad|cobrad|productosfinancieros/;
// Gasto financiero: nunca un renglón de ingreso (intereses moratorios, a favor, de inversión). (Astro Capital jun-26.)
const INTEREST_EXPENSE_EXCLUDE_RE = /ingreso|ganad|cobrad|productosfinancieros|moratori|afavor|inversion(?!ista)/;
const OTHER_FUNDING_RE = /inversionista|mutuo|pagare|certificadosbursatiles|pasivosbursatiles|obligacionesemitidas|obligacionessubordinadas|emisiondedeuda|prestamosdesocios|prestamosdeaccionistas|prestamosderelacionadas|fondeoprivado|deudaprivada/;

// Fondeo no bancario: suma de las cuentas de detalle del balance que lo identifican (sin subtotales que ya las incluyen).
function otherFunding(stmt: FinancialStatement_DB, alreadyCounted: Array<number | null>): number | null {
  const items = rawLineItems(stmt).filter(i => (i.statementType || 'balance_general') === 'balance_general' && typeof i.value === 'number' && i.value);
  const hits = items.filter(i => OTHER_FUNDING_RE.test(norm(i.name)) && !/total|subtotal|suma/.test(norm(i.name)) && !/intereses/.test(norm(i.name)));
  if (!hits.length) return null;
  // Si un renglón es padre de otro que también coincide, se cuenta solo el detalle.
  const names = new Set(hits.map(i => i.name));
  const counted = alreadyCounted.filter((v): v is number => v !== null && v !== 0).map(Math.abs);
  if (counted.length > 1) counted.push(counted.reduce((a, v) => a + v, 0));
  const isCounted = (v: number | null | undefined) => typeof v === 'number' && counted.some(c => Math.abs(Math.abs(v) - c) < 1);
  const byName = new Map(items.map(i => [i.name, i]));
  const ancestorCounted = (i: { parent?: string | null }) => {
    for (let p = i.parent, guard = 0; p && guard < 12; guard += 1) {
      const node = byName.get(p);
      if (!node) return false;
      if (isCounted(node.value as number)) return true;
      p = (node as any).parent;
    }
    return false;
  };
  const hasChildren = (i: { name: string }) => items.some(c => (c as any).parent === i.name);
  const leaves = hits.filter(i => !hits.some(c => (c as any).parent === i.name && names.has(c.name)) && !hasChildren(i) && !isCounted(i.value as number) && !ancestorCounted(i as any));
  return leaves.reduce((a, i) => a + Math.abs(i.value as number), 0);
}

// El loan tape del corte cuadra con la cartera del balance (±15%). Sin cartera en el balance, se acepta el tape.
function tapeReconcilesWithStatement(stmt: FinancialStatement_DB): boolean {
  const p = tapePointForPeriod(stmt.clientId, stmt.periodDate);
  if (!p) return false;
  const gap = tapeBalanceGap(p, getMetric(stmt, 'loanPortfolio'));
  return gap === null || Math.abs(gap) <= TAPE_MAX_BALANCE_GAP || tapeIsOffBalanceManaged(gap);
}

// Arrendadoras: ingresos de arrendamiento (puro y financiero) y comisiones cobradas, como renglones de detalle del ER.
// Se suman todos los renglones hoja ("Ingresos arrendamiento puro" + "Ingresos arrendamiento financiero"); los que cuelgan
// de un renglón de intereses ya están en ingresos por intereses y no se vuelven a sumar. (Finerik, 6K Leasing.)
function erLeaves(stmt: FinancialStatement_DB) {
  const er = rawLineItems(stmt).filter(i => (i.statementType || 'otro') === 'estado_resultados' && typeof i.value === 'number');
  const parents = new Set(er.map(i => (i as any).parent).filter(Boolean));
  return er.filter(i => !parents.has(i.name));
}
function leaseIncomeLines(stmt: FinancialStatement_DB): number | null {
  const hits = erLeaves(stmt).filter(i => {
    const n = norm(i.name), parent = norm((i as any).parent || '');
    return /^(ingresos?|rentas?)(por|de|del)?(arrendamiento|rentas?)|^ingresos?(por|de)?(arrendamiento|rentas?)/.test(n)
      && !/comision|costo|gasto|descuento|activofijo|interes/.test(n) && !/interes|egreso|gasto|costo/.test(parent);
  });
  return hits.length ? hits.reduce((a, i) => a + (i.value as number), 0) : findRawRequiringSubstring(stmt, ['ingresos por renta', 'ingresos por arrendamiento'], ['estado_resultados']);
}
// Varios renglones hoja "Ingresos por intereses …" (de crédito, de arrendamiento capitalizable, crédito Pyme, FISO):
// se suman todos; tomar solo el primero subestimaba ingresos y rendimiento de cartera (Peón Leasing dic-25).
function interestIncomeLeaves(stmt: FinancialStatement_DB): number | null {
  const hits = erLeaves(stmt).filter(i => /^ingresos?porinteres|^interesescobrad/.test(norm(i.name)) && !/total|suma|bancari|inversion|casadebolsa|valores|report|otros/.test(norm(i.name)));
  return hits.length > 1 ? hits.reduce((a, i) => a + Math.abs(i.value as number), 0) : null;
}
// Intereses cobrados sin el nombre "ingresos por intereses": renglones hoja del ER que empiezan con "intereses" y están
// en el bloque de ingresos ("Intereses (ingresos)", "Intereses ordinarios" + "moratorios" bajo Total ingresos,
// "Intereses devengados a favor"). Nunca intereses a cargo, de fondeo, a inversionistas ni rendimientos de inversiones.
function earnedInterestLines(stmt: FinancialStatement_DB): number | null {
  const hits = erLeaves(stmt).filter(i => {
    const n = norm(i.name), parent = norm((i as any).parent || '');
    if (!/^intereses?/.test(n) || /cargo|pagad|fondeo|inversionista|financiamiento|bancari|casadebolsa|inversion|gasto|costo/.test(n)) return false;
    return (/ingreso/.test(parent) && !/egreso|gasto|costo/.test(parent)) || /afavor|ingreso|ordinari|moratori|cobrad/.test(n);
  });
  if (!hits.length) return null;
  const total = hits.reduce((a, i) => a + Math.abs(i.value as number), 0);
  // Solo si los intereses son el ingreso principal (≥ 50% del mayor renglón de ingreso del ER): en una empresa comercial
  // "Intereses a favor" son rendimientos bancarios, y tomar solo "Intereses moratorios" dejaría fuera los ordinarios.
  const biggest = Math.max(0, ...erLeaves(stmt).filter(i => (i.value as number) > 0 && !/^(total|suma|utilidad|resultado|margen|perdida|gastos?|costos?)/.test(norm(i.name))).map(i => i.value as number));
  return total >= 0.5 * biggest ? total : null;
}
function earnedCommissionLines(stmt: FinancialStatement_DB): number | null {
  const hits = erLeaves(stmt).filter(i => {
    const n = norm(i.name), parent = norm((i as any).parent || '');
    return /^comision/.test(n) && !/pagad|cargo|bancari/.test(n) && /ingreso/.test(parent) && !/egreso|gasto|costo/.test(parent);
  });
  return hits.length ? hits.reduce((a, i) => a + Math.abs(i.value as number), 0) : null;
}

// Sin renglón de resultado de operación, el resultado antes de impuestos es el de operación solo si el estado no trae
// partidas fuera de la operación entre ambos (otros productos/gastos no operativos, participación en subsidiarias).
function pretaxAsOperatingResult(stmt: FinancialStatement_DB): number | null {
  const er = rawLineItems(stmt).filter(i => (i.statementType || 'otro') === 'estado_resultados');
  if (!er.length) return null;
  if (er.some(i => { const n = norm(i.name); return /participacion|otros(productos|gastos|ingresos|egresos|resultados)|nooperativ/.test(n) && !/operac/.test(n) && typeof i.value === 'number' && i.value !== 0; })) return null;
  return findRawRequiringSubstring(stmt, ['resultado antes de impuestos', 'utilidad antes de impuestos', 'resultado antes de isr', 'utilidad antes de isr'], ['estado_resultados']);
}

// Margen financiero ajustado sin renglón propio: solo si el ER trae la estimación preventiva como renglón (aunque sea 0),
// para no sustituir el margen sin ajustar por el ajustado. Margen = renglón "Margen financiero" (no "por intermediación"
// ni "ajustado"); si no existe, ingresos por intereses − gastos por intereses. (Factor Cargo, Flieben, Ideaconv.)
function derivedAdjustedFinancialMargin(stmt: FinancialStatement_DB): number | null {
  const er = rawLineItems(stmt).filter(i => (i.statementType || 'otro') === 'estado_resultados' && typeof i.value === 'number');
  const provision = er.find(i => { const n = norm(i.name); return /estimacionpreventiva|estimacionparariesgo|reservapreventiva|costoderiesgo/.test(n) && !/^(utilidad|resultado|total|margen|perdida)/.test(n); });
  if (!provision) return null;
  const marginLine = er.find(i => { const n = norm(i.name); return /^margenfinanciero$|^totalmargenfinanciero$|^margenfinanciero(neto|bruto)?$/.test(n); });
  const income = getMetric(stmt, 'interestIncome'), expense = getMetric(stmt, 'interestExpense');
  const margin = marginLine ? (marginLine.value as number) : income !== null && expense !== null ? income - Math.abs(expense) : null;
  if (margin === null) return null;
  return margin - Math.abs(provision.value as number);
}

export function getMetric(stmt: FinancialStatement_DB, key: string): number | null {
  return financialCalculationValue(stmt, key, () => getMetricUncached(stmt, key));
}

function getMetricUncached(stmt: FinancialStatement_DB, key: string): number | null {
  // Referencias de loan tape: solo el tape del mismo corte, sin respaldo del estado financiero ni correcciones de cuentas.
  if (key.startsWith(TAPE_REF_PREFIX)) return tapeRefValue(stmt.clientId, stmt.periodDate, key);
  // Corrección del analista para este cliente ("el capital contable es la cuenta X"): manda sobre todo lo automático.
  // Solo renglones del estado que corresponde a la métrica: un renglón del balance y otro del ER con el mismo nombre
  // ("Estimación de pérdidas crediticias esperadas") se sumaban (Pro Mujer dic-25).
  const wantType = FLOW_METRIC_KEYS.has(key) ? 'estado_resultados' : 'balance_general';
  const corrected = feedbackValue(stmt.clientId, rawLineItems(stmt).filter(i => { const t = i.statementType || 'otro'; return t === wantType || (t !== 'balance_general' && t !== 'estado_resultados'); }), key);
  if (corrected !== null) return ABSOLUTE_KEYS.has(key) ? Math.abs(corrected) : corrected;
  if (key === 'adjustedFinancialMargin') {
    // Solo el concepto exacto y único definido por este cliente sustituye la detección de cuentas.
    const definitions = localConcepts(stmt.clientId).filter(c => norm(c.name) === norm('Margen financiero ajustado'));
    if (definitions.length) return definitions.length === 1 ? evaluateDefinedConcept(definitions[0], stmt) : null;
  }
  // Cartera vencida y cartera administrada salen del loan tape del mismo corte cuando existe (regla del usuario).
  const fromTape = tapeMetric(stmt.clientId, stmt.periodDate, key);
  if (fromTape !== null && tapeReconcilesWithStatement(stmt)) return fromTape;
  const m = asObject<FinancialStatement_DB['mappedData']>((stmt as any).mappedData);
  const raw = (names: string[], types?: string[]) => findRaw(stmt, names, types);
  switch (key) {
    case 'revenue': return firstValue(nz(m.revenue), findConsolidatedMetricValue(stmt, 'revenue'), raw(['ingresos', 'ventas', ...metricAliases('revenue')], ['estado_resultados']));
    case 'interestIncome': return firstValue(interestIncomeLeaves(stmt), findConsolidatedMetricValue(stmt, 'interestIncome'), findRawRequiringSubstring(stmt, ['ingresos por intereses', 'intereses cobrados', 'ingreso por interes', ...metricAliases('interestIncome')], ['estado_resultados']), earnedInterestLines(stmt));
    case 'feeIncome': return firstValue(findConsolidatedMetricValue(stmt, 'feeIncome'), findRawRequiringSubstring(stmt, ['ingresos por comisiones', 'comisiones cobradas', 'ingreso por comision', ...metricAliases('feeIncome')], ['estado_resultados']));
    // Arrendadoras: el ingreso principal es la renta, no los intereses; sin sumarla, los márgenes salen en cientos de %.
    case 'coreBusinessIncome': return firstValue(findConsolidatedMetricValue(stmt, 'coreBusinessIncome'), (getMetric(stmt, 'interestIncome') !== null ? addValues(getMetric(stmt, 'interestIncome'), firstValue(getMetric(stmt, 'feeIncome'), earnedCommissionLines(stmt)), leaseIncomeLines(stmt)) : addValues(getMetric(stmt, 'feeIncome'), findRawRequiringSubstring(stmt, ['ingresos por renta', 'ingresos por arrendamiento'], ['estado_resultados']))), getMetric(stmt, 'revenue'));
    // Even the full alias "margen financiero ajustado" fuzzy-matches a plain
    // "Margen Financiero" line via findRaw's reverseContains/wordMatch tiers
    // (dropping just the word "ajustado" still clears their ~60% coverage
    // threshold) — silently substituting the unadjusted margin for the
    // risk-adjusted one. This metric has no legitimate unadjusted fallback
    // (unlike adjustedOperatingIncome below), so require "ajustad" literally.
    case 'adjustedFinancialMargin': return firstValue(findRawRequiringSubstring(stmt, ['margen financiero ajustado', 'resultado financiero ajustado', 'margen ajustado por riesgo', ...metricAliases('adjustedFinancialMargin')], ['estado_resultados']), findConsolidatedMetricValue(stmt, 'adjustedFinancialMargin'), derivedAdjustedFinancialMargin(stmt));
    case 'adjustedOperatingIncome': return firstValue(findRaw(stmt, ['utilidad o perdida de operacion', 'utilidad o pérdida de operación', 'utilidad de operacion', 'utilidad operativa ajustada', 'utilidad operacion ajustada', 'utilidad de operacion ajustada', 'resultado de operacion', ...metricAliases('adjustedOperatingIncome')], ['estado_resultados'], OPERATING_RESULT_EXCLUDE_RE), findConsolidatedMetricValue(stmt, 'adjustedOperatingIncome'), pretaxAsOperatingResult(stmt));
    case 'adminSellingOperatingExpenses': return absoluteValue(firstValue(raw(['gastos de operacion total', 'gastos de operación total', 'gastos de operacion (total)', 'gastos de administracion venta y operacion', 'gastos adm venta opn', 'gastos administrativos', 'gastos de operacion', ...metricAliases('adminSellingOperatingExpenses')], ['estado_resultados']), findConsolidatedMetricValue(stmt, 'adminSellingOperatingExpenses'),
      // "Gastos generales" solo si no hay otra cuenta de gasto operativo: en unos estados es el total (Pro Mujer, Besta) y en otros una parte (Fondo Monei).
      findRawRequiringSubstring(stmt, ['gastos generales'], ['estado_resultados'])));
    case 'ebitda': return firstValue(nz(m.ebitda), findConsolidatedMetricValue(stmt, 'ebitda'), findRaw(stmt, ['ebitda', ...metricAliases('ebitda')], ['estado_resultados'], OPERATING_RESULT_EXCLUDE_RE), findRaw(stmt, ['utilidad operacion', 'utilidad de operacion', 'resultado de operacion', 'utilidad antes de intereses'], ['estado_resultados'], OPERATING_RESULT_EXCLUDE_RE), pretaxAsOperatingResult(stmt));
    // Regla: el gasto financiero nunca es un renglón de ingreso ("Ingresos por intereses", "Intereses ganados"): el alias
    // genérico "intereses" lo tomaba (Pro Mujer: gasto financiero = 115.7M de ingresos).
    case 'interestExpense': {
      const notIncome = (v: number | null) => (v !== null && Math.abs(v) > 0 && Math.abs(v) === Math.abs(getMetric(stmt, 'interestIncome') ?? NaN) ? null : v);
      return absoluteValue(firstValue(nz(m.interestExpense), findRaw(stmt, ['gastos por intereses', 'gasto por intereses', 'gasto por interes neto', 'gasto financiero', 'intereses pagados', 'intereses devengados', 'resultado integral de financiamiento', ...metricAliases('interestExpense')], ['estado_resultados'], INTEREST_EXPENSE_EXCLUDE_RE), notIncome(findConsolidatedMetricValue(stmt, 'interestExpense'))));
    }
    case 'netIncome': return firstValue(nz(m.netIncome), findConsolidatedMetricValue(stmt, 'netIncome'), raw(['utilidad neta', 'resultado neto', 'utilidad o perdida', 'utilidad (o perdida)', 'perdida del ejercicio', ...metricAliases('netIncome')], ['estado_resultados']));
    // Literal: el match aproximado confundía "activo a corto plazo" con "total activo" (razón corriente = 15x en arrendadoras sin clasificación).
    case 'currentAssets': return firstValue(findConsolidatedMetricValue(stmt, 'currentAssets'), findRawRequiringSubstring(stmt, ['activo circulante', 'activo corriente', 'total activo a corto plazo', 'activo a corto plazo', 'activo corto plazo', ...metricAliases('currentAssets')], ['balance_general']), rawLineItems(stmt).length ? null : nz(m.currentAssets));
    case 'currentLiabilities': return firstValue(findConsolidatedMetricValue(stmt, 'currentLiabilities'), findRawRequiringSubstring(stmt, ['pasivo circulante', 'pasivo corriente', 'total pasivo a corto plazo', 'pasivo a corto plazo', ...metricAliases('currentLiabilities')], ['balance_general']), rawLineItems(stmt).length ? null : nz(m.currentLiabilities));
    case 'totalDebt': {
      const st = getMetric(stmt, 'banksFundsShortTerm'), lt = getMetric(stmt, 'banksFundsLongTerm');
      // Si corto y largo plazo emparejan el MISMO renglón (un solo "Préstamos bancarios" sin plazo), se cuenta una vez.
      const ltOnly = lt !== null && st !== null && Math.abs(lt - st) < 1 ? null : lt;
      const other = otherFunding(stmt, [st, ltOnly]);
      let debt = addValues(st, ltOnly, other);
      // Regla: la deuda con costo nunca excede el pasivo total; si lo hace, hay componentes traslapados → se queda el mayor que cabe.
      const liabilities = findRaw(stmt, ['total de pasivo', 'total pasivo', 'suma del pasivo', 'pasivo total'], ['balance_general'], PARTIAL_TOTAL_RE);
      if (debt !== null && liabilities !== null && liabilities > 0 && debt > liabilities * 1.001) {
        const fits = [addValues(st, ltOnly), other, st, ltOnly].filter((v): v is number => v !== null && v <= liabilities * 1.001);
        debt = fits.length ? Math.max(...fits) : null;
      }
      const fallback = firstValue(nz(m.totalDebt), raw(['deuda total', 'prestamos total', 'préstamos total', 'pasivo con costo', 'deuda', ...metricAliases('totalDebt')], ['balance_general']), findConsolidatedMetricValue(stmt, 'totalDebt'));
      // Regla: sin renglón de fondeo identificado, la deuda es N/D — nunca el pasivo total (eso inflaba apalancamiento y
      // Deuda/Capital en clientes que no reportan préstamos por separado).
      const fallbackIsLiabilities = fallback !== null && liabilities !== null && Math.abs(Math.abs(fallback) - liabilities) < 1;
      return firstValue(debt, fallbackIsLiabilities ? null : fallback);
    }
    case 'banksFundsShortTerm': return firstValue(findRaw(stmt, ['prestamos total corto plazo', 'préstamos total corto plazo', 'prestamos (total corto plazo)', 'prestamos corto plazo', 'préstamos corto plazo', 'bancos y fondos corto plazo', 'bancos y fondos cp', 'fondeo corto plazo', 'prestamos bancarios y de otros organismos de corto plazo', 'prestamos interbancarios y de otros organismos de corto plazo', ...metricAliases('banksFundsShortTerm')], ['balance_general'], ST_EXCLUDE_RE, LT_PARENT_RE), findConsolidatedMetricValue(stmt, 'banksFundsShortTerm'), findRaw(stmt, GENERIC_BANK_LOANS, ['balance_general'], GENERIC_BANK_LOANS_EXCLUDE_RE, /^(?!.*(cortoplazo|(?<!no)circulante|(?<!no)corriente))/));
    case 'banksFundsLongTerm': return firstValue(findRaw(stmt, ['prestamos total largo plazo', 'préstamos total largo plazo', 'prestamos (total largo plazo)', 'prestamos largo plazo', 'préstamos largo plazo', 'bancos y fondos largo plazo', 'bancos y fondos lp', 'fondeo largo plazo', 'prestamos bancarios y de otros organismos de largo plazo', 'prestamos interbancarios y de otros organismos de largo plazo', ...metricAliases('banksFundsLongTerm')], ['balance_general'], LT_EXCLUDE_RE, ST_PARENT_RE), findConsolidatedMetricValue(stmt, 'banksFundsLongTerm'), findRaw(stmt, GENERIC_BANK_LOANS, ['balance_general'], GENERIC_BANK_LOANS_EXCLUDE_RE, /^(?!.*(largoplazo|nocirculante|nocorriente))/));
    case 'totalLiabilities': return firstValue(findRaw(stmt, ['total de pasivo', 'total, de pasivo', 'total pasivo', 'suma del pasivo', 'pasivo total', ...metricAliases('totalLiabilities')], ['balance_general'], PARTIAL_TOTAL_RE), findConsolidatedMetricValue(stmt, 'totalLiabilities'), getMetric(stmt, 'totalDebt'));
    // Un resumen con activo cero no sustituye el renglón del balance.
    case 'totalAssets': return firstValue(nz(m.totalAssets), findRaw(stmt, ['total activo', 'activos totales', 'suma del activo', ...metricAliases('totalAssets')], ['balance_general'], PARTIAL_TOTAL_RE), findConsolidatedMetricValue(stmt, 'totalAssets'));
    // "Total de Pasivo + Capital" NO es capital contable (tiene las palabras "total" y "capital"): ICAP salía 100% (Kredi jul-23).
    case 'equity': {
      const reported = reportedEquity(stmt);
      if (reported !== undefined) return reported;
      // Un "capital" igual al renglón combinado "pasivo + capital" (o "liabilities and capital") es el total del balance,
      // venga del mapeo, de las reglas de consolidación o del texto: se descarta.
      const combined = rawLineItems(stmt)
        .filter(i => /(pasivo|liabilit)/i.test(i.name) && /(capital|equity|patrimonio)/i.test(i.name) && typeof i.value === 'number')
        .map(i => i.value as number);
      const valid = (v: number | null | undefined) => (v === null || v === undefined || combined.some(c => Math.abs(c - v) < 0.5) ? null : v);
      return firstValue(valid(findConsolidatedMetricValue(stmt, 'equity')), valid(findRaw(stmt, ['capital contable', 'patrimonio', 'suma del capital', 'total capital', ...metricAliases('equity')], ['balance_general'], /pasivo|liabilit/)), rawLineItems(stmt).length === 0 ? valid(nz(m.equity)) : null,
        // Sin renglón de capital: identidad del balance con los totales explícitos (activo total − pasivo total).
        balanceIdentityEquity(stmt));
    }
    case 'cash': return firstValue(findConsolidatedMetricValue(stmt, 'cash'), raw(['efectivo', 'bancos', 'equivalentes de efectivo', ...metricAliases('cash')], ['balance_general']));
    case 'availableInvestments': return firstValue(raw(['inversiones temporales', 'inversiones disponibles', 'inversiones en valores', 'inversiones no comprometidas', ...metricAliases('availableInvestments')], ['balance_general']), findConsolidatedMetricValue(stmt, 'availableInvestments'));
    case 'loanPortfolio': {
      const found = firstValue(raw(['total cartera de credito', 'cartera de credito subtotal', 'cartera de credito (subtotal)', 'cartera de credito total', 'cartera de credito', 'cartera vigente', 'creditos vigentes', ...metricAliases('loanPortfolio')], ['balance_general']), findConsolidatedMetricValue(stmt, 'loanPortfolio'));
      // Sin renglón total y con cartera por etapas, el match caía en "Cartera etapa 1" y dejaba fuera etapas 2 y 3
      // (Astro Capital dic-25): la cartera es la suma de las etapas.
      const staged = stagedPortfolioTotal(stmt);
      return staged !== null && (found === null || stagedStageValues(stmt).some(v => Math.abs(v - found) < 1)) ? staged : found;
    }
    // El renglón debe decir "neta/neto": el match aproximado tomaba "Total cartera de crédito" (bruta) en Ideaconv.
    case 'netPortfolio': return firstValue(findRaw(stmt, ['cartera de credito neto', 'cartera de credito, neto', 'cartera neta', 'cartera de credito neta', ...metricAliases('netPortfolio')], ['balance_general'], /^(?!.*net[oa])/), findConsolidatedMetricValue(stmt, 'netPortfolio'),
      // Sin renglón de estimación en el balance, la neta es la cartera total (no hay reserva que restar).
      subtractValues(getMetric(stmt, 'managedPortfolio'), getMetric(stmt, 'loanLossReserves') ?? 0));
    case 'managedPortfolio': return firstValue(raw(['cartera administrada', 'cartera total administrada', 'portafolio administrado', 'total cartera de credito', 'total, cartera de credito', ...metricAliases('managedPortfolio')], ['balance_general']), getMetric(stmt, 'loanPortfolio'), findConsolidatedMetricValue(stmt, 'managedPortfolio'));
    // "Etapa 3" se busca literal: el match aproximado de findRaw confunde "etapa 3" con "etapa 1" y tomaba la cartera
    // vigente completa como vencida (100%). Si el estado trae etapas pero ninguna 3, la cartera vencida es 0.
    case 'pastDuePortfolio': return firstValue(stage3Portfolio(stmt), overduePortfolio(stmt), findConsolidatedMetricValue(stmt, 'pastDuePortfolio'), hasStagedPortfolio(stmt) ? 0 : null);
    case 'loanLossReserves': return absoluteValue(firstValue(raw(['estimacion de cuentas incobrables', 'estimacion preventiva para riesgos crediticios', 'estimacion preventiva', 'reservas crediticias', 'reserva para perdidas crediticias', 'estimacion de perdidas crediticias esperadas', 'estimacion para perdidas crediticias esperadas', 'perdidas crediticias esperadas', ...metricAliases('loanLossReserves')], ['balance_general']), findConsolidatedMetricValue(stmt, 'loanLossReserves')));
    // Arrendadoras: los bienes en arrendamiento son activo productivo (generan la renta), igual que la cartera.
    case 'productiveAssets': return firstValue(findConsolidatedMetricValue(stmt, 'productiveAssets'), addValues(getMetric(stmt, 'cash'), getMetric(stmt, 'availableInvestments'), getMetric(stmt, 'loanPortfolio'), findRawRequiringSubstring(stmt, ['bienes en arrendamiento', 'activos en arrendamiento', 'equipo en arrendamiento'], ['balance_general'])));
    default: {
      if (key.startsWith('concept:')) {
        const concept = localConcepts(stmt.clientId).find(c => c.id === key.slice('concept:'.length));
        return concept ? evaluateDefinedConcept(concept, stmt) : null;
      }
      if (key.startsWith('account:')) {
        const accountKey = key.slice('account:'.length);
        const item = rawLineItems(stmt).find(i => rawAccountKey(i) === accountKey);
        return item?.value ?? null;
      }
      return null;
    }
  }
}

function div(a: number | null, b: number | null): number | null {
  if (a === null || b === null || b === 0) return null;
  return a / b;
}

// Sin datos de cartera no se puede afirmar una cartera sana. El cero reportado sí es válido.
const REQUIRED_PORTFOLIO_REFS = new Set(['loanPortfolio', 'netPortfolio', 'managedPortfolio', 'pastDuePortfolio', 'pastDue30Portfolio']);
export function hasMissingPortfolioFormulaInputs(formula: string, stmt: FinancialStatement_DB): boolean {
  let refs: string[] = [];
  if (formula.startsWith('ratio:')) refs = formula.slice(6).split('/');
  if (formula.startsWith('expr:')) {
    try { refs = (JSON.parse(formula.slice(5)) as string[]).filter(token => typeof token === 'string' && token.startsWith('ref:')).map(token => token.slice(4)); } catch { return false; }
  }
  return refs.some(key => REQUIRED_PORTFOLIO_REFS.has(key) && getMetric(stmt, key) === null);
}
function formulaMetricValue(stmt: FinancialStatement_DB, key: string): number | null {
  // Todos los insumos de una fórmula son necesarios; un dato faltante nunca equivale a cero.
  return getMetric(stmt, key);
}

// ── Anualización de ratios de resultados ─────────────────────────────────────
// ROA, ROE, rendimiento, costo de fondeo y Deuda/EBITDA mezclan un flujo del estado de resultados con un saldo. Los EEFF
// mensuales mexicanos suelen venir ACUMULADOS enero→mes (abril = 4 meses), así que sin anualizar abril parece "deterioro"
// frente a diciembre (12 meses). Regla: se anualiza el flujo con 12 / meses del periodo.
//   1) la etiqueta lo dice (mensual / acumulado / trimestre); 2) si hay otros periodos del mismo año, se infiere por la serie
//   (ingresos que solo crecen = acumulado; que suben y bajan = mensual); 3) diciembre = 12 meses; 4) si no hay evidencia
//   se asume acumulado enero→mes (así viene el 77% de las series reales) y se dice en la fórmula.
export function incomeSpan(stmt: FinancialStatement_DB, siblings: FinancialStatement_DB[] = []): { months: number; basis: string } {
  const month = Math.min(12, Math.max(1, parseInt(String(stmt.periodDate || '').slice(5, 7), 10) || 12));
  const text = `${stmt.period || ''} ${stmt.fileName || ''}`.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
  if (/mensual|monthly|del mes\b/.test(text)) return { months: 1, basis: 'mensual' };
  if (/acumul|ytd|ene[\s.-]*(a|-)|enero\s*(a|-)/.test(text)) return { months: month, basis: 'acumulado' };
  const year = String(stmt.periodDate || '').slice(0, 4);
  const sameYear = [...siblings, stmt]
    .filter((s, i, arr) => s.periodDate?.startsWith(year) && arr.findIndex(o => o.id === s.id) === i)
    .map(s => ({ date: s.periodDate, revenue: getMetric(s, 'revenue') }))
    .filter((r): r is { date: string; revenue: number } => r.revenue !== null && r.revenue > 0)
    .sort((a, b) => a.date.localeCompare(b.date));
  if (sameYear.length >= 3) {
    const rising = sameYear.every((r, i) => i === 0 || r.revenue >= sameYear[i - 1].revenue * 0.98) && sameYear[sameYear.length - 1].revenue > sameYear[0].revenue * 1.3;
    if (rising) return { months: month, basis: 'acumulado (inferido por la serie)' };
    return { months: 1, basis: 'mensual (inferido por la serie)' };
  }
  if (month === 12) return { months: 12, basis: 'anual' };
  return { months: month, basis: 'acumulado ene→mes (supuesto)' };
}

// ── Trazabilidad de métricas ────────────────────────────────────────────────────────────────────────────────────────
export const METRIC_LABELS: Record<string, string> = {
  revenue: 'Ingresos', ebitda: 'EBITDA', adjustedFinancialMargin: 'Margen financiero ajustado', coreBusinessIncome: 'Ingresos core',
  adjustedOperatingIncome: 'Utilidad operativa ajustada', netIncome: 'Utilidad neta', adminSellingOperatingExpenses: 'Gastos adm., venta y operación',
  totalDebt: 'Deuda con costo', interestExpense: 'Gasto financiero', interestIncome: 'Ingresos por intereses', currentAssets: 'Activo corriente',
  currentLiabilities: 'Pasivo corriente', totalAssets: 'Activos totales', totalLiabilities: 'Total pasivo', equity: 'Capital contable',
  netPortfolio: 'Cartera neta', managedPortfolio: 'Cartera administrada', loanPortfolio: 'Cartera de crédito', pastDuePortfolio: 'Cartera vencida',
  pastDue30Portfolio: 'Cartera con atraso 30+', loanLossReserves: 'Estimación preventiva', productiveAssets: 'Activos productivos',
  cash: 'Bancos', availableInvestments: 'Inversiones disponibles',
};
const DERIVED_METRIC_NOTES: Record<string, string> = {
  netPortfolio: 'calculada: cartera − estimación preventiva',
  adjustedFinancialMargin: 'calculado: margen financiero (o intereses cobrados − pagados) − estimación preventiva del ER',
  coreBusinessIncome: 'calculado: ingresos por intereses + comisiones cobradas + ingresos por arrendamiento',
  interestIncome: 'suma de los renglones de ingresos por intereses del ER',
  totalDebt: 'suma de pasivos con costo: bancos y fondos (corto + largo plazo) y otro fondeo',
  productiveAssets: 'suma: bancos + inversiones disponibles + cartera + bienes en arrendamiento',
  loanPortfolio: 'suma de la cartera por etapas (1 + 2 + 3)',
  managedPortfolio: 'cartera de crédito del balance',
  pastDuePortfolio: 'cartera etapa 3 / vencida del balance',
  adjustedOperatingIncome: 'resultado antes de impuestos (el ER no trae partidas fuera de la operación)',
  equity: 'activo total − pasivo total',
  ebitda: 'utilidad de operación',
};
const STATEMENT_LABEL: Record<string, string> = { balance_general: 'balance', estado_resultados: 'ER', flujo_efectivo: 'flujo' };
const compactMillions = (v: number) => `${(v / 1e6).toLocaleString('es-MX', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} M`;

// De dónde sale el valor de una métrica en este estado: corrección del analista, loan tape del corte, el renglón del
// documento con ese valor, o la regla de cálculo. Nunca cambia el valor; solo lo explica.
export function explainMetric(stmt: FinancialStatement_DB, key: string): string | null {
  const value = getMetric(stmt, key);
  if (value === null) return null;
  if (key.startsWith(TAPE_REF_PREFIX)) return 'loan tape del corte';
  const chosen = accountFeedbackFor(stmt.clientId)?.[key];
  if (chosen?.length && feedbackValue(stmt.clientId, rawLineItems(stmt), key) !== null) return `cuentas elegidas por el analista: ${chosen.join(' + ')}`;
  const fromTape = tapeMetric(stmt.clientId, stmt.periodDate, key);
  if (fromTape !== null && Math.abs(fromTape - value) < 1) {
    const tape = tapePointForPeriod(stmt.clientId, stmt.periodDate);
    return `loan tape (corte ${tape?.cutoff || stmt.periodDate}${tape ? `, ${tape.loans.toLocaleString('es-MX')} créditos` : ''})`;
  }
  const wantType = FLOW_METRIC_KEYS.has(key) ? 'estado_resultados' : 'balance_general';
  const same = rawLineItems(stmt).filter(i => typeof i.value === 'number' && Math.abs(Math.abs(i.value) - Math.abs(value)) < 1);
  const line = same.find(i => (i.statementType || 'otro') === wantType) || same.find(i => i.statementType !== 'balance_general' && i.statementType !== 'estado_resultados');
  if (line) return `renglón «${line.name}» (${STATEMENT_LABEL[line.statementType || ''] || 'documento'})`;
  return DERIVED_METRIC_NOTES[key] || 'calculado a partir de varios renglones';
}

function metricSources(stmt: FinancialStatement_DB, keys: string[]): string[] {
  return keys.map(k => {
    const v = getMetric(stmt, k);
    return v === null ? `${METRIC_LABELS[k] || k}: sin dato` : `${METRIC_LABELS[k] || k} = ${compactMillions(v)} · ${explainMetric(stmt, k)}`;
  });
}

// Reglas lógicas: un indicador fuera de su rango posible o que contradice el balance se marca para revisar. No son
// covenants ni umbrales de crédito; solo detectan insumos mal identificados (p. ej. deuda incompleta → costo de fondeo 400%).
const pct = (v: number) => `${(v * 100).toFixed(2)}%`;
function ratioWarning(key: string, value: number | null, ctx: { pastDue: number | null; managed: number | null; totalDebt: number | null; liabilities: number | null; assets: number | null; equity: number | null; pastDueRatio: number | null }): string | undefined {
  const checks: string[] = [];
  if (ctx.assets && ctx.liabilities !== null && ctx.equity !== null && Math.abs(ctx.assets - (ctx.liabilities + ctx.equity)) / Math.abs(ctx.assets) > 0.01
    && ['capitalization', 'leverage', 'roa', 'debt_coverage_productive_assets', 'adjusted_capitalization'].includes(key)) checks.push('el balance no cuadra (activo ≠ pasivo + capital)');
  if (ctx.totalDebt !== null && ctx.liabilities !== null && ctx.liabilities > 0 && ctx.totalDebt > ctx.liabilities * 1.01
    && ['leverage', 'debt_equity', 'debt_ebitda', 'funding_cost', 'financial_spread'].includes(key)) checks.push('la deuda con costo es mayor que el pasivo total');
  if (ctx.pastDue !== null && ctx.managed !== null && ctx.pastDue > ctx.managed * 1.001
    && ['past_due_portfolio', 'net_past_due_portfolio', 'past_due_coverage', 'past_due_30_portfolio'].includes(key)) checks.push('la cartera vencida es mayor que la cartera');
  if (value !== null) {
    const out = (lo: number, hi: number, why: string) => { if (value < lo || value > hi) checks.push(`${pct(value)} fuera de lo posible (${why})`); };
    switch (key) {
      case 'past_due_portfolio': case 'past_due_30_portfolio': out(0, 1, 'debe estar entre 0% y 100%'); break;
      case 'net_past_due_portfolio': out(-1, 1, 'debe estar entre −100% y 100%'); break;
      case 'past_due_coverage': if (value < 0) checks.push('estimación negativa'); break;
      case 'capitalization': out(-1, 1, 'el capital no puede exceder el activo'); break;
      case 'leverage': out(0, 1, 'la deuda con costo no puede exceder el activo'); break;
      case 'ifnb_financial_margin': out(-1, 1, 'el margen no puede exceder los ingresos core: ingresos core incompletos'); break;
      case 'ifnb_net_margin': case 'ifnb_operating_profitability': if (value > 1) checks.push(`${pct(value)} mayor que los ingresos core: ingresos core incompletos o partidas extraordinarias`); break;
      case 'ifnb_operating_efficiency': if (value < 0) checks.push('gasto negativo'); else if (value > 3) checks.push(`${pct(value)}: gastos de más de 3 veces los ingresos core`); break;
      case 'portfolio_yield': out(0, 2, 'rendimiento anual entre 0% y 200%'); break;
      case 'funding_cost': out(0, 0.6, 'costo anual entre 0% y 60%: la deuda con costo detectada parece incompleta'); break;
      case 'roa': out(-0.5, 0.5, 'ROA anual entre −50% y 50%'); break;
    }
    if (key === 'past_due_30_portfolio' && ctx.pastDueRatio !== null && value + 1e-9 < ctx.pastDueRatio) checks.push('la cartera con atraso 30+ es menor que la vencida (90+)');
  }
  return checks.length ? `⚠ revisar: ${checks.join('; ')}` : undefined;
}

export function standardRatios(stmt: FinancialStatement_DB, siblings: FinancialStatement_DB[] = []): RatioResult[] {
  const span = incomeSpan(stmt, siblings);
  const f = 12 / span.months; // factor de anualización de flujos
  const annualNote = f === 1 ? '' : ` · flujo anualizado ×${f.toFixed(2)} (${span.basis}, ${span.months} meses)`;
  const scale = (v: number | null) => (v === null ? null : v * f);
  const adjustedFinancialMargin = getMetric(stmt, 'adjustedFinancialMargin');
  const adjustedOperatingIncome = getMetric(stmt, 'adjustedOperatingIncome');
  const adminSellingOperatingExpenses = getMetric(stmt, 'adminSellingOperatingExpenses');
  const revenue = getMetric(stmt, 'revenue');
  const coreBusinessIncome = getMetric(stmt, 'coreBusinessIncome');
  const interestIncome = getMetric(stmt, 'interestIncome');
  const ebitda = getMetric(stmt, 'ebitda');
  const interest = getMetric(stmt, 'interestExpense');
  const netIncome = getMetric(stmt, 'netIncome');
  const currentAssets = getMetric(stmt, 'currentAssets');
  const currentLiabilities = getMetric(stmt, 'currentLiabilities');
  const totalDebt = getMetric(stmt, 'totalDebt');
  const banksFundsShortTerm = getMetric(stmt, 'banksFundsShortTerm');
  const banksFundsLongTerm = getMetric(stmt, 'banksFundsLongTerm');
  const totalLiabilities = getMetric(stmt, 'totalLiabilities');
  const totalAssets = getMetric(stmt, 'totalAssets');
  const equity = getMetric(stmt, 'equity');
  const managedPortfolio = getMetric(stmt, 'managedPortfolio');
  const pastDuePortfolio = getMetric(stmt, 'pastDuePortfolio');
  const loanLossReserves = getMetric(stmt, 'loanLossReserves');
  const netPortfolio = getMetric(stmt, 'netPortfolio');
  const productiveAssets = getMetric(stmt, 'productiveAssets');
  // Deuda con costo: bancos y fondos (corto + largo, sin contar dos veces el mismo renglón) + fondeo no bancario.
  const fundingDebt = totalDebt;
  const costOfFunding = div(scale(interest), fundingDebt);
  const portfolioYield = div(scale(interestIncome), managedPortfolio);
  const miss = (items: Array<[string, number | null]>) => items.filter(([, value]) => value === null).map(([label]) => label);
  // Cartera vencida / administrada del loan tape del mismo corte (si existe): se indica en la fórmula de cada indicador.
  const tape = tapePointForPeriod(stmt.clientId, stmt.periodDate);
  const tapeGap = tape ? tapeBalanceGap(tape, getMetric(stmt, 'loanPortfolio')) : null;
  const tapeNote = tape && isTapePointUsable(tape) && tapeIsOffBalanceManaged(tapeGap)
    ? ` · cartera administrada del loan tape (corte ${tape.cutoff}, ${tape.loans.toLocaleString('es-MX')} créditos; ${((tapeGap as number) + 1).toFixed(2)}x la cartera del balance: incluye cartera fuera de balance)`
    : tape && isTapePointUsable(tape) && tapeGap !== null && Math.abs(tapeGap) > TAPE_MAX_BALANCE_GAP
    ? ` · cartera del estado financiero: el loan tape del corte ${tape.cutoff} no cuadra con el balance (${tapeGap > 0 ? '+' : ''}${Math.round(tapeGap * 100)}% vs cartera del balance)`
    : tape && isTapePointUsable(tape)
    ? ` · cartera del loan tape (corte ${tape.cutoff}, ${tape.loans.toLocaleString('es-MX')} créditos vivos; vencida = más de 90 días)`
    : tape ? ` · cartera del estado financiero: el loan tape del corte ${tape.cutoff} trae días de atraso solo para ${Math.round(tapeDpdCoverage(tape) * 100)}% del saldo` : '';
  const pastDue30Portfolio = getMetric(stmt, 'pastDue30Portfolio');
  // Deuda elegida por el analista para este cliente (Conceptos clave → Deuda total): se dice en cada fórmula que la usa.
  const debtAccounts = accountFeedbackFor(stmt.clientId)?.totalDebt || [];
  const debtNote = debtAccounts.length ? ` · deuda = cuentas elegidas por el analista: ${debtAccounts.join(' + ')}` : '';
  // Con capital contable negativo (o cero) los cocientes sobre capital no se pueden leer: una pérdida entre capital
  // negativo da un ROE positivo. Se reportan sin dato y se dice por qué.
  const negativeEquity = equity !== null && equity <= 0;
  const overEquity = (value: number | null) => (negativeEquity ? null : div(value, equity));
  const equityNote = negativeEquity ? ` · ${NM_CAPITAL_NEGATIVO}: ${NM_CAPITAL_NEGATIVO_DETAIL}` : '';
  const missEquity = (items: Array<[string, number | null]>) => miss(items);
  const nm = negativeEquity ? { notMeaningful: 'capital_negativo' as const } : {};
  const results: RatioResult[] = [
    { key: 'revenue', label: 'Ingresos', value: revenue, formula: 'Cuenta extraída: ingresos/ventas', missing: miss([['Ingresos', revenue]]) },
    { key: 'ebitda', label: 'EBITDA', value: ebitda, formula: 'EBITDA o utilidad de operación', missing: miss([['EBITDA', ebitda]]) },
    { key: 'ifnb_financial_margin', label: 'Margen Financiero', value: div(adjustedFinancialMargin, coreBusinessIncome), formula: 'Margen financiero ajustado / ingresos core (intereses + comisiones cobradas + arrendamiento)', missing: miss([['Margen financiero ajustado', adjustedFinancialMargin], ['Ingresos core', coreBusinessIncome]]) },
    { key: 'ifnb_operating_profitability', label: 'Rentabilidad Operativa', value: div(adjustedOperatingIncome, coreBusinessIncome), formula: 'Utilidad operativa ajustada / ingresos core del negocio', missing: miss([['Utilidad operativa ajustada', adjustedOperatingIncome], ['Ingresos core', coreBusinessIncome]]) },
    { key: 'ifnb_net_margin', label: 'Margen Neto', value: div(netIncome, coreBusinessIncome), formula: 'Utilidad neta / ingresos core del negocio', missing: miss([['Utilidad neta', netIncome], ['Ingresos core', coreBusinessIncome]]) },
    { key: 'ifnb_operating_efficiency', label: 'Eficiencia Operativa', value: div(adminSellingOperatingExpenses, coreBusinessIncome), formula: 'Gastos de administración, venta y operación / ingresos core del negocio', missing: miss([['Gastos adm., venta y operación', adminSellingOperatingExpenses], ['Ingresos core', coreBusinessIncome]]) },
    { key: 'debt_ebitda', label: 'Deuda / EBITDA', value: div(totalDebt, scale(ebitda)), formula: `Deuda total / EBITDA${annualNote}${debtNote}`, missing: miss([['Deuda total', totalDebt], ['EBITDA', ebitda]]) },
    { key: 'dscr', label: 'DSCR', value: div(ebitda, interest), formula: 'EBITDA / gasto financiero', missing: miss([['EBITDA', ebitda], ['Gasto financiero', interest]]) },
    { key: 'current_ratio', label: 'Razón Corriente', value: div(currentAssets, currentLiabilities), formula: 'Activo corriente / Pasivo corriente', missing: miss([['Activo corriente', currentAssets], ['Pasivo corriente', currentLiabilities]]) },
    { key: 'leverage', label: 'Apalancamiento', value: div(fundingDebt, totalAssets), formula: `Deuda con costo (bancos, fondos e inversionistas) / total activo${debtNote}`, missing: miss([['Deuda con costo', fundingDebt], ['Activos totales', totalAssets]]) },
    { key: 'debt_equity', label: 'Deuda / Capital', value: overEquity(totalDebt), formula: `Deuda total / capital contable${equityNote}${debtNote}`, missing: missEquity([['Deuda total', totalDebt], ['Capital contable', equity]]), ...nm },
    { key: 'capitalization', label: 'ICAP', value: div(equity, totalAssets), formula: 'Capital contable / activos totales', missing: miss([['Capital contable', equity], ['Activos totales', totalAssets]]) },
    { key: 'adjusted_capitalization', label: 'ICAP Ajustado', value: div(equity, netPortfolio), formula: 'Capital contable / cartera neta', missing: miss([['Capital contable', equity], ['Cartera neta', netPortfolio]]) },
    { key: 'roa', label: 'ROA', value: div(scale(netIncome), totalAssets), formula: `Utilidad neta / activos totales${annualNote}`, missing: miss([['Utilidad neta', netIncome], ['Activos totales', totalAssets]]) },
    { key: 'roe', label: 'ROE', value: overEquity(scale(netIncome)), formula: `Utilidad neta / capital contable${annualNote}${equityNote}`, missing: missEquity([['Utilidad neta', netIncome], ['Capital contable', equity]]), ...nm },
    { key: 'past_due_portfolio', label: 'Cartera Vencida', value: div(pastDuePortfolio, managedPortfolio), formula: `Cartera vencida / cartera administrada${tapeNote}`, missing: miss([['Cartera vencida', pastDuePortfolio], ['Cartera administrada', managedPortfolio]]) },
    { key: 'past_due_30_portfolio', label: 'Cartera con Atraso 30+ (IMOR 30)', value: div(pastDue30Portfolio, managedPortfolio), formula: `Cartera atrasada + vencida (31+ días) / cartera administrada${isTapePointUsable(tape) ? tapeNote : ' · requiere loan tape del corte con días de atraso'}`, missing: miss([['Cartera con atraso 30+ (loan tape)', pastDue30Portfolio], ['Cartera administrada', managedPortfolio]]) },
    { key: 'net_past_due_portfolio', label: 'Cartera Vencida Neta', value: div(subtractValues(pastDuePortfolio, loanLossReserves), managedPortfolio), formula: `(Cartera vencida - estimación preventiva) / cartera administrada${tapeNote}`, missing: miss([['Cartera vencida', pastDuePortfolio], ['Estimación preventiva', loanLossReserves], ['Cartera administrada', managedPortfolio]]) },
    { key: 'past_due_coverage', label: 'Índice de Cobertura de Cartera Vencida', value: div(loanLossReserves, pastDuePortfolio), formula: `Estimación preventiva / cartera vencida${tapeNote}`, missing: miss([['Estimación preventiva', loanLossReserves], ['Cartera vencida', pastDuePortfolio]]) },
    { key: 'debt_coverage_productive_assets', label: 'Cobertura de Deuda', value: div(productiveAssets, totalLiabilities), formula: 'Activos productivos / total pasivo', missing: miss([['Activos productivos', productiveAssets], ['Total pasivo', totalLiabilities]]) },
    { key: 'funding_cost', label: 'Costo de Fondeo Aproximado', value: costOfFunding, formula: `Gasto financiero / deuda con costo (bancos, fondos e inversionistas)${annualNote}${debtNote}`, missing: miss([['Gasto financiero', interest], ['Deuda con costo', fundingDebt]]) },
    { key: 'portfolio_yield', label: 'Rendimiento de Cartera (Yield)', value: portfolioYield, formula: `Ingresos por intereses / cartera administrada${annualNote}${tapeNote}`, missing: miss([['Ingresos por intereses', interestIncome], ['Cartera administrada', managedPortfolio]]) },
    { key: 'financial_spread', label: 'Spread Financiero Aproximado', value: portfolioYield !== null && costOfFunding !== null ? portfolioYield - costOfFunding : null, formula: `Rendimiento de cartera - costo de fondeo aproximado${annualNote}`, missing: miss([['Rendimiento de cartera', portfolioYield], ['Costo de fondeo', costOfFunding]]) },
    { key: 'immediate_liquidity', label: 'Liquidez Inmediata', value: div(addValues(getMetric(stmt, 'cash'), getMetric(stmt, 'availableInvestments')), currentLiabilities), formula: '(Bancos + inversiones disponibles no comprometidas) / pasivo corriente', missing: miss([['Bancos + inversiones disponibles', addValues(getMetric(stmt, 'cash'), getMetric(stmt, 'availableInvestments'))], ['Pasivo corriente', currentLiabilities]]) },
    { key: 'past_due_to_equity', label: 'Cartera Vencida / Capital Contable', value: overEquity(pastDuePortfolio), formula: `Cartera vencida / capital contable${tapeNote}${equityNote}`, missing: missEquity([['Cartera vencida', pastDuePortfolio], ['Capital contable', equity]]), ...nm },
  ];
  const ctx = { pastDue: pastDuePortfolio, managed: managedPortfolio, totalDebt, liabilities: totalLiabilities, assets: totalAssets, equity, pastDueRatio: results.find(r => r.key === 'past_due_portfolio')?.value ?? null };
  return results.map(r => {
    const warning = ratioWarning(r.key, r.value, ctx);
    return { ...r, sources: metricSources(stmt, RATIO_INPUTS[r.key] || []), ...(warning ? { warning } : {}) };
  });
}

// Insumos de cada indicador estándar (para la trazabilidad).
export const RATIO_INPUTS: Record<string, string[]> = {
  revenue: ['revenue'], ebitda: ['ebitda'],
  ifnb_financial_margin: ['adjustedFinancialMargin', 'coreBusinessIncome'], ifnb_operating_profitability: ['adjustedOperatingIncome', 'coreBusinessIncome'],
  ifnb_net_margin: ['netIncome', 'coreBusinessIncome'], ifnb_operating_efficiency: ['adminSellingOperatingExpenses', 'coreBusinessIncome'],
  debt_ebitda: ['totalDebt', 'ebitda'], dscr: ['ebitda', 'interestExpense'], current_ratio: ['currentAssets', 'currentLiabilities'],
  leverage: ['totalDebt', 'totalAssets'], debt_equity: ['totalDebt', 'equity'], capitalization: ['equity', 'totalAssets'],
  adjusted_capitalization: ['equity', 'netPortfolio'], roa: ['netIncome', 'totalAssets'], roe: ['netIncome', 'equity'],
  past_due_portfolio: ['pastDuePortfolio', 'managedPortfolio'], past_due_30_portfolio: ['pastDue30Portfolio', 'managedPortfolio'],
  net_past_due_portfolio: ['pastDuePortfolio', 'loanLossReserves', 'managedPortfolio'], past_due_coverage: ['loanLossReserves', 'pastDuePortfolio'],
  debt_coverage_productive_assets: ['productiveAssets', 'totalLiabilities'], funding_cost: ['interestExpense', 'totalDebt'],
  portfolio_yield: ['interestIncome', 'managedPortfolio'], financial_spread: ['interestIncome', 'managedPortfolio', 'interestExpense', 'totalDebt'],
  immediate_liquidity: ['cash', 'availableInvestments', 'currentLiabilities'], past_due_to_equity: ['pastDuePortfolio', 'equity'],
};

export function standardRatioFormula(key: string): string {
  return (
    key === 'debt_ebitda' ? 'ratio:totalDebt/ebitda' :
    key === 'dscr' ? 'ratio:ebitda/interestExpense' :
    key === 'current_ratio' ? 'ratio:currentAssets/currentLiabilities' :
    key === 'leverage' ? 'ratio:totalDebt/totalAssets' :
    key === 'debt_equity' ? 'ratio:totalDebt/equity' :
    key === 'capitalization' ? 'ratio:equity/totalAssets' :
    key === 'adjusted_capitalization' ? 'ratio:equity/netPortfolio' :
    key === 'roa' ? 'ratio:netIncome/totalAssets' :
    key === 'roe' ? 'ratio:netIncome/equity' :
    key === 'ifnb_financial_margin' ? 'ratio:adjustedFinancialMargin/coreBusinessIncome' :
    key === 'ifnb_operating_profitability' ? 'ratio:adjustedOperatingIncome/coreBusinessIncome' :
    key === 'ifnb_net_margin' ? 'ratio:netIncome/coreBusinessIncome' :
    key === 'ifnb_operating_efficiency' ? 'ratio:adminSellingOperatingExpenses/coreBusinessIncome' :
    key === 'past_due_portfolio' ? 'ratio:pastDuePortfolio/managedPortfolio' :
    key === 'net_past_due_portfolio' ? 'expr:["(","ref:pastDuePortfolio","-","ref:loanLossReserves",")","/","ref:managedPortfolio"]' :
    key === 'past_due_coverage' ? 'ratio:loanLossReserves/pastDuePortfolio' :
    key === 'past_due_30_portfolio' ? 'ratio:pastDue30Portfolio/managedPortfolio' :
    key === 'debt_coverage_productive_assets' ? 'ratio:productiveAssets/totalLiabilities' :
    key === 'funding_cost' ? 'ratio:interestExpense/totalDebt' :
    key === 'portfolio_yield' ? 'ratio:interestIncome/managedPortfolio' :
    key === 'financial_spread' ? 'expr:["ref:interestIncome","/","ref:managedPortfolio","-","ref:interestExpense","/","ref:totalDebt"]' :
    key === 'immediate_liquidity' ? 'expr:["(","ref:cash","+","ref:availableInvestments",")","/","ref:currentLiabilities"]' :
    key === 'past_due_to_equity' ? 'ratio:pastDuePortfolio/equity' :
    key
  );
}

export function suggestedCovenants(statements: FinancialStatement_DB[]) {
  const latest = [...statements].sort((a, b) => a.periodDate.localeCompare(b.periodDate)).at(-1);
  if (!latest) return [];
  return standardRatios(latest)
    .filter(r => r.value !== null && !['revenue', 'ebitda'].includes(r.key))
    .map(r => ({
      name: r.label,
      formula: standardRatioFormula(r.key),
      description: `Sugerido por cuentas detectadas: ${r.formula}.`,
      currentValue: r.value,
    }));
}

// ── Flujo del mes ────────────────────────────────────────────────────────────
// Una referencia `month:<clave>` toma el flujo de UN mes: acumulado del corte menos el acumulado del mes anterior del
// mismo año (enero = su propio acumulado). Si la serie ya es mensual se usa tal cual. Sin el mes anterior no se
// prorratea ni se inventa: queda sin dato.
export const MONTH_FLOW_PREFIX = 'month:';
export function monthlyFlowValue(stmt: FinancialStatement_DB, siblings: FinancialStatement_DB[], key: string): number | null {
  const current = getMetric(stmt, key);
  if (current === null) return null;
  const year = parseInt(String(stmt.periodDate || '').slice(0, 4), 10);
  const month = parseInt(String(stmt.periodDate || '').slice(5, 7), 10);
  if (!year || !month) return null;
  if (month === 1) return current;
  if (incomeSpan(stmt, siblings).months === 1) return current;
  const prevKey = `${year}-${String(month - 1).padStart(2, '0')}`;
  const previous = siblings.find(s => s.id !== stmt.id && String(s.periodDate || '').slice(0, 7) === prevKey);
  if (!previous) return null;
  const prior = getMetric(previous, key);
  return prior === null ? null : current - prior;
}

// Regla del usuario (2026-11-23): con capital contable ≤ 0 un cociente que DIVIDE entre el capital no es interpretable
// (Deuda/Capital de −30x se leería "mejor" que 3x; pérdida ÷ capital negativo da ROE positivo). Se reporta "NM · capital
// negativo" —no "sin dato": el dato existe y es grave— y un covenant con umbral sobre ese cociente INCUMPLE.
// Los indicadores con el capital en el numerador (capital/activo, ICAP) sí muestran su valor negativo.
export const NM_CAPITAL_NEGATIVO = 'NM · capital negativo';
export const NM_CAPITAL_NEGATIVO_DETAIL = 'capital contable ≤ 0 (más pasivo que activo); el cociente sobre capital no es interpretable';
const EQUITY_REF_RE = /^ref:(month:)?(equity$|account:balance_general::.*(capital|patrimonio|utilidades|resultado de ejercicios|resultados acumulados))/i;
// Divisores de una expresión (un token o un paréntesis completo después de "/") que contienen cuentas de capital.
function equityDenominators(tokens: string[]): string[][] {
  const out: string[][] = [];
  tokens.forEach((t, i) => {
    if (t !== '/') return;
    let den: string[] = [];
    if (tokens[i + 1] === '(') {
      let depth = 0;
      for (let j = i + 1; j < tokens.length; j += 1) {
        if (tokens[j] === '(') depth += 1;
        if (tokens[j] === ')') depth -= 1;
        if (depth === 0) { den = tokens.slice(i + 2, j); break; }
      }
    } else if (tokens[i + 1]) den = [tokens[i + 1]];
    if (den.some(x => EQUITY_REF_RE.test(x))) out.push(den);
  });
  return out;
}

export function formulaDividesByNegativeEquity(formula: string, stmt: FinancialStatement_DB, siblings: FinancialStatement_DB[] = []): boolean {
  const f = (formula || '').trim();
  let dividesByEquity = false;
  if (f.startsWith('ratio:')) dividesByEquity = f.slice('ratio:'.length).split('/')[1]?.trim() === 'equity';
  else if (f.startsWith('expr:')) {
    try {
      const tokens = JSON.parse(f.slice('expr:'.length)) as string[];
      if (tokens.some((t, i) => t === '/' && tokens[i + 1] === 'ref:equity')) dividesByEquity = true;
      // Capital armado con cuentas ("Total pasivo ÷ (capital social + utilidades − CxC)", Sotiderc): si el divisor usa
      // cuentas de capital y da ≤ 0, el índice no se puede interpretar aunque el capital contable total sea positivo.
      else return equityDenominators(tokens).some(den => { const v = evaluateExpressionTokens(den, stmt, siblings); return v !== null && v <= 0; });
    } catch { dividesByEquity = false; }
  } else {
    const plain = f.toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '');
    dividesByEquity = /perdida/.test(plain) && /capital/.test(plain);
  }
  if (!dividesByEquity) return false;
  const equity = getMetric(stmt, 'equity');
  return equity !== null && equity <= 0;
}

export function evaluateFormula(formula: string, stmt: FinancialStatement_DB, siblings: FinancialStatement_DB[] = []): number | null {
  const f = formula.trim();
  if (f.startsWith('expr:')) {
    try {
      const tokens = JSON.parse(f.slice('expr:'.length)) as string[];
      return evaluateExpressionTokens(tokens, stmt, siblings);
    } catch {
      return null;
    }
  }
  if (f.startsWith('ratio:')) {
    const body = f.slice('ratio:'.length);
    const [num, den] = body.split('/');
    return div(formulaMetricValue(stmt, num), formulaMetricValue(stmt, den));
  }
  const low = f.toLowerCase();
  // Covenants de contrato sin fórmula (se evalúan por nombre). Van antes de la regla genérica de "capital", que
  // convertía "Pérdidas de Capital Contable" en apalancamiento.
  const plain = low.normalize('NFD').replace(/[̀-ͯ]/g, '');
  const std = (key: string) => standardRatios(stmt).find(r => r.key === key)?.value ?? null;
  if (/perdida/.test(plain) && /capital/.test(plain)) {
    // Pérdida neta del ejercicio (acumulada al corte) ÷ capital contable; con utilidad, 0%.
    const netIncome = getMetric(stmt, 'netIncome'), equity = getMetric(stmt, 'equity');
    if (netIncome === null || equity === null || equity <= 0) return null;
    return Math.max(0, -netIncome) / equity;
  }
  // Monto de utilidad neta del corte (como viene en el estado de resultados) contra un mínimo en pesos.
  if (/^(utilidad|resultado) neto?a?\b/.test(plain.trim()) && !/\/|capital|activo|ingreso|margen|cartera/.test(plain)) return getMetric(stmt, 'netIncome');
  if (/estimacion/.test(plain) || (/cobertura/.test(plain) && /vencid/.test(plain))) return std('past_due_coverage');
  if (/vencid|morosidad|\bimor\b/.test(plain)) return std(/neta/.test(plain) ? 'net_past_due_portfolio' : /capital/.test(plain) ? 'past_due_to_equity' : 'past_due_portfolio');
  if (low.includes('deuda') && low.includes('ebitda')) return standardRatios(stmt).find(r => r.key === 'debt_ebitda')?.value ?? null;
  if (low.includes('dscr') || (low.includes('ebitda') && low.includes('interes'))) return standardRatios(stmt).find(r => r.key === 'dscr')?.value ?? null;
  if (low.includes('corriente') || low.includes('liquidez')) return standardRatios(stmt).find(r => r.key === 'current_ratio')?.value ?? null;
  if (low.includes('capitalizacion') || low.includes('capitalización') || (low.includes('capital') && (low.includes('activo') || low.includes('asset')))) return standardRatios(stmt).find(r => r.key === 'capitalization')?.value ?? null;
  if (low.includes('roa')) return standardRatios(stmt).find(r => r.key === 'roa')?.value ?? null;
  if (low.includes('roe')) return standardRatios(stmt).find(r => r.key === 'roe')?.value ?? null;
  if (low.includes('apalanc') || low.includes('equity') || low.includes('capital')) return standardRatios(stmt).find(r => r.key === 'leverage')?.value ?? null;
  return null;
}

function tokenValue(token: string, stmt: FinancialStatement_DB, siblings: FinancialStatement_DB[] = []): number | null {
  if (token.startsWith(`ref:${MONTH_FLOW_PREFIX}`)) return monthlyFlowValue(stmt, siblings, token.slice(4 + MONTH_FLOW_PREFIX.length));
  // Bancos y fondos: si el balance trae el fondeo de un solo plazo, el otro plazo es 0 (no "sin dato"); así
  // "(corto + largo plazo) / activo" se calcula (6K Leasing jul-26: solo largo plazo). Sin ninguno de los dos, sin dato.
  if (token === 'ref:banksFundsShortTerm' || token === 'ref:banksFundsLongTerm') {
    const own = formulaMetricValue(stmt, token.slice(4));
    const other = formulaMetricValue(stmt, token === 'ref:banksFundsShortTerm' ? 'banksFundsLongTerm' : 'banksFundsShortTerm');
    return own ?? (other !== null ? 0 : null);
  }
  if (token.startsWith('ref:')) return formulaMetricValue(stmt, token.slice(4));
  if (token.startsWith('num:')) {
    const n = Number(token.slice(4));
    return Number.isFinite(n) ? n : null;
  }
  return null;
}

function evaluateExpressionTokens(tokens: string[], stmt: FinancialStatement_DB, siblings: FinancialStatement_DB[] = []): number | null {
  const values: number[] = [];
  const ops: string[] = [];
  const precedence: Record<string, number> = { '+': 1, '-': 1, '*': 2, '/': 2, '^': 3 };
  const rightAssoc = (op: string) => op === '^';
  const apply = () => {
    const op = ops.pop();
    const b = values.pop();
    const a = values.pop();
    if (!op || a === undefined || b === undefined) return false;
    if (op === '/' && b === 0) return false;
    const result =
      op === '+' ? a + b :
      op === '-' ? a - b :
      op === '*' ? a * b :
      op === '/' ? a / b :
      Math.pow(a, b);
    if (!Number.isFinite(result)) return false;
    values.push(result);
    return true;
  };

  for (const token of tokens) {
    if (token === '(') {
      ops.push(token);
      continue;
    }
    if (token === ')') {
      while (ops.length && ops.at(-1) !== '(') {
        if (!apply()) return null;
      }
      if (ops.pop() !== '(') return null;
      continue;
    }
    if (['+', '-', '*', '/', '^'].includes(token)) {
      while (
        ops.length &&
        ops.at(-1) !== '(' &&
        (precedence[ops.at(-1)!] > precedence[token] ||
          (precedence[ops.at(-1)!] === precedence[token] && !rightAssoc(token)))
      ) {
        if (!apply()) return null;
      }
      ops.push(token);
      continue;
    }
    const value = tokenValue(token, stmt, siblings);
    if (value === null) return null;
    values.push(value);
  }
  while (ops.length) {
    if (ops.at(-1) === '(') return null;
    if (!apply()) return null;
  }
  return values.length === 1 ? values[0] : null;
}

export function formulaLabel(formula: string, labels: Record<string, string> = {}): string {
  if (formula === 'aforo:facility') return 'Colateral elegible ÷ deuda de la facility';
  const plainRef = (key: string) => labels[key] || metricLabels[key] || key;
  const readableRef = (key: string) => key.startsWith(MONTH_FLOW_PREFIX) ? `${plainRef(key.slice(MONTH_FLOW_PREFIX.length))} (del mes)` : plainRef(key);
  if (formula.startsWith('ratio:')) {
    const [num, den] = formula.slice('ratio:'.length).split('/');
    return num && den ? `${readableRef(num)} / ${readableRef(den)}` : formula;
  }
  if (!formula.startsWith('expr:')) return metricLabels[formula] || formula;
  try {
    const tokens = JSON.parse(formula.slice('expr:'.length)) as string[];
    return tokens.map(t => {
      if (t.startsWith('ref:')) return readableRef(t.slice(4));
      if (t.startsWith('num:')) return t.slice(4);
      return t;
    }).join(' ');
  } catch {
    return formula;
  }
}

// Las capturas nuevas declaran su unidad y guardan el porcentaje como fracción.
// El símbolo % es explícito; la conversión por magnitud solo conserva compatibilidad con capturas antiguas.
export function resolveCovenantThreshold(cov: Covenant_DB): number | null {
  const parsedThreshold = parseNullableFinancialNumber(cov.threshold);
  if (parsedThreshold === null) return null;
  const declaredUnit = /Unidad de medición: (porcentaje|veces)/i.test(cov.description || '');
  const impliedPercentThreshold = !declaredUnit && isPercentCovenant(cov) && Math.abs(parsedThreshold) > 3;
  return /%/.test(cov.threshold) || impliedPercentThreshold ? parsedThreshold / 100 : parsedThreshold;
}

// Standard ratios that mix an income-statement flow with a balance. Interim statements are usually accumulated Jan→month, so
// comparing April (4 months) with December (12) as-is reads as a fake deterioration.
const ANNUALIZED_STANDARD_KEYS = ['debt_ebitda', 'roa', 'roe', 'funding_cost', 'portfolio_yield', 'financial_spread'];
export function annualizedStandardKey(formula: string): string | null {
  return ANNUALIZED_STANDARD_KEYS.find(key => standardRatioFormula(key) === formula) || null;
}

// Rule: an indicator WITH a contractual limit is measured literally (the contract defines how it is tested); an indicator
// WITHOUT a limit is pure monitoring and is compared on an annualized basis so periods of different length are comparable.
export interface CovenantEvaluation { value: number | null; status: RatioStatus; formula: string; annualized?: boolean; breachLevel?: 1 | 2; rule?: CovenantPeriodRule; notMeaningful?: 'capital_negativo' }

export function evaluateCovenantForStatement(cov: Covenant_DB, stmt: FinancialStatement_DB, siblings: FinancialStatement_DB[] = []): CovenantEvaluation {
  const resolved = resolveCovenantPeriod(cov, stmt.periodDate, stmt.period);
  const effective = resolved.covenant;
  if (!resolved.applicable) return { value: null, status: cov.monitoringPaused ? 'pausado' : 'no_aplica', formula: effective.formula, rule: resolved.rule };
  const result = evaluateCovenantBase(effective, stmt, siblings);
  if (result.status === 'incumple') {
    const second = resolved.rule?.level2 ? resolveCovenantThreshold({ ...effective, threshold: resolved.rule.level2 }) : null;
    if (second !== null) result.breachLevel = result.value !== null && !meetsCovenantLimit(result.value, effective.operator, second) ? 2 : 1;
  }
  return { ...result, rule: resolved.rule };
}

function evaluateCovenantBase(cov: Covenant_DB, stmt: FinancialStatement_DB, siblings: FinancialStatement_DB[]): CovenantEvaluation {
  const formula = cov.formula;
  const hasLimit = cov.operator !== 'none' && resolveCovenantThreshold(cov) !== null;
  // Capital contable ≤ 0 en el divisor: NM. Con umbral es incumplimiento (quiebra técnica), sin umbral solo se señala.
  if (formulaDividesByNegativeEquity(formula, stmt, siblings)) {
    return { value: null, status: cov.monitoringPaused ? 'pausado' : hasLimit ? 'incumple' : 'sin_dato', formula, notMeaningful: 'capital_negativo' };
  }
  const standardKey = hasLimit ? null : annualizedStandardKey(formula);
  if (standardKey) {
    const annual = standardRatios(stmt, siblings).find(r => r.key === standardKey)?.value ?? null;
    return { value: annual, status: cov.monitoringPaused ? 'pausado' : annual === null ? 'sin_dato' : 'cumple', formula, annualized: true };
  }
  const value = evaluateFormula(formula, stmt, siblings);
  if (cov.monitoringPaused) return { value, status: 'pausado', formula };
  // Sin valor no hay cumplimiento que afirmar: antes salía "cumple" y escondía el incumplimiento del corte previo.
  if (value === null) return { value, status: 'sin_dato', formula };
  if (cov.operator === 'none') return { value, status: 'cumple', formula };
  const threshold = resolveCovenantThreshold(cov);
  if (threshold === null) return { value, status: 'cumple', formula };
  let ok = true;
  if (cov.operator === 'gt') ok = value > threshold;
  if (cov.operator === 'gte') ok = value >= threshold;
  if (cov.operator === 'lt') ok = value < threshold;
  if (cov.operator === 'lte') ok = value <= threshold;
  if (!ok) return { value, status: 'incumple', formula };
  // "Alerta" flags values sitting within 15% of the threshold, scaled by the
  // threshold's own magnitude. That's undefined when threshold is 0 (nothing
  // is "close to zero" in relative terms), so a compliant value can't be
  // near-breach in that case — just report cumple.
  if (threshold === 0) return { value, status: 'cumple', formula };
  return { value, status: Math.abs((value - threshold) / threshold) < 0.15 ? 'alerta' : 'cumple', formula };
}

export function evaluateCovenantAuto(cov: Covenant_DB, statements: FinancialStatement_DB[]): { value: number | null; status: RatioStatus; mode: 'auto' | 'manual'; breachLevel?: 1 | 2; rule?: CovenantPeriodRule } {
  const latest = [...statements].sort((a, b) => a.periodDate.localeCompare(b.periodDate)).at(-1);
  if (cov.monitoringPaused) {
    return { value: latest && cov.type === 'financial' && !cov.complianceStatus?.startsWith('manual:') ? evaluateCovenantForStatement(cov, latest, statements).value : null, status: 'pausado', mode: cov.complianceStatus ? 'manual' : 'auto' };
  }
  if (cov.type === 'financial' && !cov.complianceStatus?.startsWith('manual:')) {
    // Lo más nuevo manda: un loan tape posterior al último estado financiero mide los indicadores que salen del tape;
    // los que necesitan el estado se quedan con su último estado financiero (no pasan a sin dato).
    const realStatements = statements.filter(s => !isTapeOnlyCut(s));
    const lastReal = [...realStatements].sort((a, b) => a.periodDate.localeCompare(b.periodDate)).at(-1);
    const candidates = [...statements, ...tapeCutsAfter(cov.clientId, latest?.periodDate.slice(0, 7) || '')]
      .sort((a, b) => b.periodDate.localeCompare(a.periodDate));
    for (const cut of candidates) {
      if (!isTapeOnlyCut(cut)) break;
      const result = evaluateCovenantForStatement(cov, cut, statements);
      if (result.value !== null && result.status !== 'no_aplica') return { value: result.value, status: result.status, mode: 'auto', ...(result.rule ? { rule: result.rule, breachLevel: result.breachLevel } : {}) };
    }
    if (lastReal && lastReal !== latest) return evaluateCovenantAuto(cov, realStatements);
  }
  if (!latest || cov.type !== 'financial') return { value: null, status: cov.type === 'financial' ? 'sin_dato' : 'cumple', mode: cov.complianceStatus ? 'manual' : 'auto' };
  if (resolveCovenantPeriod(cov, latest.periodDate, latest.period).applicable === false) return { ...evaluateCovenantForStatement(cov, latest, statements), mode: 'auto' };
  if (cov.complianceStatus?.startsWith('manual:')) {
    return { value: null, status: cov.complianceStatus.replace('manual:', '') as RatioStatus, mode: 'manual' };
  }
  const result = evaluateCovenantForStatement(cov, latest, statements);
  return { value: result.value, status: result.status, mode: 'auto', ...(result.rule ? { rule: result.rule, breachLevel: result.breachLevel } : {}) };
}

// Which way is "better" for a covenant. With a real threshold the contract operator decides (gte/gt = higher is
// better, lte/lt = lower is better). Without a threshold the operator is meaningless (it is just the form default),
// so the direction comes from the ratio itself: ICAP, ROA, DSCR, márgenes… improve when they rise; apalancamiento,
// cartera vencida, eficiencia… improve when they fall.
const RATIO_POLARITY: Record<string, 'higher' | 'lower'> = {
  revenue: 'higher', ebitda: 'higher', ifnb_financial_margin: 'higher', ifnb_operating_profitability: 'higher', ifnb_net_margin: 'higher',
  dscr: 'higher', current_ratio: 'higher', capitalization: 'higher', adjusted_capitalization: 'higher', roa: 'higher', roe: 'higher',
  past_due_coverage: 'higher', debt_coverage_productive_assets: 'higher', immediate_liquidity: 'higher', portfolio_yield: 'higher', financial_spread: 'higher',
  ifnb_operating_efficiency: 'lower', debt_ebitda: 'lower', leverage: 'lower', debt_equity: 'lower', past_due_portfolio: 'lower',
  net_past_due_portfolio: 'lower', funding_cost: 'lower', past_due_to_equity: 'lower',
};
export const ratioPolarity = (key: string): 'higher' | 'lower' | null => RATIO_POLARITY[key] ?? null;
const plainText = (v: string) => v.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
const HIGHER_NAME = /(icap|capitaliz|solvencia|cobertura|dscr|liquidez|razon corriente|\broa\b|\broe\b|margen|rentabilidad|spread|yield)/;
const LOWER_NAME = /(apalanc|leverage|endeud|deuda\s*\/|vencid|morosidad|\bmora\b|eficiencia|costo de fondeo|incobrab|castigo)/;

export function covenantDirection(cov: Pick<Covenant_DB, 'operator' | 'threshold' | 'formula' | 'name'>): 'higher' | 'lower' | null {
  const hasThreshold = parseNullableFinancialNumber(cov.threshold) !== null;
  if (hasThreshold) {
    if (cov.operator === 'gte' || cov.operator === 'gt') return 'higher';
    if (cov.operator === 'lte' || cov.operator === 'lt') return 'lower';
  }
  const key = Object.keys(RATIO_POLARITY).find(k => standardRatioFormula(k) === cov.formula);
  if (key) return RATIO_POLARITY[key];
  const text = plainText(`${cov.name || ''} ${cov.formula || ''}`);
  if (HIGHER_NAME.test(text)) return 'higher';
  if (LOWER_NAME.test(text)) return 'lower';
  if (cov.operator === 'gte' || cov.operator === 'gt') return 'higher';
  if (cov.operator === 'lte' || cov.operator === 'lt') return 'lower';
  return null;
}

function movementFor(
  cov: Covenant_DB,
  value: number | null,
  previousValue: number | null,
  status: RatioStatus,
  previousStatus: RatioStatus | null,
  breachLevel?: 1 | 2,
  previousBreachLevel?: 1 | 2,
): CovenantMovement {
  if (value === null) return 'insufficient';
  if (previousValue === null) return 'new';
  const rank: Record<RatioStatus, number> = { cumple: 0, sin_dato: 0, pausado: 0, no_aplica: 0, alerta: 1, incumple: 2 };
  const currentRank = rank[status] + (status === 'incumple' && breachLevel === 2 ? 1 : 0);
  const previousRank = previousStatus ? rank[previousStatus] + (previousStatus === 'incumple' && previousBreachLevel === 2 ? 1 : 0) : null;
  if (previousRank !== null && currentRank > previousRank) return 'deterioration';
  if (previousRank !== null && currentRank < previousRank) return 'betterment';
  const delta = value - previousValue;
  if (Math.abs(delta) < 0.000001) return 'stable';
  const direction = covenantDirection(cov);
  if (direction === 'lower') return delta < 0 ? 'betterment' : 'deterioration';
  if (direction === 'higher') return delta > 0 ? 'betterment' : 'deterioration';
  return 'stable';
}

export function movementLabel(movement: CovenantMovement): string {
  if (movement === 'betterment') return 'Mejora';
  if (movement === 'deterioration') return 'Deterioro';
  if (movement === 'new') return 'Nuevo';
  if (movement === 'insufficient') return 'Sin datos';
  return 'Estable';
}

export function covenantPerformanceHistory(cov: Covenant_DB, statements: FinancialStatement_DB[]): CovenantPeriodPerformance[] {
  if (cov.type !== 'financial') return [];
  const ordered = [...statements].sort((a, b) => a.periodDate.localeCompare(b.periodDate));
  let previousValue: number | null = null;
  let previousStatus: RatioStatus | null = null;
  let previousFormula: string | null = null;
  let previousBreachLevel: 1 | 2 | undefined;
  return ordered.map(stmt => {
    const result = evaluateCovenantForStatement(cov, stmt, ordered);
    const changedFormula = previousFormula !== null && previousFormula !== result.formula;
    const comparable = changedFormula ? null : previousValue;
    const delta = result.value !== null && comparable !== null ? result.value - comparable : null;
    const deltaPct = delta !== null && previousValue !== null && previousValue !== 0 ? delta / Math.abs(previousValue) : null;
    const effective = resolveCovenantPeriod(cov, stmt.periodDate, stmt.period).covenant;
    const movement = movementFor(effective, result.value, comparable, result.status, changedFormula ? null : previousStatus, result.breachLevel, previousBreachLevel);
    const row: CovenantPeriodPerformance = {
      covenantId: cov.id,
      covenantName: cov.name,
      period: stmt.period,
      periodDate: stmt.periodDate,
      value: result.value,
      previousValue: comparable,
      delta,
      deltaPct,
      status: result.status,
      previousStatus,
      movement,
      movementLabel: result.status === 'no_aplica' ? 'No aplica' : changedFormula && result.value !== null ? 'Cambio de cálculo' : movementLabel(movement),
      threshold: effective.threshold,
      operator: effective.operator,
      breachLevel: result.breachLevel,
      formula: result.formula,
    };
    if (result.value !== null) { previousValue = result.value; previousFormula = result.formula; }
    // El estado comparativo corresponde al mismo corte válido que previousValue.
    if (result.value !== null && result.status !== 'no_aplica') { previousStatus = result.status; previousBreachLevel = result.breachLevel; }
    return row;
  });
}

export function latestCovenantPerformance(covenants: Covenant_DB[], statements: FinancialStatement_DB[]): CovenantPeriodPerformance[] {
  return covenants
    .flatMap(cov => covenantPerformanceHistory(cov, statements).slice(-1))
    .sort((a, b) => {
      const rank: Record<CovenantMovement, number> = { deterioration: 0, betterment: 1, stable: 2, new: 3, insufficient: 4 };
      return rank[a.movement] - rank[b.movement] || a.covenantName.localeCompare(b.covenantName);
    });
}

export function isSelectedContractCovenant(cov: Covenant_DB, contractCovenantKeys: string[]): boolean {
  return contractCovenantKeys.some(key =>
    key === cov.id ||
    (!cov.transactionId && (key === `formula:${cov.formula}` || key === `name:${contractNameKey(cov.name)}`)),
  );
}

export function prioritizedLatestCovenantPerformance(
  covenants: Covenant_DB[],
  statements: FinancialStatement_DB[],
  contractCovenantKeys: string[] = [],
): PrioritizedCovenantPerformance[] {
  const covenantsById = new Map(covenants.map(cov => [cov.id, cov]));
  const statusRank: Record<RatioStatus, number> = { incumple: 0, alerta: 1, cumple: 2, sin_dato: 3, pausado: 4, no_aplica: 5 };
  const movementRank: Record<CovenantMovement, number> = { deterioration: 0, betterment: 1, stable: 2, new: 3, insufficient: 4 };
  return latestCovenantPerformance(covenants, statements)
    .map(row => {
      const cov = covenantsById.get(row.covenantId);
      const isContractCovenant = !!cov && isSelectedContractCovenant(cov, contractCovenantKeys);
      return {
        ...row,
        isContractCovenant,
        priority: (isContractCovenant ? 0 : 100) + (statusRank[row.status] * 10) + movementRank[row.movement],
      };
    })
    .sort((a, b) => a.priority - b.priority || a.covenantName.localeCompare(b.covenantName));
}

function compactPerformance(row: CovenantPeriodPerformance): string {
  const current = row.value === null ? 'N/D' : row.value.toLocaleString('es-MX', { maximumFractionDigits: 2 });
  const previous = row.previousValue === null ? 'sin comparativo' : row.previousValue.toLocaleString('es-MX', { maximumFractionDigits: 2 });
  return `${row.covenantName}: ${current} vs. ${previous} (${row.movementLabel.toLowerCase()}, ${row.status})`;
}

export function buildCovenantAnalystInsight(performance: PrioritizedCovenantPerformance[]): CovenantAnalystInsight {
  if (performance.length === 0) {
    return {
      headline: 'No hay información suficiente para elaborar el análisis de tendencia de covenants.',
      bullets: ['Cargar al menos un estado financiero y configurar los indicadores financieros aplicables.'],
    };
  }

  const latestPeriod = performance[0]?.period || 'último corte';
  const deteriorations = performance.filter(row => row.movement === 'deterioration');
  const improvements = performance.filter(row => row.movement === 'betterment');
  const breaches = performance.filter(row => row.status === 'incumple');
  const warnings = performance.filter(row => row.status === 'alerta');
  const contractPriority = performance.filter(row =>
    row.isContractCovenant && row.status !== 'no_aplica' &&
    (row.status !== 'cumple' || row.movement === 'deterioration'),
  );
  const bullets: string[] = [];

  if (contractPriority.length > 0) {
    bullets.push(`Prioridad contractual: ${contractPriority.slice(0, 3).map(compactPerformance).join('; ')}.`);
  } else if (performance.some(row => row.isContractCovenant)) {
    bullets.push('Covenants de contrato: sin deterioros ni alertas en el último corte disponible.');
  }
  if (deteriorations.length > 0) {
    bullets.push(`Deterioros a revisar: ${deteriorations.slice(0, 3).map(compactPerformance).join('; ')}.`);
  }
  if (improvements.length > 0) {
    bullets.push(`Mejoras observadas: ${improvements.slice(0, 3).map(compactPerformance).join('; ')}.`);
  }
  if (breaches.length > 0 || warnings.length > 0) {
    bullets.push(`Seguimiento sugerido: documentar causas y plan de acción para ${breaches.length} incumplimiento${breaches.length === 1 ? '' : 's'} y ${warnings.length} alerta${warnings.length === 1 ? '' : 's'} antes del siguiente comité.`);
  } else {
    bullets.push('Seguimiento sugerido: confirmar que las cifras y fórmulas del corte estén conciliadas antes del siguiente comité.');
  }

  return {
    headline: `Al ${latestPeriod}, ${deteriorations.length} covenant${deteriorations.length === 1 ? '' : 's'} deterioraron, ${improvements.length} mejoraron y ${breaches.length} se encuentran en incumplimiento.`,
    bullets: bullets.slice(0, 4),
  };
}

export function buildCovenantInsightPrompt(clientName: string, performance: CovenantPeriodPerformance[]): string {
  const rows = performance.map(row => ({
    covenant: row.covenantName,
    period: row.period,
    value: row.value,
    previousValue: row.previousValue,
    delta: row.delta,
    deltaPct: row.deltaPct,
    status: row.status,
    movement: row.movementLabel,
    threshold: row.operator === 'none' ? 'N/A' : `${row.operator} ${row.threshold}`,
    formula: row.formula,
  }));
  return `Actúa como analista senior de crédito. Analiza el desempeño periodo contra periodo de los indicadores financieros de ${clientName || 'este cliente'}.

Datos:
${JSON.stringify(rows, null, 2)}

Entrega insights ejecutivos en español:
1. Resumen de deterioros y mejoras relevantes.
2. Covenants con mayor riesgo de incumplimiento o cercanía al límite.
3. Explicación probable de los movimientos, usando solo los datos disponibles.
4. Preguntas o documentos que el analista debería solicitar.
5. Recomendación de seguimiento para el siguiente comité de crédito.

Sé concreto, separa hechos de hipótesis y evita inventar datos no incluidos.`;
}
