// Barra de fórmula escribible (tipo Excel) para indicadores y conceptos.
// Texto ⇄ tokens del evaluador: cuentas/métricas entre corchetes, números y operadores.
//   [Deuda total] / [EBITDA]          [Utilidad neta] * -1          ([Caja] + 500,000) / [Pasivo corriente]
// El evaluador no conoce el menos unario: aquí se convierte en número negativo o en "-1 *".

const MONTH_PREFIX = 'month:';
const MONTH_SUFFIX = ' (del mes)';
const OPS = new Set(['+', '-', '*', '/', '^']);
const isOperand = (t: string) => t.startsWith('ref:') || t.startsWith('num:');

export interface FormulaBarParse { tokens: string[]; errors: string[] }

const norm = (v: string) => v.toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/\s+/g, ' ').trim();

function labelIndex(labels: Record<string, string>) {
  const byLabel = new Map<string, string[]>();
  for (const [key, label] of Object.entries(labels)) {
    const k = norm(label || key);
    byLabel.set(k, [...(byLabel.get(k) || []), key]);
  }
  return byLabel;
}

const fmtNum = (n: number) => (Object.is(n, -0) ? '0' : String(n));

export function tokensToBarText(tokens: string[], labels: Record<string, string>): string {
  const byLabel = labelIndex(labels);
  return tokens.map(t => {
    if (t.startsWith('ref:')) {
      let key = t.slice(4);
      const month = key.startsWith(MONTH_PREFIX);
      if (month) key = key.slice(MONTH_PREFIX.length);
      const label = labels[key];
      // Si dos cuentas se llaman igual (p. ej. en balance y en resultados) se muestra la clave exacta.
      const shown = label && (byLabel.get(norm(label)) || []).length === 1 ? label : key;
      return `[${shown}${month ? MONTH_SUFFIX : ''}]`;
    }
    if (t.startsWith('num:')) return fmtNum(Number(t.slice(4)));
    return t;
  }).join(' ').replace(/\( /g, '(').replace(/ \)/g, ')');
}

function resolveRef(name: string, labels: Record<string, string>, byLabel: Map<string, string[]>): { key?: string; error?: string } {
  let raw = name.trim();
  let month = false;
  if (norm(raw).endsWith(norm(MONTH_SUFFIX))) { month = true; raw = raw.slice(0, raw.length - MONTH_SUFFIX.length).trim(); }
  if (!raw) return { error: 'Hay unos corchetes vacíos [ ].' };
  const withMonth = (key: string) => ({ key: `ref:${month ? MONTH_PREFIX : ''}${key}` });
  if (Object.prototype.hasOwnProperty.call(labels, raw)) return withMonth(raw);
  const exact = byLabel.get(norm(raw)) || [];
  if (exact.length === 1) return withMonth(exact[0]);
  if (exact.length > 1) return { error: `«${raw}» existe en más de un estado; elige la cuenta de la lista.` };
  const n = norm(raw);
  const partial = Object.entries(labels).filter(([, label]) => norm(label).includes(n));
  if (partial.length === 1) return withMonth(partial[0][0]);
  if (partial.length > 1) return { error: `«${raw}» coincide con varias cuentas (${partial.slice(0, 3).map(([, l]) => l).join(', ')}…); escribe el nombre completo.` };
  return { error: `No encontré la cuenta «${raw}».` };
}

function parseNumber(raw: string): number | null {
  const pct = raw.endsWith('%');
  const body = (pct ? raw.slice(0, -1) : raw).replace(/,/g, '');
  if (!/^\d*\.?\d+$|^\d+\.$/.test(body)) return null;
  const n = Number(body);
  return Number.isFinite(n) ? (pct ? n / 100 : n) : null;
}

// Convierte "-" unario en número negativo o "-1 *" y valida la estructura (operando/operador/paréntesis).
export function finalizeFormulaTokens(raw: string[]): FormulaBarParse {
  const tokens: string[] = [];
  const errors: string[] = [];
  for (let i = 0; i < raw.length; i += 1) {
    const t = raw[i];
    const prev = tokens.at(-1);
    const unaryPosition = prev === undefined || OPS.has(prev) || prev === '(';
    if ((t === '-' || t === '+') && unaryPosition) {
      if (t === '+') continue;
      const next = raw[i + 1];
      if (next?.startsWith('num:')) { tokens.push(`num:${fmtNum(-Number(next.slice(4)))}`); i += 1; continue; }
      if (next === '-') { i += 1; continue; } // "- -x" = x
      if (next && (next.startsWith('ref:') || next === '(')) {
        if (prev === '^') { errors.push('Para elevar a un exponente negativo usa paréntesis: ^ (0 - [cuenta]).'); continue; }
        tokens.push('num:-1', '*');
        continue;
      }
      errors.push('Hay un signo menos sin nada después.');
      continue;
    }
    tokens.push(t);
  }
  let depth = 0;
  let expectOperand = true;
  for (const t of tokens) {
    if (t === '(') { if (!expectOperand) { errors.push('Falta un operador antes de «(».'); break; } depth += 1; continue; }
    if (t === ')') { if (expectOperand) { errors.push('Hay un paréntesis que cierra sin nada antes.'); break; } depth -= 1; if (depth < 0) { errors.push('Sobra un paréntesis «)».'); break; } continue; }
    if (OPS.has(t)) { if (expectOperand) { errors.push(`Hay dos operadores seguidos o la fórmula empieza con «${t}».`); break; } expectOperand = true; continue; }
    if (isOperand(t)) { if (!expectOperand) { errors.push('Falta un operador entre dos valores.'); break; } expectOperand = false; continue; }
    errors.push(`No entiendo «${t}».`); break;
  }
  if (!errors.length && tokens.length && expectOperand) errors.push('La fórmula termina en un operador.');
  if (!errors.length && depth > 0) errors.push('Falta cerrar un paréntesis «)».');
  return { tokens, errors };
}

export function parseBarText(text: string, labels: Record<string, string>): FormulaBarParse {
  const byLabel = labelIndex(labels);
  const raw: string[] = [];
  const errors: string[] = [];
  const s = text.replace(/×/g, '*').replace(/÷/g, '/');
  let i = 0;
  const pushWord = (word: string) => {
    const w = word.trim();
    if (!w) return;
    const n = parseNumber(w.replace(/\s+/g, ''));
    if (n !== null) { raw.push(`num:${fmtNum(n)}`); return; }
    const r = resolveRef(w, labels, byLabel);
    if (r.key) raw.push(r.key); else errors.push(r.error!);
  };
  while (i < s.length) {
    const c = s[i];
    if (/\s/.test(c)) { i += 1; continue; }
    if (c === '[') {
      const end = s.indexOf(']', i + 1);
      if (end < 0) { errors.push('Falta cerrar un corchete «]».'); break; }
      const r = resolveRef(s.slice(i + 1, end), labels, byLabel);
      if (r.key) raw.push(r.key); else errors.push(r.error!);
      i = end + 1;
      continue;
    }
    if ('+-*/^()'.includes(c)) { raw.push(c); i += 1; continue; }
    if (c === ']') { errors.push('Sobra un corchete «]».'); i += 1; continue; }
    let j = i;
    // Palabra o número sin corchetes: hasta el siguiente operador o corchete.
    while (j < s.length && !'+-*/^()[]'.includes(s[j])) j += 1;
    pushWord(s.slice(i, j));
    i = j;
  }
  if (errors.length) return { tokens: [], errors };
  return finalizeFormulaTokens(raw);
}
