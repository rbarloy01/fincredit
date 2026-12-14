import React, { useEffect, useRef, useState } from 'react';

// Campo de texto que escribe en su propio estado y solo avisa al padre al salir del campo.
// En pantallas pesadas (el reporte) cada tecla re-renderizaba todo y algunos campos guardaban
// en la base por tecla; con esto escribir es inmediato y se guarda una sola vez.
type Common = { value: string; onCommit: (value: string) => void; onDraft?: (value: string) => void };
type InputProps = Common & { multiline?: false } & Omit<React.InputHTMLAttributes<HTMLInputElement>, 'value' | 'onChange' | 'onBlur'>;
type AreaProps = Common & { multiline: true } & Omit<React.TextareaHTMLAttributes<HTMLTextAreaElement>, 'value' | 'onChange' | 'onBlur'>;

export default function DraftField(props: InputProps | AreaProps) {
  const { value, onCommit, onDraft, multiline, ...rest } = props as Common & { multiline?: boolean } & Record<string, unknown>;
  const [draft, setDraft] = useState(value);
  const focused = useRef(false);
  // Si el valor cambia desde fuera (otro periodo, otra línea) y no se está escribiendo, se toma el nuevo.
  useEffect(() => { if (!focused.current) setDraft(value); }, [value]);
  const change = (next: string) => { setDraft(next); onDraft?.(next); };
  const commit = () => { focused.current = false; if (draft !== value) onCommit(draft); };
  const shared = {
    ...rest,
    value: draft,
    onFocus: (e: React.FocusEvent<any>) => { focused.current = true; (rest.onFocus as any)?.(e); },
    onBlur: commit,
  };
  return multiline
    ? <textarea {...(shared as React.TextareaHTMLAttributes<HTMLTextAreaElement>)} onChange={e => change(e.target.value)} />
    : <input {...(shared as React.InputHTMLAttributes<HTMLInputElement>)} onChange={e => change(e.target.value)} />;
}
