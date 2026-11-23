import React from 'react';

// Etiqueta de eje para nombres (fondeador, cliente, producto): parte el texto en renglones en vez de recortarlo con "…",
// así el nombre completo sale en pantalla y en el PNG exportado. side="x" → centrado debajo de la barra; side="y" → a la
// izquierda, alineado a la derecha y centrado verticalmente.
export function wrapLabel(text: string, maxChars: number, maxLines = 3): string[] {
  const words = String(text ?? '').trim().split(/\s+/).filter(Boolean);
  const lines: string[] = [];
  let cur = '';
  for (const w of words) {
    if (!cur) cur = w;
    else if ((cur + ' ' + w).length <= maxChars) cur += ' ' + w;
    else { lines.push(cur); cur = w; }
  }
  if (cur) lines.push(cur);
  if (lines.length <= maxLines) return lines;
  // más renglones que el máximo: se juntan los sobrantes en el último (sigue completo, solo más largo)
  return [...lines.slice(0, maxLines - 1), lines.slice(maxLines - 1).join(' ')];
}

interface Props { x?: number; y?: number; payload?: { value: any }; side?: 'x' | 'y'; maxChars?: number; maxLines?: number; fontSize?: number; fill?: string }

export default function WrappedTick({ x = 0, y = 0, payload, side = 'x', maxChars = 14, maxLines = 3, fontSize = 10, fill = '#475569' }: Props) {
  const lines = wrapLabel(String(payload?.value ?? ''), maxChars, maxLines);
  const lh = fontSize * 1.15;
  if (side === 'y') {
    const top = -((lines.length - 1) * lh) / 2;
    return (
      <text x={x} y={y} textAnchor="end" fontSize={fontSize} fill={fill}>
        {lines.map((l, i) => <tspan key={i} x={x - 4} dy={i === 0 ? top + fontSize * 0.35 : lh}>{l}</tspan>)}
      </text>
    );
  }
  return (
    <text x={x} y={y} textAnchor="middle" fontSize={fontSize} fill={fill}>
      {lines.map((l, i) => <tspan key={i} x={x} dy={i === 0 ? fontSize + 2 : lh}>{l}</tspan>)}
    </text>
  );
}
