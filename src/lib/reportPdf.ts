// Exporta el reporte de monitoreo como PDF vectorial A4.
//
// En lugar de fotografiar cada página (html2canvas → JPEG), se recorre el DOM ya
// maquetado del reporte y se redibuja con primitivas de jsPDF: texto real (buscable
// y nítido), rectángulos/bordes y solo las gráficas SVG como imagen. El navegador
// maqueta con la misma fuente que se incrusta en el PDF (Roboto), así que las
// posiciones medidas en pantalla coinciden con el texto dibujado.
//
// Los cortes de página nunca parten una fila, una línea de texto, una tarjeta o una
// gráfica; los títulos se quedan con su primera fila y las tablas que continúan en
// otra hoja repiten su encabezado.
import type { jsPDF } from 'jspdf';

const PAGE_W_PX = 794;               // ancho de la página del reporte (= A4 a 96 dpi)
const PAGE_W_MM = 210;
const PAGE_H_MM = 297;
const MM = PAGE_W_MM / PAGE_W_PX;    // mm por px
const PT = 595.28 / PAGE_W_PX;       // pt por px
const PAGE_H_PX = PAGE_H_MM / MM;    // ≈ 1122.5
const CONT_TOP_PX = 40;              // margen superior en hojas de continuación
const BOTTOM_PX = 100;               // reservado para el pie de firma (analista · fecha · contrato) y la paginación
const FONT = 'FinMonitorPdf';
// Roboto: ascender 1900 / (1900 + 500) del alto de la caja de línea.
const ASCENT_RATIO = 1900 / 2400;

type RGBA = [number, number, number, number];
interface Border { width: number; color: RGBA }
interface BoxOp { kind: 'box'; top: number; bottom: number; left: number; right: number; fill: RGBA | null; borders: Partial<Record<'top' | 'right' | 'bottom' | 'left', Border>>; radius: number; opacity: number }
interface TextOp { kind: 'text'; top: number; bottom: number; x: number; baseline: number; text: string; size: number; bold: boolean; color: RGBA; charSpace: number; opacity: number }
interface ImageOp { kind: 'image'; top: number; bottom: number; left: number; right: number; data: string; format: 'PNG' | 'JPEG'; opacity: number }
// Palomita / tache dibujados como trazos vectoriales (svg con data-pdf-mark), nunca como glifo.
interface MarkOp { kind: 'mark'; top: number; bottom: number; left: number; right: number; mark: 'check' | 'cross'; color: RGBA; strokeUnits: number; opacity: number; paths: [number, number][][] }
type Op = BoxOp | TextOp | ImageOp | MarkOp;
const MARK_PATHS: Record<MarkOp['mark'], [number, number][][]> = {
  check: [[[2, 6], [5, 9], [10, 3]]],
  cross: [[[3, 3], [9, 9]], [[9, 3], [3, 9]]],
};
interface Span { top: number; bottom: number }
interface TableInfo { top: number; bottom: number; head: Span | null }
interface PageModel { ops: Op[]; atoms: Span[]; fineAtoms: Span[]; tables: TableInfo[] }

export interface ReportPdfOptions {
  pages: HTMLElement[];
  filename: string;
  footerLeft: string;
  /** Bloque de firma que va al pie de TODAS las hojas (p. ej. Analista responsable · Fecha de reporte · Contrato). */
  signature?: { label: string; value: string; accent?: boolean }[];
  title?: string;
  /** Carpeta de las fuentes Roboto (por defecto /fonts/ del sitio). */
  fontBaseUrl?: string;
  /** 'blob' devuelve el archivo en vez de descargarlo (pruebas). */
  output?: 'save' | 'blob';
}

// ── Fuente ────────────────────────────────────────────────────────────────────
let fontCache: Promise<{ regular: string; bold: string }> | null = null;
const toBase64 = (buffer: ArrayBuffer) => {
  const bytes = new Uint8Array(buffer);
  let binary = '';
  for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(binary);
};
const loadFonts = (baseUrl = '/fonts/') => {
  fontCache ??= (async () => {
    const fetchFont = async (file: string) => {
      const res = await fetch(`${baseUrl}${file}`);
      if (!res.ok) throw new Error(`No se pudo cargar la fuente del PDF (${file}, HTTP ${res.status}).`);
      return res.arrayBuffer();
    };
    const [regular, bold] = await Promise.all([fetchFont('Roboto-Regular.ttf'), fetchFont('Roboto-Bold.ttf')]);
    const faces = [
      new FontFace(FONT, regular.slice(0), { weight: '1 549' }),
      new FontFace(FONT, bold.slice(0), { weight: '550 1000' }),
    ];
    await Promise.all(faces.map(face => face.load()));
    faces.forEach(face => document.fonts.add(face));
    return { regular: toBase64(regular), bold: toBase64(bold) };
  })();
  fontCache.catch(() => { fontCache = null; });
  return fontCache;
};

const EXPORT_STYLE_ID = 'finmonitor-pdf-export-style';
const enableExportLayout = () => {
  if (document.getElementById(EXPORT_STYLE_ID)) return;
  const style = document.createElement('style');
  style.id = EXPORT_STYLE_ID;
  style.textContent = `[data-pdf-exporting] .pdf-page, [data-pdf-exporting] .pdf-page *:not(svg):not(svg *) {
    font-family: '${FONT}' !important; font-style: normal !important; font-synthesis: none !important; }`;
  document.head.appendChild(style);
  document.documentElement.setAttribute('data-pdf-exporting', '');
};
const disableExportLayout = () => {
  document.documentElement.removeAttribute('data-pdf-exporting');
  document.getElementById(EXPORT_STYLE_ID)?.remove();
};
const nextFrame = () => new Promise<void>(resolve => requestAnimationFrame(() => resolve()));

// ── Colores (Tailwind 4 entrega oklch; el canvas lo resuelve a RGB) ──────────
const colorCache = new Map<string, RGBA | null>();
let colorCtx: CanvasRenderingContext2D | null = null;
const parseColor = (value: string): RGBA | null => {
  if (!value || value === 'transparent' || value === 'rgba(0, 0, 0, 0)') return null;
  const cached = colorCache.get(value);
  if (cached !== undefined) return cached;
  let result: RGBA | null = null;
  const rgb = value.match(/^rgba?\(\s*([\d.]+)[,\s]+([\d.]+)[,\s]+([\d.]+)(?:\s*[,/]\s*([\d.]+%?))?\s*\)$/);
  if (rgb) {
    const a = rgb[4] === undefined ? 1 : rgb[4].endsWith('%') ? parseFloat(rgb[4]) / 100 : parseFloat(rgb[4]);
    result = [Number(rgb[1]), Number(rgb[2]), Number(rgb[3]), a];
  } else {
    if (!colorCtx) {
      const canvas = document.createElement('canvas');
      canvas.width = canvas.height = 1;
      colorCtx = canvas.getContext('2d', { willReadFrequently: true });
    }
    if (colorCtx) {
      colorCtx.clearRect(0, 0, 1, 1);
      colorCtx.fillStyle = '#000';
      colorCtx.fillStyle = value;
      colorCtx.fillRect(0, 0, 1, 1);
      const d = colorCtx.getImageData(0, 0, 1, 1).data;
      result = [d[0], d[1], d[2], d[3] / 255];
    }
  }
  if (result && result[3] <= 0.01) result = null;
  colorCache.set(value, result);
  return result;
};

// ── Captura del DOM ──────────────────────────────────────────────────────────
const loadImage = (src: string) => new Promise<HTMLImageElement>((resolve, reject) => {
  const img = new Image();
  img.crossOrigin = 'anonymous';
  img.onload = () => resolve(img);
  img.onerror = () => reject(new Error('No se pudo cargar una imagen del reporte.'));
  img.src = src;
});

const SVG_STYLE_PROPS = ['fill', 'fill-opacity', 'stroke', 'stroke-width', 'stroke-opacity', 'stroke-dasharray', 'stroke-linecap', 'stroke-linejoin', 'opacity', 'font-size', 'font-weight', 'text-anchor', 'dominant-baseline', 'display', 'visibility'];
async function rasterizeSvg(svg: SVGSVGElement, width: number, height: number): Promise<string | null> {
  if (width < 1 || height < 1) return null;
  const clone = svg.cloneNode(true) as SVGSVGElement;
  const sourceNodes = [svg, ...Array.from(svg.querySelectorAll('*'))];
  const cloneNodes = [clone, ...Array.from(clone.querySelectorAll('*'))];
  sourceNodes.forEach((node, i) => {
    const target = cloneNodes[i] as SVGElement | undefined;
    if (!target) return;
    const cs = getComputedStyle(node);
    const declarations = SVG_STYLE_PROPS.map(prop => `${prop}:${cs.getPropertyValue(prop)}`).join(';');
    target.setAttribute('style', `${declarations};font-family:Arial,Helvetica,sans-serif`);
  });
  clone.setAttribute('xmlns', 'http://www.w3.org/2000/svg');
  clone.setAttribute('width', String(width));
  clone.setAttribute('height', String(height));
  const markup = new XMLSerializer().serializeToString(clone);
  const url = URL.createObjectURL(new Blob([markup], { type: 'image/svg+xml;charset=utf-8' }));
  try {
    const img = await loadImage(url);
    const scale = 3;
    const canvas = document.createElement('canvas');
    canvas.width = Math.ceil(width * scale);
    canvas.height = Math.ceil(height * scale);
    const ctx = canvas.getContext('2d');
    if (!ctx) return null;
    ctx.scale(scale, scale);
    ctx.drawImage(img, 0, 0, width, height);
    return canvas.toDataURL('image/png');
  } catch {
    return null;
  } finally {
    URL.revokeObjectURL(url);
  }
}

async function rasterizeImage(img: HTMLImageElement): Promise<{ data: string; format: 'PNG' | 'JPEG'; w: number; h: number } | null> {
  try {
    await img.decode().catch(() => undefined);
    const w = img.naturalWidth, h = img.naturalHeight;
    if (!w || !h) return null;
    const jpeg = /^data:image\/jpe?g/i.test(img.src);
    if (jpeg || /^data:image\/png/i.test(img.src)) return { data: img.src, format: jpeg ? 'JPEG' : 'PNG', w, h };
    const canvas = document.createElement('canvas');
    canvas.width = w; canvas.height = h;
    const ctx = canvas.getContext('2d');
    if (!ctx) return null;
    ctx.drawImage(await loadImage(img.src), 0, 0);
    return { data: canvas.toDataURL('image/png'), format: 'PNG', w, h };
  } catch {
    return null;
  }
}

const transformText = (value: string, transform: string) =>
  transform === 'uppercase' ? value.toUpperCase()
    : transform === 'lowercase' ? value.toLowerCase()
      : transform === 'capitalize' ? value.replace(/(^|\s)(\p{L})/gu, (_, s, c) => s + c.toUpperCase())
        : value;

async function capturePage(page: HTMLElement): Promise<PageModel> {
  const pageRect = page.getBoundingClientRect();
  const scale = pageRect.width / (page.offsetWidth || pageRect.width) || 1;
  const rel = (r: DOMRect | { top: number; bottom: number; left: number; right: number }) => ({
    top: (r.top - pageRect.top) / scale,
    bottom: (r.bottom - pageRect.top) / scale,
    left: (r.left - pageRect.left) / scale,
    right: (r.right - pageRect.left) / scale,
  });
  const ops: (Op | Promise<Op | null>)[] = [];
  const atoms: Span[] = [];
  const fineAtoms: Span[] = [];
  const tables: TableInfo[] = [];
  const range = document.createRange();
  const bigBox = PAGE_H_PX * 0.45;

  const pushText = (node: Text, cs: CSSStyleDeclaration, opacity: number) => {
    const raw = node.data;
    if (!raw.trim()) return;
    const color = parseColor(cs.color);
    if (!color) return;
    const size = parseFloat(cs.fontSize) || 12;
    const bold = (parseInt(cs.fontWeight, 10) || 400) >= 550;
    const charSpace = cs.letterSpacing === 'normal' ? 0 : parseFloat(cs.letterSpacing) || 0;
    const words: { text: string; rect: ReturnType<typeof rel>; glue: boolean }[] = [];
    const first = raw.search(/\S/), last = raw.search(/\S\s*$/) + 1;
    range.setStart(node, first);
    range.setEnd(node, last);
    const whole = Array.from(range.getClientRects()).filter(r => r.width > 0 && r.height > 0);
    if (!whole.length) return;
    if (whole.length === 1) {
      words.push({ text: raw.slice(first, last).replace(/\s+/g, ' '), rect: rel(whole[0]), glue: false });
    } else {
      const re = /\S+/g;
      let match: RegExpExecArray | null;
      while ((match = re.exec(raw))) {
        range.setStart(node, match.index);
        range.setEnd(node, match.index + match[0].length);
        const rects = Array.from(range.getClientRects()).filter(r => r.width > 0 && r.height > 0);
        if (rects.length === 1) words.push({ text: match[0], rect: rel(rects[0]), glue: false });
        else if (rects.length > 1) {
          for (let i = 0; i < match[0].length; i += 1) {
            range.setStart(node, match.index + i);
            range.setEnd(node, match.index + i + 1);
            const r = Array.from(range.getClientRects()).find(item => item.width > 0);
            if (r) words.push({ text: match[0][i], rect: rel(r), glue: i > 0 });
          }
        }
      }
    }
    let line: typeof words = [];
    const flush = () => {
      if (!line.length) return;
      const top = Math.min(...line.map(w => w.rect.top));
      const bottom = Math.max(...line.map(w => w.rect.bottom));
      const h = line[0].rect.bottom - line[0].rect.top;
      const text = transformText(line.map((w, i) => (i > 0 && !w.glue ? ' ' : '') + w.text).join(''), cs.textTransform);
      ops.push({ kind: 'text', top, bottom, x: line[0].rect.left, baseline: line[0].rect.top + h * ASCENT_RATIO, text, size, bold, color, charSpace, opacity });
      fineAtoms.push({ top, bottom });
      line = [];
    };
    words.forEach(word => {
      if (line.length && Math.abs(word.rect.top - line[line.length - 1].rect.top) > 2) flush();
      line.push(word);
    });
    flush();
  };

  const walk = (el: Element, parentOpacity: number, isRoot: boolean) => {
    const cs = getComputedStyle(el);
    if (cs.display === 'none' || (el as HTMLElement).dataset?.pdfSkip !== undefined) return;
    const opacity = parentOpacity * (parseFloat(cs.opacity) || (cs.opacity === '0' ? 0 : 1));
    if (opacity <= 0.01) return;
    const visible = cs.visibility !== 'hidden';
    const rect = el.getBoundingClientRect();
    const box = rel(rect);

    if (el instanceof SVGSVGElement) {
      if (!visible || rect.width < 1 || rect.height < 1) return;
      const span = { top: box.top, bottom: box.bottom };
      atoms.push(span); fineAtoms.push(span);
      const mark = el.dataset?.pdfMark;
      if (mark === 'check' || mark === 'cross') {
        const stroke = el.querySelector('path');
        const strokeStyle = stroke ? getComputedStyle(stroke) : cs;
        const color = parseColor(strokeStyle.stroke || cs.color) || [255, 255, 255, 1];
        const strokeUnits = parseFloat(stroke?.getAttribute('stroke-width') || '') || 2;
        // Trazos del atributo d (solo comandos M/L), en unidades del viewBox de 12.
        const d = stroke?.getAttribute('d') || '';
        const paths = d.split(/(?=M)/).map(part => (part.match(/-?[\d.]+/g) || []).map(Number))
          .map(nums => nums.reduce<[number, number][]>((pts, _, i) => (i % 2 ? pts : [...pts, [nums[i], nums[i + 1]]]), []))
          .filter(points => points.length > 1);
        ops.push({ kind: 'mark', ...box, mark, color, strokeUnits, opacity, paths: paths.length ? paths : MARK_PATHS[mark] });
        return;
      }
      ops.push(rasterizeSvg(el, rect.width / scale, rect.height / scale).then(data => data ? { kind: 'image', ...box, data, format: 'PNG', opacity } as ImageOp : null));
      return;
    }
    if (el instanceof HTMLImageElement) {
      if (!visible || rect.width < 1 || rect.height < 1) return;
      const span = { top: box.top, bottom: box.bottom };
      atoms.push(span); fineAtoms.push(span);
      ops.push(rasterizeImage(el).then(img => {
        if (!img) return null;
        const fit = Math.min((box.right - box.left) / img.w, (box.bottom - box.top) / img.h);
        const w = img.w * fit, h = img.h * fit;
        const left = box.left + ((box.right - box.left) - w) / 2, top = box.top + ((box.bottom - box.top) - h) / 2;
        return { kind: 'image', top, bottom: top + h, left, right: left + w, data: img.data, format: img.format, opacity } as ImageOp;
      }));
      return;
    }
    if (el instanceof HTMLCanvasElement) {
      if (!visible || rect.width < 1 || rect.height < 1) return;
      try { ops.push({ kind: 'image', ...box, data: el.toDataURL('image/png'), format: 'PNG', opacity }); atoms.push(box); } catch { /* lienzo protegido */ }
      return;
    }

    if (!isRoot && visible && rect.width > 0 && rect.height > 0) {
      const fill = parseColor(cs.backgroundColor);
      const borders: BoxOp['borders'] = {};
      (['top', 'right', 'bottom', 'left'] as const).forEach(side => {
        const width = parseFloat(cs.getPropertyValue(`border-${side}-width`)) || 0;
        const style = cs.getPropertyValue(`border-${side}-style`);
        const color = parseColor(cs.getPropertyValue(`border-${side}-color`));
        if (width > 0 && color && style !== 'none' && style !== 'hidden') borders[side] = { width, color };
      });
      if (fill || Object.keys(borders).length) {
        const radius = Math.min(parseFloat(cs.borderTopLeftRadius) || 0, (box.right - box.left) / 2, (box.bottom - box.top) / 2);
        ops.push({ kind: 'box', ...box, fill, borders, radius, opacity });
        if (box.bottom - box.top < bigBox && (fill || Object.keys(borders).length === 4)) atoms.push({ top: box.top, bottom: box.bottom });
      }
    }

    const tag = el.tagName;
    if (tag === 'TR') { atoms.push({ top: box.top, bottom: box.bottom }); fineAtoms.push({ top: box.top, bottom: box.bottom }); }
    if ((el as HTMLElement).dataset?.reportFigure !== undefined && box.bottom - box.top < PAGE_H_PX * 0.8) atoms.push({ top: box.top, bottom: box.bottom });
    if (tag === 'TABLE') {
      const head = (el as HTMLTableElement).tHead;
      const headRect = head && getComputedStyle(head).display !== 'none' ? rel(head.getBoundingClientRect()) : null;
      tables.push({ top: box.top, bottom: box.bottom, head: headRect && headRect.bottom > headRect.top ? { top: headRect.top, bottom: headRect.bottom } : null });
      const firstRow = (el as HTMLTableElement).tBodies[0]?.rows[0];
      if (headRect && firstRow) atoms.push({ top: headRect.top, bottom: rel(firstRow.getBoundingClientRect()).bottom });
    }
    if (/^H[1-4]$/.test(tag)) {
      const next = el.nextElementSibling;
      if (next) {
        const n = rel(next.getBoundingClientRect());
        const firstRow = next.tagName === 'TABLE' ? next.querySelector('tbody tr') || next.querySelector('tr') : null;
        const bottom = firstRow ? rel(firstRow.getBoundingClientRect()).bottom : Math.min(n.bottom, n.top + 48);
        if (bottom > box.top && bottom - box.top < PAGE_H_PX * 0.5) atoms.push({ top: box.top, bottom });
      }
    }

    el.childNodes.forEach(child => {
      if (child.nodeType === Node.TEXT_NODE) { if (visible) pushText(child as Text, cs, opacity); }
      else if (child.nodeType === Node.ELEMENT_NODE) walk(child as Element, opacity, false);
    });
  };

  walk(page, 1, true);
  const resolved = (await Promise.all(ops)).filter((op): op is Op => !!op);
  return { ops: resolved, atoms, fineAtoms, tables };
}

// ── Paginación ───────────────────────────────────────────────────────────────
function safeBreak(atoms: Span[], start: number, limit: number): number {
  let y = limit;
  for (let i = 0; i < 200; i += 1) {
    const crossing = atoms.filter(a => a.top < y - 0.5 && a.bottom > y + 0.5 && a.top > start + 1);
    if (!crossing.length) return y;
    y = Math.min(...crossing.map(a => a.top));
  }
  return y;
}

// scale < 1 reduce el bloque (portada que no cabe en A4); offsetX lo centra horizontalmente.
interface Segment { srcTop: number; srcBottom: number; destTop: number; scale?: number; offsetX?: number }
interface Sheet { segments: Segment[]; newPage: boolean }
const SECTION_GAP_PX = 30;
const MIN_CARRY_PX = 140;

// Reparte una sección en hojas. `carry` es la altura ya ocupada en la hoja actual
// (null = la sección empieza hoja nueva); las secciones cortas se encadenan.
function paginate(model: PageModel, carry: number | null, isFirstSection: boolean): { sheets: Sheet[]; usedBottom: number | null } {
  const content = model.ops.filter(op => op.kind !== 'box');
  if (!content.length) return { sheets: [], usedBottom: carry };
  const contentBottom = Math.max(...model.ops.map(op => op.bottom));
  const contentTop = Math.max(0, Math.min(...content.map(op => op.top)) - 4);
  const sheets: Sheet[] = [];
  // La portada siempre en una sola hoja A4: si no cabe, se reduce proporcionalmente (centrada).
  if (isFirstSection) {
    const avail = PAGE_H_PX - BOTTOM_PX;
    const k = contentBottom > avail ? avail / contentBottom : 1;
    return { sheets: [{ newPage: true, segments: [{ srcTop: 0, srcBottom: contentBottom + 1, destTop: 0, scale: k, offsetX: (PAGE_W_PX - PAGE_W_PX * k) / 2 }] }], usedBottom: contentBottom * k };
  }
  let start = isFirstSection ? 0 : contentTop;
  let destTop = isFirstSection ? 0 : carry !== null ? carry + SECTION_GAP_PX : CONT_TOP_PX;
  let newPage = carry === null || isFirstSection;
  let headAllowed = false;
  let usedBottom = 0;
  while (start < contentBottom - 0.5 && sheets.length < 500) {
    const table = headAllowed ? model.tables.find(t => t.head && t.head.bottom <= start + 0.5 && t.bottom > start + 1) : undefined;
    const head = table?.head || null;
    const headH = head ? head.bottom - head.top : 0;
    const avail = PAGE_H_PX - BOTTOM_PX - destTop - headH;
    let end = start + avail;
    if (end >= contentBottom) end = contentBottom + 0.5;
    else {
      let y = safeBreak(model.atoms, start, end);
      if (y - start < avail * 0.3) y = safeBreak(model.fineAtoms, start, end);
      if (y - start < avail * 0.1) y = end;
      end = y;
    }
    // Si al continuar en la hoja actual cabe muy poco, mejor empezar la sección en hoja nueva.
    if (!newPage && sheets.length === 0 && (avail < MIN_CARRY_PX * 2 || end - start < MIN_CARRY_PX)) {
      newPage = true;
      destTop = CONT_TOP_PX;
      continue;
    }
    sheets.push({
      newPage,
      segments: head
        ? [{ srcTop: head.top, srcBottom: head.bottom, destTop }, { srcTop: start, srcBottom: end, destTop: destTop + headH }]
        : [{ srcTop: start, srcBottom: end, destTop }],
    });
    usedBottom = destTop + headH + (Math.min(end, contentBottom) - start);
    newPage = true;
    destTop = CONT_TOP_PX;
    headAllowed = true;
    // Salta el espacio en blanco entre el corte y el siguiente contenido.
    const nextTops = content.filter(op => op.top >= end - 0.5).map(op => op.top);
    if (!nextTops.length) break;
    start = Math.max(end, Math.min(...nextTops) - 6);
  }
  return { sheets, usedBottom };
}

// ── Dibujo ───────────────────────────────────────────────────────────────────
function drawSegments(pdf: jsPDF, ops: Op[], segments: Segment[]) {
  const gstates = new Map<number, unknown>();
  let currentOpacity = 1;
  const setOpacity = (value: number) => {
    const v = Math.round(Math.max(0, Math.min(1, value)) * 100) / 100;
    if (v === currentOpacity) return;
    let gs = gstates.get(v);
    if (!gs) { gs = new (pdf as any).GState({ opacity: v, 'stroke-opacity': v }); gstates.set(v, gs); }
    pdf.setGState(gs as any);
    currentOpacity = v;
  };
  segments.forEach(seg => {
    const k = seg.scale ?? 1;
    const ox = seg.offsetX ?? 0;
    const x = (px: number) => (ox + px * k) * MM; // posición horizontal
    const L = (len: number) => len * k * MM;      // longitudes (ancho, alto, radios, grosores)
    const y = (px: number) => (seg.destTop + (px - seg.srcTop) * k) * MM;
    ops.forEach(op => {
      if (op.kind === 'box') {
        if (op.bottom <= seg.srcTop + 0.5 || op.top >= seg.srcBottom - 0.5) return;
        const top = Math.max(op.top, seg.srcTop), bottom = Math.min(op.bottom, seg.srcBottom);
        const clipped = top !== op.top || bottom !== op.bottom;
        const w = op.right - op.left, h = bottom - top;
        const b = op.borders;
        const uniform = !clipped && b.top && b.right && b.bottom && b.left
          && [b.right, b.bottom, b.left].every(s => s!.width === b.top!.width && s!.color.join() === b.top!.color.join());
        const radius = clipped ? 0 : op.radius;
        if (op.fill) {
          setOpacity(op.opacity * op.fill[3]);
          pdf.setFillColor(op.fill[0], op.fill[1], op.fill[2]);
          if (uniform) {
            pdf.setDrawColor(b.top!.color[0], b.top!.color[1], b.top!.color[2]);
            pdf.setLineWidth(L(b.top!.width));
          }
          const style = uniform ? 'FD' : 'F';
          if (radius > 0.5) pdf.roundedRect(x(op.left), y(top), L(w), L(h), L(radius), L(radius), style);
          else pdf.rect(x(op.left), y(top), L(w), L(h), style);
          if (uniform) return;
        } else if (uniform) {
          setOpacity(op.opacity * b.top!.color[3]);
          pdf.setDrawColor(b.top!.color[0], b.top!.color[1], b.top!.color[2]);
          pdf.setLineWidth(L(b.top!.width));
          const inset = b.top!.width / 2;
          if (radius > 0.5) pdf.roundedRect(x(op.left + inset), y(top + inset), L(w - 2 * inset), L(h - 2 * inset), L(radius), L(radius), 'S');
          else pdf.rect(x(op.left + inset), y(top + inset), L(w - 2 * inset), L(h - 2 * inset), 'S');
          return;
        }
        // Bordes individuales como franjas rellenas (exactas aunque sean gruesas).
        const band = (bx: number, by: number, bw: number, bh: number, border: Border) => {
          setOpacity(op.opacity * border.color[3]);
          pdf.setFillColor(border.color[0], border.color[1], border.color[2]);
          pdf.rect(x(bx), y(by), L(bw), L(bh), 'F');
        };
        if (b.top && top === op.top) band(op.left, op.top, w, b.top.width, b.top);
        if (b.bottom && bottom === op.bottom) band(op.left, op.bottom - b.bottom.width, w, b.bottom.width, b.bottom);
        if (b.left) band(op.left, top, b.left.width, h, b.left);
        if (b.right) band(op.right - b.right.width, top, b.right.width, h, b.right);
        return;
      }
      const center = (op.top + op.bottom) / 2;
      if (center < seg.srcTop || center >= seg.srcBottom) return;
      if (op.kind === 'mark') {
        const unit = (op.right - op.left) / 12;
        setOpacity(op.opacity * op.color[3]);
        pdf.setDrawColor(op.color[0], op.color[1], op.color[2]);
        pdf.setLineWidth(L(op.strokeUnits * unit));
        pdf.setLineCap('round');
        pdf.setLineJoin('round');
        op.paths.forEach(path => path.slice(1).forEach(([px, py], i) => {
          const [qx, qy] = path[i];
          pdf.line(x(op.left + qx * unit), y(op.top + qy * unit), x(op.left + px * unit), y(op.top + py * unit));
        }));
        return;
      }
      if (op.kind === 'image') {
        setOpacity(op.opacity);
        pdf.addImage(op.data, op.format, x(op.left), y(op.top), L(op.right - op.left), L(op.bottom - op.top), undefined, 'FAST');
        return;
      }
      setOpacity(op.opacity * op.color[3]);
      pdf.setFont(FONT, op.bold ? 'bold' : 'normal');
      pdf.setFontSize(op.size * PT * k);
      pdf.setTextColor(op.color[0], op.color[1], op.color[2]);
      pdf.text(op.text, x(op.x), y(op.baseline), { baseline: 'alphabetic', charSpace: op.charSpace ? L(op.charSpace) : undefined });
    });
  });
  setOpacity(1);
}

export async function exportReportPdf({ pages, filename, footerLeft, signature = [], title, fontBaseUrl, output = 'save' }: ReportPdfOptions): Promise<{ pageCount: number; blob?: Blob }> {
  if (!pages.length) throw new Error('No hay páginas visibles para exportar. Activa al menos una sección del reporte.');
  const [{ jsPDF: JsPDF }, fonts] = await Promise.all([import('jspdf'), loadFonts(fontBaseUrl)]);
  enableExportLayout();
  try {
    await document.fonts.ready;
    await nextFrame(); await nextFrame();
    const models: PageModel[] = [];
    for (const page of pages) models.push(await capturePage(page));

    const pdf = new JsPDF({ unit: 'mm', format: 'a4', orientation: 'portrait', compress: true });
    pdf.addFileToVFS('Roboto-Regular.ttf', fonts.regular);
    pdf.addFont('Roboto-Regular.ttf', FONT, 'normal');
    pdf.addFileToVFS('Roboto-Bold.ttf', fonts.bold);
    pdf.addFont('Roboto-Bold.ttf', FONT, 'bold');
    if (title) pdf.setProperties({ title, creator: 'FinMonitor' });

    let started = false;
    let carry: number | null = null;
    models.forEach((model, index) => {
        // Cada sección empieza en hoja nueva (Underwriting, Estados Financieros, etc. no se mezclan).
      const result = paginate(model, null, index === 0);
      result.sheets.forEach(sheet => {
        if (started && sheet.newPage) pdf.addPage('a4', 'portrait');
        started = true;
        drawSegments(pdf, model.ops, sheet.segments);
      });
      if (result.sheets.length) carry = result.usedBottom;
    });

    const total = pdf.getNumberOfPages();
    for (let i = 1; i <= total; i += 1) {
      pdf.setPage(i);
      const left = 36 * MM, right = PAGE_W_MM - 36 * MM;
      if (signature.length) {
        // Mismo bloque de firma que la portada: línea azul y columnas centradas.
        pdf.setFillColor(0, 24, 230);
        pdf.rect(left, PAGE_H_MM - 22, right - left, 0.55, 'F');
        const colW = (right - left) / signature.length;
        signature.forEach((col, index) => {
          const cx = left + colW * index + colW / 2;
          pdf.setFont(FONT, 'bold');
          pdf.setFontSize(6);
          pdf.setTextColor(148, 163, 184);
          pdf.text(col.label.toUpperCase(), cx, PAGE_H_MM - 17.2, { align: 'center', charSpace: 0.15 });
          pdf.setFontSize(9);
          if (col.accent) pdf.setTextColor(0, 102, 230); else pdf.setTextColor(51, 65, 85);
          const value = pdf.splitTextToSize(col.value || '—', colW - 4)[0] as string;
          pdf.text(value, cx, PAGE_H_MM - 12.6, { align: 'center' });
        });
      }
      pdf.setFont(FONT, 'normal');
      pdf.setFontSize(6.5);
      pdf.setTextColor(148, 163, 184);
      pdf.text(pdf.splitTextToSize(footerLeft, right - left - 30)[0] as string, left, PAGE_H_MM - 5.5);
      pdf.text(`Página ${i} de ${total}`, right, PAGE_H_MM - 5.5, { align: 'right' });
    }
    if (output === 'blob') return { pageCount: total, blob: pdf.output('blob') };
    pdf.save(filename);
    return { pageCount: total };
  } finally {
    disableExportLayout();
  }
}
