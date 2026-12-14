import { useEffect, useMemo, useRef, useState } from 'react';
import { parseBarText, tokensToBarText } from '../../lib/formulaBar';
import { formulaLabel, MONTH_FLOW_PREFIX } from '../../lib/financialMetrics';

// Barra fx escribible: el analista teclea la fórmula (cuentas entre corchetes, números, + - * / ^ y paréntesis).
// Los botones y listas siguen funcionando: lo que agregan aparece aquí. Escribir no re-renderiza la pantalla;
// la fórmula válida se manda al padre al hacer pausa, al salir del campo o con Enter.
interface Props {
  tokens: string[];
  labels: Record<string, string>;
  onChange: (tokens: string[]) => void;
  className?: string;
  placeholder?: string;
}

export default function FormulaBarInput({ tokens, labels: baseLabels, onChange, className, placeholder }: Props) {
  // Métricas estándar (p. ej. cartera vencida) que no están en la lista de cuentas: se nombran con su etiqueta
  // y se recuerdan para que el texto editado se pueda volver a leer.
  const extraLabels = useRef<Record<string, string>>({});
  const labels = useMemo(() => {
    tokens.forEach(t => {
      if (!t.startsWith('ref:')) return;
      const key = t.slice(4).replace(MONTH_FLOW_PREFIX, '');
      if (!(key in baseLabels) && !(key in extraLabels.current)) extraLabels.current[key] = formulaLabel(`expr:${JSON.stringify([`ref:${key}`])}`, {});
    });
    return { ...extraLabels.current, ...baseLabels };
  }, [tokens, baseLabels]);
  const external = useMemo(() => tokensToBarText(tokens, labels), [tokens, labels]);
  const [text, setText] = useState(external);
  const focused = useRef(false);
  const timer = useRef<ReturnType<typeof setTimeout>>();
  const lastSent = useRef(JSON.stringify(tokens));
  useEffect(() => {
    lastSent.current = JSON.stringify(tokens);
    if (!focused.current) setText(external);
  }, [external, tokens]);
  useEffect(() => () => clearTimeout(timer.current), []);
  const parsed = useMemo(() => (text.trim() ? parseBarText(text, labels) : { tokens: [], errors: [] }), [text, labels]);
  const send = () => {
    clearTimeout(timer.current);
    if (parsed.errors.length) return;
    const key = JSON.stringify(parsed.tokens);
    if (key === lastSent.current) return;
    lastSent.current = key;
    onChange(parsed.tokens);
  };
  useEffect(() => {
    if (!focused.current) return;
    clearTimeout(timer.current);
    timer.current = setTimeout(send, 450);
  }, [parsed]);
  return (
    <div className="w-full">
      <input
        value={text}
        onChange={e => setText(e.target.value)}
        onFocus={() => { focused.current = true; }}
        onBlur={() => { focused.current = false; send(); }}
        onKeyDown={e => { if (e.key === 'Enter') { e.preventDefault(); send(); } }}
        spellCheck={false}
        aria-label="Fórmula"
        aria-invalid={parsed.errors.length > 0}
        placeholder={placeholder || 'Escribe la fórmula: [Utilidad Neta] * -1'}
        className={className || 'w-full bg-transparent font-mono text-sm text-slate-900 outline-none'}
      />
      {parsed.errors.length > 0
        ? <p role="alert" className="mt-1 text-[11px] font-bold text-rose-600">{parsed.errors[0]}</p>
        : <p className="mt-1 text-[11px] text-slate-400">Cuentas entre corchetes [ ], números (−1, 15%, 500,000) y + − * / ^ ( ).</p>}
    </div>
  );
}
