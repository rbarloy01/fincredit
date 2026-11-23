// Covenants de fuente externa: calificación de calificadora, Buró de Crédito, opinión de cumplimiento del SAT,
// dictamen del auditor u otra constancia de un tercero. No dependen de los estados financieros ni del loan tape:
// se evalúan con LECTURAS fechadas (lo que dice el documento a una fecha), cada una con su vigencia.
//
//  E1. Se evalúa la lectura más reciente por fecha del documento. Sin lectura → "sin dato".
//  E2. Cada lectura vence a los `validityMonths` de su fecha. Vencida → "sin dato" (hay que pedir una nueva);
//      a 30 días o menos de vencer → "alerta".
//  E3. Calificaciones: se comparan por escalón en una escala única (AAA = 1 … D = 20), sin importar cómo la escriba
//      cada calificadora (HR A-, A-(mex), mxA-, A3.mx, A-/M). Debajo del mínimo → incumple. En el mínimo, con
//      perspectiva negativa / revisión a la baja, o si bajó respecto a la lectura anterior → alerta.
//  E4. Nunca se inventa: un valor que no se reconoce queda como "sin dato" con el motivo.

export const EXTERNAL_COVENANT_KEY = '__finmonitor_external_v1__';

export type ExternalSource = 'calificacion' | 'buro' | 'sat' | 'auditor' | 'otro';
export type ExternalKind = 'rating' | 'number' | 'boolean';
export type ExternalOperator = 'gte' | 'gt' | 'lte' | 'lt' | 'eq';
export type ExternalOutlook = '' | 'estable' | 'positiva' | 'negativa' | 'en_desarrollo' | 'revision_positiva' | 'revision_negativa';
export type ExternalStatus = 'cumple' | 'alerta' | 'incumple' | 'sin_dato';

export interface ExternalCovenantRule {
  source: ExternalSource;
  kind: ExternalKind;
  operator: ExternalOperator;
  threshold: string;
  validityMonths: number;
  metricLabel?: string;
  agency?: string;
  syntageEntityId?: string;
}

export interface ExternalReading {
  id: string;
  date: string; // YYYY-MM-DD: fecha del documento / consulta
  value: string;
  outlook?: ExternalOutlook;
  agency?: string;
  origin: 'manual' | 'documento' | 'syntage';
  documentId?: string;
  documentName?: string;
  externalId?: string;
  notes?: string;
  capturedBy?: string;
  capturedAt: string;
}

export interface ExternalCovenantData {
  rule: ExternalCovenantRule;
  readings: ExternalReading[];
}

export const SOURCE_LABEL: Record<ExternalSource, string> = {
  calificacion: 'Calificadora',
  buro: 'Buró de Crédito',
  sat: 'SAT',
  auditor: 'Auditor externo',
  otro: 'Otra fuente',
};

export const OUTLOOK_LABEL: Record<ExternalOutlook, string> = {
  '': 'Sin perspectiva',
  estable: 'Estable',
  positiva: 'Positiva',
  negativa: 'Negativa',
  en_desarrollo: 'En desarrollo',
  revision_positiva: 'En revisión positiva',
  revision_negativa: 'En revisión negativa',
};

export const RATING_AGENCIES = ['HR Ratings', 'Fitch', 'S&P Global', "Moody's", 'Verum', 'PCR Verum', 'Otra'];

// ── Escala de calificaciones (largo plazo) ─────────────────────────────────────────────────────────────────────────
const RANK_LABELS = ['', 'AAA', 'AA+', 'AA', 'AA-', 'A+', 'A', 'A-', 'BBB+', 'BBB', 'BBB-', 'BB+', 'BB', 'BB-', 'B+', 'B', 'B-', 'CCC', 'CC', 'C', 'D'];
const BASE_RANK: Record<string, number> = { AAA: 1, AA: 3, A: 6, BBB: 9, BB: 12, B: 15, CCC: 17, CC: 18, C: 19, D: 20, SD: 20, RD: 20, E: 20 };
const MOODYS: Record<string, number> = {
  Aaa: 1, Aa1: 2, Aa2: 3, Aa3: 4, A1: 5, A2: 6, A3: 7, Baa1: 8, Baa2: 9, Baa3: 10, Ba1: 11, Ba2: 12, Ba3: 13,
  B1: 14, B2: 15, B3: 16, Caa1: 17, Caa2: 17, Caa3: 17, Ca: 18, C: 19,
};

export interface ParsedRating { rank: number; label: string }

export function parseRating(raw: string | null | undefined): ParsedRating | null {
  let s = String(raw ?? '').normalize('NFD').replace(/[̀-ͯ]/g, '').trim();
  if (!s) return null;
  // Prefijos de calificadora y sufijos de escala nacional / tipo de emisión.
  s = s.replace(/^(hr|fitch|s&p|s ?& ?p|moody'?s|verum|pcr( verum)?)[:\s]+/i, '');
  s = s.replace(/^hr\s*/i, '');
  s = s.replace(/\s*\((mex|g|e|lp|cp|sf|exp|p)\)\s*/gi, ' ').replace(/\/m\b/gi, '').replace(/\.mx\b/gi, '').trim();
  s = s.replace(/^mx\s*/i, '').replace(/\s+mx$/i, '').replace(/\s+/g, '');
  const moodys = s.match(/^(Aaa|Aa[123]|A[123]|Baa[123]|Ba[123]|B[123]|Caa[123]|Ca|C)$/);
  if (moodys && MOODYS[moodys[1]]) {
    const rank = MOODYS[moodys[1]];
    return { rank, label: RANK_LABELS[rank] };
  }
  const m = s.toUpperCase().match(/^(AAA|AA|A|BBB|BB|B|CCC|CC|C|D|SD|RD|E)([+-])?$/);
  if (!m) return null;
  let rank = BASE_RANK[m[1]];
  if (rank <= 16 && m[1] !== 'AAA') rank += m[2] === '+' ? -1 : m[2] === '-' ? 1 : 0;
  return { rank, label: RANK_LABELS[rank] };
}

export const ratingLabel = (rank: number) => RANK_LABELS[rank] || '';

// ── Valores numéricos y sí/no ──────────────────────────────────────────────────────────────────────────────────────
export function parseExternalNumber(raw: string | null | undefined): number | null {
  const s = String(raw ?? '').replace(/[,\s$]/g, '');
  if (!/^-?\d+(\.\d+)?$/.test(s)) return null;
  const n = Number(s);
  return Number.isFinite(n) ? n : null;
}

const TRUE_RE = /^(si|sí|yes|true|positiva|positive|positivo|cumple|limpio|sin salvedades|al corriente|vigente|ok)$/i;
const FALSE_RE = /^(no|false|negativa|negative|negativo|incumple|con salvedades|no al corriente|vencido|vencida|abstencion|adversa)$/i;

export function parseExternalBoolean(raw: string | null | undefined): boolean | null {
  const s = String(raw ?? '').trim();
  if (TRUE_RE.test(s)) return true;
  if (FALSE_RE.test(s)) return false;
  return null;
}

// ── Fechas ─────────────────────────────────────────────────────────────────────────────────────────────────────────
const isoDay = (d: Date) => d.toISOString().slice(0, 10);

export function addMonths(date: string, months: number): string | null {
  const m = String(date || '').match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (!m) return null;
  const y = Number(m[1]), mo = Number(m[2]) - 1 + months, d = Number(m[3]);
  const last = new Date(Date.UTC(y, mo + 1, 0)).getUTCDate();
  return isoDay(new Date(Date.UTC(y, mo, Math.min(d, last))));
}

const daysBetween = (from: string, to: string) => Math.round((Date.parse(to) - Date.parse(from)) / 86_400_000);

export function sortReadings(readings: ExternalReading[]): ExternalReading[] {
  return [...readings].filter(r => /^\d{4}-\d{2}-\d{2}/.test(r.date)).sort((a, b) => a.date.localeCompare(b.date) || a.capturedAt.localeCompare(b.capturedAt));
}

// ── Evaluación ─────────────────────────────────────────────────────────────────────────────────────────────────────
export interface ExternalEvaluation {
  status: ExternalStatus;
  reasons: string[];
  latest: ExternalReading | null;
  expiresOn: string | null;
  displayValue: string;
}

function compare(value: number, op: ExternalOperator, threshold: number): boolean {
  switch (op) {
    case 'gte': return value >= threshold;
    case 'gt': return value > threshold;
    case 'lte': return value <= threshold;
    case 'lt': return value < threshold;
    default: return value === threshold;
  }
}

export const OPERATOR_TEXT: Record<ExternalOperator, string> = { gte: '≥', gt: '>', lte: '≤', lt: '<', eq: '=' };

export function requirementText(rule: ExternalCovenantRule): string {
  if (rule.kind === 'boolean') return parseExternalBoolean(rule.threshold) === false ? 'Debe ser "No"' : 'Debe ser "Sí"';
  if (rule.kind === 'rating') {
    const t = parseRating(rule.threshold);
    const label = t?.label || rule.threshold || 'sin umbral';
    return rule.operator === 'gt' ? `Mejor que ${label}` : rule.operator === 'eq' ? `Igual a ${label}` : `Mínimo ${label}`;
  }
  return `${OPERATOR_TEXT[rule.operator]} ${rule.threshold || 'sin umbral'}`;
}

export function formatReadingValue(rule: ExternalCovenantRule, reading: ExternalReading | null): string {
  if (!reading) return 'Sin dato';
  if (rule.kind === 'boolean') {
    const b = parseExternalBoolean(reading.value);
    return b === null ? reading.value || 'Sin dato' : b ? 'Sí' : 'No';
  }
  if (rule.kind === 'number') {
    const n = parseExternalNumber(reading.value);
    return n === null ? reading.value || 'Sin dato' : n.toLocaleString('es-MX', { maximumFractionDigits: 2 });
  }
  const outlook = reading.outlook ? ` · ${OUTLOOK_LABEL[reading.outlook]}` : '';
  return `${reading.value || 'Sin dato'}${outlook}`;
}

export function evaluateExternalCovenant(rule: ExternalCovenantRule, readings: ExternalReading[], today: string = isoDay(new Date())): ExternalEvaluation {
  const ordered = sortReadings(readings);
  const latest = ordered.at(-1) ?? null;
  const previous = ordered.at(-2) ?? null;
  if (!latest) return { status: 'sin_dato', reasons: ['Sin lectura capturada.'], latest: null, expiresOn: null, displayValue: 'Sin dato' };

  const months = rule.validityMonths > 0 ? rule.validityMonths : 12;
  const expiresOn = addMonths(latest.date, months);
  const displayValue = formatReadingValue(rule, latest);
  const base = { latest, expiresOn, displayValue };
  if (expiresOn && today > expiresOn) {
    return { ...base, status: 'sin_dato', reasons: [`La lectura del ${latest.date} venció el ${expiresOn}; pide una nueva.`] };
  }

  const reasons: string[] = [];
  let status: ExternalStatus = 'cumple';
  const alert = (why: string) => { reasons.push(why); if (status === 'cumple') status = 'alerta'; };

  if (rule.kind === 'rating') {
    const v = parseRating(latest.value), t = parseRating(rule.threshold);
    if (!v) return { ...base, status: 'sin_dato', reasons: [`No se reconoce la calificación "${latest.value}".`] };
    if (!t) return { ...base, status: 'sin_dato', reasons: [`No se reconoce el umbral "${rule.threshold}".`] };
    // En la escala, rango menor = mejor calificación.
    const ok = rule.operator === 'gt' ? v.rank < t.rank : rule.operator === 'eq' ? v.rank === t.rank : rule.operator === 'lte' || rule.operator === 'lt' ? (rule.operator === 'lt' ? v.rank > t.rank : v.rank >= t.rank) : v.rank <= t.rank;
    if (!ok) return { ...base, status: 'incumple', reasons: [`Calificación ${v.label} fuera del requisito (${requirementText(rule)}).`] };
    if ((rule.operator === 'gte' || !rule.operator) && v.rank === t.rank) alert(`En el mínimo permitido (${t.label}): una baja de un escalón incumple.`);
    if (latest.outlook === 'negativa') alert('Perspectiva negativa.');
    if (latest.outlook === 'revision_negativa') alert('En revisión negativa (posible baja).');
    const prev = previous ? parseRating(previous.value) : null;
    if (prev && v.rank > prev.rank) alert(`Bajó de ${prev.label} a ${v.label}.`);
  } else if (rule.kind === 'number') {
    const v = parseExternalNumber(latest.value), t = parseExternalNumber(rule.threshold);
    if (v === null) return { ...base, status: 'sin_dato', reasons: [`El valor "${latest.value}" no es numérico.`] };
    if (t === null) return { ...base, status: 'sin_dato', reasons: ['Falta el umbral numérico del covenant.'] };
    if (!compare(v, rule.operator, t)) return { ...base, status: 'incumple', reasons: [`${displayValue} no cumple ${requirementText(rule)}.`] };
    const prev = previous ? parseExternalNumber(previous.value) : null;
    const worse = prev !== null && (rule.operator === 'gte' || rule.operator === 'gt' ? v < prev : rule.operator === 'lte' || rule.operator === 'lt' ? v > prev : false);
    if (worse) alert(`Empeoró respecto a la lectura anterior (${prev!.toLocaleString('es-MX', { maximumFractionDigits: 2 })}).`);
  } else {
    const v = parseExternalBoolean(latest.value);
    const expected = parseExternalBoolean(rule.threshold) ?? true;
    if (v === null) return { ...base, status: 'sin_dato', reasons: [`No se reconoce el valor "${latest.value}" (usa Sí / No).`] };
    if (v !== expected) return { ...base, status: 'incumple', reasons: [`La lectura dice "${v ? 'Sí' : 'No'}"; ${requirementText(rule).toLowerCase()}.`] };
  }

  if (expiresOn) {
    const left = daysBetween(today, expiresOn);
    if (left <= 30) alert(`La lectura vence el ${expiresOn} (${left} días).`);
  }
  return { ...base, status, reasons };
}

// ── Plantillas para dar de alta ────────────────────────────────────────────────────────────────────────────────────
export interface ExternalTemplate {
  id: string;
  name: string;
  description: string;
  rule: ExternalCovenantRule;
}

export const EXTERNAL_TEMPLATES: ExternalTemplate[] = [
  { id: 'rating_min', name: 'Calificación mínima', description: 'Calificación de largo plazo de una calificadora autorizada igual o mejor que el mínimo pactado.',
    rule: { source: 'calificacion', kind: 'rating', operator: 'gte', threshold: 'BBB-', validityMonths: 12, metricLabel: 'Calificación de largo plazo' } },
  { id: 'buro_score', name: 'Score de Buró mínimo', description: 'Score del reporte de Buró de Crédito de la acreditada igual o mayor al mínimo.',
    rule: { source: 'buro', kind: 'number', operator: 'gte', threshold: '', validityMonths: 3, metricLabel: 'Score Buró' } },
  { id: 'buro_atraso', name: 'Atraso máximo en Buró', description: 'Peor atraso reportado en Buró de Crédito (días) dentro del máximo permitido.',
    rule: { source: 'buro', kind: 'number', operator: 'lte', threshold: '30', validityMonths: 3, metricLabel: 'Máximo atraso (días)' } },
  { id: 'buro_limpio', name: 'Sin quebrantos ni claves de prevención', description: 'El reporte de Buró no muestra quebrantos, cartera castigada ni claves de prevención.',
    rule: { source: 'buro', kind: 'boolean', operator: 'eq', threshold: 'sí', validityMonths: 3, metricLabel: 'Buró sin quebrantos' } },
  { id: 'sat_32d', name: 'Opinión de cumplimiento SAT (32-D) positiva', description: 'Opinión de cumplimiento de obligaciones fiscales en sentido positivo y vigente.',
    rule: { source: 'sat', kind: 'boolean', operator: 'eq', threshold: 'sí', validityMonths: 1, metricLabel: 'Opinión 32-D positiva' } },
  { id: 'auditor', name: 'Dictamen sin salvedades', description: 'Estados financieros dictaminados por auditor externo con opinión limpia.',
    rule: { source: 'auditor', kind: 'boolean', operator: 'eq', threshold: 'sí', validityMonths: 12, metricLabel: 'Dictamen limpio' } },
  { id: 'otro', name: 'Otra constancia externa', description: 'Seguros, garantías, listas PLD u otra constancia de un tercero (cumple / no cumple).',
    rule: { source: 'otro', kind: 'boolean', operator: 'eq', threshold: 'sí', validityMonths: 12, metricLabel: 'Constancia vigente' } },
];

// ── Lectura / escritura en el covenant ─────────────────────────────────────────────────────────────────────────────
export function readExternalData(formulaByPeriod: Record<string, string> | undefined): ExternalCovenantData | null {
  const raw = formulaByPeriod?.[EXTERNAL_COVENANT_KEY];
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw);
    if (!parsed?.rule?.source) return null;
    return { rule: parsed.rule, readings: Array.isArray(parsed.readings) ? parsed.readings : [] };
  } catch {
    return null;
  }
}

export function writeExternalData(formulaByPeriod: Record<string, string> | undefined, data: ExternalCovenantData): Record<string, string> {
  return { ...(formulaByPeriod || {}), [EXTERNAL_COVENANT_KEY]: JSON.stringify({ rule: data.rule, readings: sortReadings(data.readings) }) };
}

export const newReadingId = () => `r_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;

// Covenant externo de un Covenant_DB (sin importar el tipo con el que lo guardó la base).
export function externalOf(cov: { type: string; formulaByPeriod?: Record<string, string>; monitoringPaused?: boolean }): ExternalCovenantData | null {
  return readExternalData(cov.formulaByPeriod);
}

// ── Syntage → lectura ──────────────────────────────────────────────────────────────────────────────────────────────
// Opinión de cumplimiento (tax-compliance-checks): result positive/negative, checkedAt.
export function readingFromTaxComplianceCheck(check: any): ExternalReading | null {
  const date = String(check?.checkedAt || check?.createdAt || '').slice(0, 10);
  const result = String(check?.result || '').toLowerCase();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !['positive', 'negative'].includes(result)) return null;
  return {
    id: newReadingId(), date, value: result === 'positive' ? 'positiva' : 'negativa', origin: 'syntage',
    externalId: String(check.id || ''), documentName: check?.file?.filename || undefined,
    notes: `Opinión ${check.internalIdentifier || ''} vía Syntage`.replace('  ', ' ').trim(), capturedAt: new Date().toISOString(),
  };
}

// Reporte de Buró (datasources/mx/buro-de-credito/reports). Solo toma el score si el reporte lo trae como número;
// si no, la lectura queda con la fecha y el valor vacío para que el analista lo capture del PDF.
export function buroScoreFromReport(report: any): number | null {
  const candidates = [report?.score, report?.scoreValue, report?.creditScore, report?.data?.score, report?.score?.value];
  for (const c of candidates) {
    const n = typeof c === 'number' ? c : parseExternalNumber(typeof c === 'string' ? c : null);
    if (n !== null && n > 0) return n;
  }
  return null;
}

export function summarizeExternalStatuses(evals: ExternalEvaluation[]) {
  return evals.reduce((acc, e) => { acc[e.status] += 1; return acc; }, { cumple: 0, alerta: 0, incumple: 0, sin_dato: 0 } as Record<ExternalStatus, number>);
}
