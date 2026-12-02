import { evaluateDefinedConcept } from './financialMetrics';
import { incomeStatementVerticalBase, incomeStatementVerticalValue } from './incomeStatementVertical';
import { readClientConcepts } from './clientConcepts';
// FinMonitor Export Utility — v2
// Excel: ExcelJS | PDF/PNG: html2canvas + jsPDF

import type jsPDF from 'jspdf';
import type {
  Client, Transaction, Covenant_DB, FinancialStatement_DB, LoanTape_DB, InstitutionalLiability_DB,
} from '../db/index';
import {
  buildCovenantAnalystInsight,
  evaluateFormula,
  evaluateCovenantForStatement,
  formulaLabel,
  getMetric,
  isPercentCovenant,
  metricLabels,
  prioritizedLatestCovenantPerformance,
  rawAccountKey,
  resolveCovenantThreshold,
  standardRatioFormula,
  standardRatios,
} from './financialMetrics';
import { resolveCovenantPeriod, covenantPeriodRules, type CovenantPeriodRule } from './covenantPeriodRules';
import { buildLoanTapeExportContexts, type LoanTapeExportContext } from './loanTapeAnalytics';
import {
  normalizeLoanTapeAnalystState,
  type LoanTapeWorkspaceBlock,
} from './loanTapeWorkspace';
import { parseFinancialNumber, parseNullableFinancialNumber } from './numberParsing';
import { deliverDownloadToReservedTarget, type ReservedDownloadTarget } from './browserDownload';
import { classifyBalanceSection, childrenTie, type BalanceLine } from './balanceHierarchy';
import { injectNativeCharts, type ChartSpec } from './xlsxCharts';
import { buildLoanTapeReportSheets } from './loanTapeReport';
import { buildLiabilitiesReportSheets } from './liabilitiesReport';
import { checkHierarchy } from './statementRules';
import { profileSourceColumns, type SourceTable } from './sourceColumns';
import { type ComplianceLog, monthsEndingAt, monthLabel as complianceMonthLabel } from './covenantCompliance';
import type { AssetLiabilityAnalysis } from './assetLiabilityAnalysis';
import { classifyAccount } from './accountClassification';
import { buildCockpitData, buildVintage, snapshotAnalysis, type CockpitData } from './loanTapeCockpit';

function hasMissingMonitoringInputs(formula: string, statement: FinancialStatement_DB, siblings: FinancialStatement_DB[] = []): boolean {
  return evaluateFormula(formula, statement, siblings) === null;
}

// ── Types ─────────────────────────────────────────────────────────────────────

export interface SheetDef {
  name: string;
  rows: (string | number | null | undefined | FormattedCell)[][];
  colWidths?: number[];
  outlineColumns?: number[];
  wrapColumns?: number[];
  // Green/red highlight for a numeric range — e.g. a validation row that should
  // read ~0 but isn't expected to hit exact zero (source PDFs round differently
  // sheet to sheet), so "within tolerance" is the real pass condition.
  conditionalFormats?: Array<{ ref: string; tolerance: number }>;
  // ExcelJS has no native chart-object support (confirmed: nothing in its type
  // defs or source beyond "don't break when a loaded file already has one") —
  // charts here are pre-rendered to PNG on a canvas and embedded as pictures.
  // col/row are 0-indexed anchor coordinates (ExcelJS image-anchor convention,
  // unlike the 1-indexed cell references used everywhere else in this file).
  images?: Array<{ base64: string; col: number; row: number; width: number; height: number }>;
  // Native (editable) Excel charts, injected after ExcelJS writes the file — see xlsxCharts.ts.
  charts?: ChartSpec[];
  // Explicit row styles (index = 0-based row) — overrides the title/header/data heuristics.
  rowKinds?: Array<'title' | 'subheading' | 'headers' | 'data' | 'total' | 'blank' | 'pad' | undefined>;
  hideGridlines?: boolean;
  // Explicit per-cell fill/font (1-indexed row/col), e.g. status pills (ALERTA / ATENCIÓN / BIEN).
  cellStyles?: Array<{ row: number; col: number; fill: string; font: string }>;
  // Native heat-map shading: white → colour as the value grows.
  colorScales?: Array<{ ref: string; color: string }>;
  tabColor?: string;
  freezeRows?: number;
}

export type VerticalBaseConfig = Record<string, string>;
export type TransactionNameMap = Record<string, string>;
export interface DefinedConcept {
  id: string;
  name: string;
  tokens: string[];
}

function formulaLabelsFromStatements(statements: FinancialStatement_DB[], concepts: DefinedConcept[] = []): Record<string, string> {
  const labels: Record<string, string> = { ...metricLabels };
  statements.forEach(stmt => {
    stmt.rawLineItems.forEach(item => {
      labels[`account:${rawAccountKey(item)}`] = item.name;
    });
  });
  concepts.forEach(concept => {
    labels[`concept:${concept.id}`] = concept.name;
  });
  return labels;
}

// ── Utilities ─────────────────────────────────────────────────────────────────

function todayStamp(): string {
  const d = new Date();
  return `${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, '0')}${String(d.getDate()).padStart(2, '0')}`;
}

function safeFilePart(value: string): string {
  return (value || 'Cliente')
    .replace(/[\\/:*?"<>|]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim() || 'Cliente';
}

function downloadBlob(blob: Blob, filename: string, target?: ReservedDownloadTarget) {
  const url = URL.createObjectURL(blob);
  const deliveredToReservedTarget = deliverDownloadToReservedTarget(target, url, filename);
  // Only fire our own <a download> click when the reserved popup tab didn't
  // already take delivery — otherwise both the popup's self-click script and
  // this one fire for the same blob/filename, downloading the file twice.
  if (deliveredToReservedTarget) {
    window.setTimeout(() => URL.revokeObjectURL(url), 300000);
    return;
  }
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.rel = 'noopener';
  a.style.display = 'none';
  document.body.appendChild(a);
  a.click();
  window.setTimeout(() => {
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
  }, 60000);
}

function downloadDataUrl(dataUrl: string, filename: string, target?: ReservedDownloadTarget) {
  const deliveredToReservedTarget = deliverDownloadToReservedTarget(target, dataUrl, filename);
  if (deliveredToReservedTarget) return;
  const a = document.createElement('a');
  a.href = dataUrl;
  a.download = filename;
  a.rel = 'noopener';
  a.style.display = 'none';
  document.body.appendChild(a);
  a.click();
  window.setTimeout(() => {
    document.body.removeChild(a);
  }, 1000);
}

async function loadExcelJS() {
  return (await import('exceljs')).default;
}

async function loadHtml2Canvas() {
  return (await import('html2canvas')).default;
}

async function loadJsPdf() {
  return (await import('jspdf')).default;
}

function fmtDate(iso: string): string {
  if (!iso) return '';
  const d = new Date(iso);
  return isNaN(d.getTime()) ? iso : d.toLocaleDateString('es-MX');
}

function periodYear(p: FinancialStatement_DB): number {
  return new Date(p.periodDate).getFullYear();
}

function periodMonth(p: FinancialStatement_DB): number {
  return new Date(p.periodDate).getMonth() + 1;
}

function monthLabel(p: FinancialStatement_DB): string {
  const d = new Date(p.periodDate);
  const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  if (isNaN(d.getTime())) return p.period || '';
  return `${months[d.getMonth()]}-${d.getFullYear()}`;
}

// ── PDF / PNG helpers ─────────────────────────────────────────────────────────

export function applyPdfStyles(clonedDoc: Document) {
  // Inline computed styles from the live DOM so oklch/color-mix resolve to rgb()
  try {
    const origEls = Array.from(document.querySelectorAll('*')) as HTMLElement[];
    const cloneEls = Array.from(clonedDoc.querySelectorAll('*')) as HTMLElement[];
    const limit = Math.min(origEls.length, cloneEls.length);
    for (let i = 0; i < limit; i++) {
      const clone = cloneEls[i];
      if (!('style' in clone)) continue;
      const cs = window.getComputedStyle(origEls[i]);
      const bg = cs.backgroundColor;
      const fg = cs.color;
      if (bg && bg !== 'rgba(0, 0, 0, 0)' && bg !== 'transparent') {
        (clone as HTMLElement).style.setProperty('background-color', bg, 'important');
      }
      if (fg && fg !== 'rgba(0, 0, 0, 0)') {
        (clone as HTMLElement).style.setProperty('color', fg, 'important');
      }
    }
  } catch (_) {}

  const style = clonedDoc.createElement('style');
  style.innerHTML = `
    * {
      -webkit-print-color-adjust: exact !important;
      print-color-adjust: exact !important;
      box-sizing: border-box !important;
      transform: none !important;
      transition: none !important;
      animation: none !important;
    }
    html, body { margin: 0 !important; padding: 0 !important; background: #ffffff !important; }
    .export-page {
      width: 1120px !important;
      max-width: 1120px !important;
      min-width: 1120px !important;
      background: #ffffff !important;
      border-radius: 0 !important;
      overflow: visible !important;
    }
    .export-page, .export-page * { font-family: Arial, Helvetica, sans-serif !important; }
    .export-page .recharts-wrapper,
    .export-page .recharts-surface {
      overflow: visible !important;
    }
    .export-page svg {
      max-width: none !important;
    }
    table td, table th { vertical-align: middle !important; line-height: 1.2 !important; }
    .shadow-2xl, .shadow-sm, .shadow-lg, .shadow-xl, .shadow-md { box-shadow: none !important; }
  `;
  clonedDoc.head.appendChild(style);
}

function canvasOpts(el: HTMLElement) {
  const minExportWidth = el.classList.contains('export-page') ? 1120 : 1;
  const width = Math.max(el.scrollWidth, el.offsetWidth, el.getBoundingClientRect().width, minExportWidth);
  const height = Math.max(el.scrollHeight, el.offsetHeight, el.getBoundingClientRect().height, 1);
  return {
    scale: 2, useCORS: true, logging: false, backgroundColor: '#ffffff',
    imageTimeout: 0,
    width,
    height,
    windowWidth: width,
    windowHeight: height,
    scrollX: 0,
    scrollY: 0,
    onclone: (clonedDoc: Document) => {
      applyPdfStyles(clonedDoc);
      const clonedEl = el.id ? clonedDoc.getElementById(el.id) : null;
      if (clonedEl) {
        clonedEl.style.width = `${width}px`;
        clonedEl.style.minWidth = `${width}px`;
        clonedEl.style.maxWidth = `${width}px`;
      }
    },
  } as const;
}

export async function exportToPng(el: HTMLElement, filename: string, target?: ReservedDownloadTarget): Promise<void> {
  const html2canvas = await loadHtml2Canvas();
  const canvas = await html2canvas(el, canvasOpts(el));
  downloadDataUrl(canvas.toDataURL('image/png'), `${filename}.png`, target);
}

// High-quality chart capture. Recharts renders a real <svg>; html2canvas re-lays-out
// its ResponsiveContainer during cloning and collapses it to width/height -1 (empty
// chart). So for any node containing an <svg> we serialize the already-rendered SVG
// and rasterize it crisply, redrawing a title + legend (which recharts renders as
// sibling HTML, outside the SVG) from data-* attributes. Non-SVG nodes (heatmaps,
// tables) fall back to html2canvas with a finite image timeout.
function svgCardToDataUrl(node: HTMLElement, svg: SVGSVGElement): Promise<string> {
  const title = node.getAttribute('data-title') || '';
  let legend: Array<{ label: string; color: string }> = [];
  try { legend = JSON.parse(node.getAttribute('data-legend') || '[]'); } catch { /* ignore */ }
  const rect = svg.getBoundingClientRect();
  const w = Math.round(rect.width || Number(svg.getAttribute('width')) || 520);
  const h = Math.round(rect.height || Number(svg.getAttribute('height')) || 300);
  const clone = svg.cloneNode(true) as SVGSVGElement;
  clone.setAttribute('xmlns', 'http://www.w3.org/2000/svg');
  clone.setAttribute('width', String(w));
  clone.setAttribute('height', String(h));
  const styleEl = document.createElementNS('http://www.w3.org/2000/svg', 'style');
  styleEl.textContent = 'text{font-family:system-ui,-apple-system,"Segoe UI",sans-serif}';
  clone.insertBefore(styleEl, clone.firstChild);
  const xml = new XMLSerializer().serializeToString(clone);
  const src = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(xml);

  const scale = 2, padSide = 12, padTop = title ? 32 : 12, legendH = legend.length ? 24 : 8;
  const cw = w + padSide * 2, ch = h + padTop + legendH + 6;
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => {
      const canvas = document.createElement('canvas');
      canvas.width = cw * scale; canvas.height = ch * scale;
      const ctx = canvas.getContext('2d');
      if (!ctx) { reject(new Error('no 2d ctx')); return; }
      ctx.scale(scale, scale);
      ctx.fillStyle = '#ffffff'; ctx.fillRect(0, 0, cw, ch);
      if (title) {
        ctx.fillStyle = '#334155';
        ctx.font = '800 12px system-ui,-apple-system,sans-serif';
        ctx.textBaseline = 'alphabetic';
        ctx.fillText(title.toUpperCase(), padSide, 20);
      }
      ctx.drawImage(img, padSide, padTop, w, h);
      if (legend.length) {
        let lx = padSide; const ly = padTop + h + 14;
        ctx.font = '600 11px system-ui,-apple-system,sans-serif'; ctx.textBaseline = 'middle';
        for (const it of legend) {
          ctx.fillStyle = it.color; ctx.fillRect(lx, ly - 5, 10, 10);
          ctx.fillStyle = '#475569'; ctx.fillText(it.label, lx + 14, ly);
          lx += 14 + ctx.measureText(it.label).width + 16;
        }
      }
      resolve(canvas.toDataURL('image/png'));
    };
    img.onerror = () => reject(new Error('svg rasterization failed'));
    img.src = src;
  });
}

async function captureNodeDataUrl(node: HTMLElement): Promise<string> {
  // Pick the LARGEST <svg> by rendered area — that's the recharts main plot. recharts
  // also emits tiny 14x14 legend-icon svgs (also class "recharts-surface"), so we must
  // compare areas rather than trust the class or DOM order, else we capture a thumbnail.
  const svgs = Array.from(node.querySelectorAll('svg')) as SVGSVGElement[];
  const surface = svgs.slice().sort((a, b) => {
    const ra = a.getBoundingClientRect(), rb = b.getBoundingClientRect();
    return (rb.width * rb.height) - (ra.width * ra.height);
  })[0];
  if (surface && surface.getBoundingClientRect().width > 40) return svgCardToDataUrl(node, surface);
  const html2canvas = await loadHtml2Canvas();
  const canvas = await html2canvas(node, { ...canvasOpts(node), imageTimeout: 15000 });
  return canvas.toDataURL('image/png');
}

// Base64 PNG (no download) — used to embed live charts into Excel.
export async function captureNodePng(el: HTMLElement): Promise<string> {
  return (await captureNodeDataUrl(el)).split(',')[1];
}

// PNG download of a chart node (SVG-aware). Used by the ChartCard "PNG" button.
export async function exportNodePng(el: HTMLElement, filename: string, target?: ReservedDownloadTarget): Promise<void> {
  downloadDataUrl(await captureNodeDataUrl(el), `${filename}.png`, target);
}

async function renderPage(el: HTMLElement, pdf: jsPDF, addPage = false): Promise<void> {
  const PW = 210, PH = 297;
  const html2canvas = await loadHtml2Canvas();
  const canvas = await html2canvas(el, canvasOpts(el));
  const pagePxHeight = Math.floor((canvas.width * PH) / PW);
  let sourceY = 0;
  let firstSlice = true;

  while (sourceY < canvas.height) {
    const sliceHeight = Math.min(pagePxHeight, canvas.height - sourceY);
    if (sliceHeight <= 0) break;
    const pageCanvas = document.createElement('canvas');
    pageCanvas.width = canvas.width;
    pageCanvas.height = sliceHeight;
    const ctx = pageCanvas.getContext('2d');
    if (!ctx) break;

    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, pageCanvas.width, pageCanvas.height);
    ctx.drawImage(canvas, 0, sourceY, canvas.width, sliceHeight, 0, 0, canvas.width, sliceHeight);

    if (addPage || !firstSlice) pdf.addPage();
    const imgData = pageCanvas.toDataURL('image/jpeg', 0.95);
    const imgH = (sliceHeight * PW) / canvas.width;
    pdf.addImage(imgData, 'JPEG', 0, 0, PW, imgH);

    sourceY += sliceHeight;
    firstSlice = false;
  }
}

export async function exportToPdf(pages: HTMLElement[], filename: string, target?: ReservedDownloadTarget): Promise<void> {
  if (!pages.length) return;
  const JsPDF = await loadJsPdf();
  const pdf = new JsPDF({ unit: 'mm', format: 'a4', orientation: 'portrait', compress: true });
  for (let i = 0; i < pages.length; i++) await renderPage(pages[i], pdf, i > 0);
  downloadBlob(pdf.output('blob'), `${todayStamp()} - ${safeFilePart(filename)}.pdf`, target);
}

// ── Excel writer (ExcelJS) ────────────────────────────────────────────────────

type RowKind = 'title' | 'subheading' | 'headers' | 'data' | 'total' | 'blank' | 'pad';

// Axcess brand palette (matches the Axcess Portal app — ax-deep/ax-blue/ax-cyan
// gradient, ink/muted text, ok green for totals).
const AX = {
  deep: '1430E6',
  blue: '1B5BF5',
  cyan: '16B7EA',
  ink: '0E1B3D',
  muted: '5D6B8A',
  line: 'E1E7F5',
  bg: 'F3F6FE',
  okFill: 'E4F7EC',
  ok: '128A48',
  dangerFill: 'FDECEB',
  danger: 'C2271C',
};

const XL = {
  title:      { bg: AX.deep, fg: 'FFFFFF', bold: true,  sz: 14, h: 28 },
  subheading: { bg: AX.bg,   fg: AX.deep,  bold: true,  sz: 10, h: 22 },
  headers:    { bg: AX.blue, fg: 'FFFFFF', bold: true,  sz: 9,  h: 19 },
  data:       { bg: 'FFFFFF', fg: AX.ink,  bold: false, sz: 9,  h: 15 },
  total:      { bg: AX.okFill, fg: AX.ink, bold: true,  sz: 9,  h: 16 },
  blank:      { bg: 'FFFFFF', fg: AX.ink,  bold: false, sz: 9,  h: 5  },
  pad:        { bg: 'FFFFFF', fg: AX.ink,  bold: false, sz: 9,  h: 20 },
};

function rowKind(row: SheetDef['rows'][number], ri: number, prev: RowKind): RowKind {
  if (row.every(c => c === null || c === undefined || c === '')) return 'blank';
  const first = row[0];
  const solo = row.slice(1).every(c => c === null || c === undefined || c === '');
  if (ri === 0 && solo && typeof first === 'string') return 'title';
  if (solo && typeof first === 'string' && (prev === 'blank' || prev === 'title' || prev === 'headers' || prev === 'total')) return 'subheading';
  // Total/subtotal rows (TOTAL ACTIVO, TOTAL PASIVO + CAPITAL, DIFERENCIA...,
  // INGRESOS TOTALES, etc.) — checked before the 'headers' heuristic below,
  // since a total row's formula cells are plain "=..." strings at this stage
  // (not yet converted to formula objects), so it can otherwise satisfy
  // "headers" purely by having several string-typed cells after a blank row.
  if (typeof first === 'string' && /^(total|suma|diferencia|ingresos totales)/i.test(first.trim())) return 'total';
  const filled = row.filter(c => c !== null && c !== undefined && c !== '');
  if (filled.length >= 3 && filled.every(c => typeof c === 'string') &&
      (prev === 'blank' || prev === 'subheading' || prev === 'title')) return 'headers';
  return 'data';
}

export async function exportToExcel(sheets: SheetDef[], filename: string, target?: ReservedDownloadTarget): Promise<void> {
  const buf = await buildWorkbookBuffer(sheets);
  downloadBlob(
    new Blob([buf], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }),
    `${todayStamp()} - ${safeFilePart(filename)}.xlsx`,
    target,
  );
}

export async function buildWorkbookBuffer(sheets: SheetDef[]): Promise<ArrayBuffer> {
  const ExcelJS = await loadExcelJS();
  const wb = new ExcelJS.Workbook();
  wb.creator = 'FinMonitor';
  wb.created = new Date();
  wb.calcProperties.fullCalcOnLoad = true;

  for (const sheet of sheets) {
    const ws = wb.addWorksheet(sheet.name.slice(0, 31));
    ws.properties.tabColor = { argb: 'FF' + (sheet.tabColor || (sheet.name.includes('Dashboard') ? AX.deep : AX.muted)) };
    const maxCols = Math.max(1, ...sheet.rows.map(r => r.length));
    const nCols = Math.max(maxCols, sheet.colWidths?.length ?? 0);

    ws.columns = Array.from({ length: nCols }, (_, i) => ({
      width: sheet.colWidths?.[i] ?? (i === 0 ? 34 : 14),
    }));
    // ExcelJS writes <pageSetUpPr> before <outlinePr> inside <sheetPr>; the schema requires the opposite order and Excel
    // reports the file as corrupt. Report sheets (fit-to-page) don't use outline groups, so they skip outlinePr.
    if (!sheet.hideGridlines) ws.properties.outlineProperties = { summaryBelow: false, summaryRight: false };
    if (sheet.hideGridlines) ws.pageSetup = { orientation: 'landscape', fitToPage: true, fitToWidth: 1, fitToHeight: 0 };
    (sheet.outlineColumns || []).forEach(col => {
      if (col >= 1 && col <= nCols) ws.getColumn(col).outlineLevel = 1;
    });

    let prev: RowKind = 'blank';
    let headerLabels: string[] = [];
    let firstHeaderRow = -1;

    for (let ri = 0; ri < sheet.rows.length; ri++) {
      const raw = sheet.rows[ri];
      const kind = sheet.rowKinds?.[ri] ?? rowKind(raw, ri, prev);
      const { bg, fg, bold, sz, h } = XL[kind];

      if (kind === 'headers') {
        headerLabels = raw.map(c => String(c ?? ''));
        if (firstHeaderRow < 0) firstHeaderRow = ri + 1;
      }

      const numFmtOverrides: Record<number, string> = {};
      const noteOverrides: Record<number, string> = {};
      const exRow = ws.addRow(raw.map((c, ci) => {
        if (c && typeof c === 'object' && (c as any).__fmtNum) {
          const { raw: inner, fmt, note, result } = c as unknown as FormattedCell;
          numFmtOverrides[ci + 1] = fmt;
          if (note) noteOverrides[ci + 1] = note;
          // `result` = valor ya calculado: Excel recalcula igual, pero los visores sin motor de cálculo lo muestran.
          if (typeof inner === 'string' && inner.startsWith('=')) return { formula: inner.slice(1), result: result ?? null } as any;
          // Empty numeric cells must be a TRUE blank (null), never '' — an empty
          // string is a text cell, which shows up blank but breaks =A+B math and
          // reads as "number stored as text" in a numeric column.
          return inner ?? null;
        }
        if (typeof c === 'string' && c.startsWith('=')) return { formula: c.slice(1), result: null } as any;
        return c ?? null;
      }));
      const wrappedLineCount = Math.max(1, ...(sheet.wrapColumns || []).map(col => {
        const value = String(raw[col - 1] ?? '');
        const width = sheet.colWidths?.[col - 1] ?? 14;
        return Math.ceil(value.length / Math.max(8, width * 1.25));
      }));
      exRow.height = (kind === 'data' || kind === 'total') ? Math.min(72, Math.max(h, wrappedLineCount * 14)) : h;

      exRow.eachCell({ includeEmpty: true }, (cell, col) => {
        if (col > nCols) return;
        cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF' + bg } };
        cell.font = { name: 'Arial', size: sz, bold, color: { argb: 'FF' + fg } };
        const isNum = typeof cell.value === 'number' || (typeof cell.value === 'object' && !!(cell.value as any)?.formula);
        cell.alignment = {
          vertical: 'middle',
          horizontal: (kind === 'title' || kind === 'subheading' || !isNum) ? 'left' : 'right',
          wrapText: sheet.wrapColumns?.includes(col) || false,
        };
        if (isNum && (kind === 'data' || kind === 'total')) {
          const lbl = (headerLabels[col - 1] ?? '').toUpperCase();
          const isPct = lbl.includes('%') || lbl.includes('VAR') || lbl.includes('VERT') || lbl === 'ROA' || lbl === 'ROE';
          cell.numFmt = isPct ? '0.0%' : '#,##0;[Red](#,##0);-';
        }
        if (numFmtOverrides[col]) cell.numFmt = numFmtOverrides[col];
        if (noteOverrides[col]) cell.note = noteOverrides[col];
        if (kind === 'headers') {
          cell.border = { bottom: { style: 'thin', color: { argb: 'FF' + AX.cyan } } };
          cell.alignment = { vertical: 'middle', horizontal: 'center', wrapText: true };
        }
        if (kind === 'data') {
          cell.border = { bottom: { style: 'hair', color: { argb: 'FFE2E8F0' } } };
        }
        if (kind === 'total') {
          cell.border = { top: { style: 'thin', color: { argb: 'FF' + AX.ok } }, bottom: { style: 'hair', color: { argb: 'FFE2E8F0' } } };
        }
      });

      if ((kind === 'title' || kind === 'subheading') && nCols > 1) {
        ws.mergeCells(ri + 1, 1, ri + 1, nCols);
        const cell = ws.getCell(ri + 1, 1);
        cell.font = { name: 'Arial', size: sz, bold, color: { argb: 'FF' + fg } };
        cell.alignment = { vertical: 'middle', horizontal: 'left' };
      }

      prev = kind;
    }

    if (sheet.freezeRows !== undefined) {
      ws.views = [{ state: sheet.freezeRows > 0 ? 'frozen' : 'normal', ySplit: sheet.freezeRows, showGridLines: !sheet.hideGridlines }];
    } else if (firstHeaderRow > 0) {
      ws.views = [{ state: 'frozen', ySplit: firstHeaderRow, xSplit: sheet.name.includes('Balance') || sheet.name.includes('Estado') ? 2 : 0, showGridLines: !sheet.hideGridlines }];
      ws.autoFilter = { from: { row: firstHeaderRow, column: 1 }, to: { row: firstHeaderRow, column: nCols } };
    } else if (sheet.hideGridlines) {
      ws.views = [{ showGridLines: false }];
    }

    (sheet.colorScales || []).forEach(({ ref, color }, i) => {
      ws.addConditionalFormatting({
        ref,
        rules: [{ type: 'colorScale', priority: 200 + i, cfvo: [{ type: 'num', value: 0 }, { type: 'max' }], color: [{ argb: 'FFFFFFFF' }, { argb: 'FF' + color }] } as any],
      });
    });

    (sheet.cellStyles || []).forEach(({ row, col, fill, font }) => {
      const cell = ws.getCell(row, col);
      cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF' + fill } };
      cell.font = { name: 'Arial', size: 9, bold: true, color: { argb: 'FF' + font } };
      cell.alignment = { vertical: 'middle', horizontal: 'center' };
    });

    (sheet.conditionalFormats || []).forEach(({ ref, tolerance }) => {
      // ExcelJS's CellIsOperators type only covers 'equal'/'greaterThan'/'lessThan'/'between',
      // so "outside tolerance" is expressed as an 'expression' rule instead of 'notBetween'.
      const topLeftCell = ref.split(':')[0];
      ws.addConditionalFormatting({
        ref,
        rules: [
          { type: 'cellIs', operator: 'between', formulae: [-tolerance, tolerance], priority: 1, style: { fill: { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF' + AX.okFill } } } },
          { type: 'expression', formulae: [`ABS(${topLeftCell})>${tolerance}`], priority: 2, style: { fill: { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF' + AX.dangerFill } } } },
        ],
      });
    });

    (sheet.images || []).forEach(img => {
      const imageId = wb.addImage({ base64: img.base64, extension: 'png' });
      ws.addImage(imageId, { tl: { col: img.col, row: img.row }, ext: { width: img.width, height: img.height } });
    });
  }

  let buf = (await wb.xlsx.writeBuffer()) as ArrayBuffer;
  const chartedSheets = sheets.filter(sh => sh.charts?.length).map(sh => ({ sheet: sh.name.slice(0, 31), charts: sh.charts! }));
  if (chartedSheets.length) buf = await injectNativeCharts(buf, chartedSheets);
  return buf;
}

// ── Sheet builders ────────────────────────────────────────────────────────────

// 1. FICHA CONTRACTUAL — from client + transactions + covenants
export function buildFichaContractual(
  client: Client,
  transactions: Transaction[],
  covenants: Covenant_DB[],
): SheetDef {
  const financial = covenants.filter(c => c.type === 'financial');
  const rows: SheetDef['rows'] = [
    ['FICHA CONTRACTUAL — ' + client.name.toUpperCase()],
    [],
    ['A. DATOS GENERALES DEL CRÉDITO'],
    ['Cliente', client.name],
    ['RFC', client.taxId || ''],
    ['Industria', client.industry || ''],
    ['Moneda', client.currency || 'MXN'],
    ['Línea Total', parseFinancialNumber(client.totalCreditValue)],
    ['Tipo de Crédito', (client.creditType || []).join(', ')],
    ['Nombre del Contrato', client.contractName || ''],
    ['Analista', client.analystName || ''],
    ['Frecuencia de Reporte', client.frequency || ''],
    [],
    ['B. TRANSACCIONES'],
    ['Nombre', 'Tipo', 'Monto', 'Moneda', 'Fecha Firma', 'Vencimiento'],
    ...transactions.map(t => [t.name, t.creditType, parseFinancialNumber(t.originalAmount), t.currency, fmtDate(t.signedAt), fmtDate(t.maturityAt)]),
    [],
    ['C. INDICADORES FINANCIEROS'],
    ['Covenant', 'Fórmula legible', 'Operador', 'Umbral'],
    ...financial.map(c => {
      const threshold = resolveCovenantThreshold(c);
      return [c.name, formulaLabel(c.formula || c.name, metricLabels), c.operator, threshold === null ? null : fmtNum(threshold, covenantNumFmt(c))];
    }),
    [],
    ['D. CALENDARIO DE DOCUMENTOS'],
    ['Documento', 'Periodicidad'],
    ['Loan Tape', 'Mensual — día 10'],
    ['Estados Financieros', 'Trimestral — 30 días después de cierre'],
    ['Buró de Crédito', 'Mensual — día 5'],
    ['Estados Financieros Anuales Auditados', 'Anual — 120 días después de cierre'],
  ];
  return {
    name: 'Ficha Contractual',
    rows,
    colWidths: [36, 24, 18, 18, 16, 16],
  };
}

function colName(n: number): string {
  let s = '';
  while (n > 0) {
    const m = (n - 1) % 26;
    s = String.fromCharCode(65 + m) + s;
    n = Math.floor((n - 1) / 26);
  }
  return s;
}

function normalizedPeriods(statements: FinancialStatement_DB[]) {
  const out = new Map<string, { label: string; stmt: FinancialStatement_DB }>();
  const sorted = [...statements].sort((a, b) => a.periodDate.localeCompare(b.periodDate));
  for (const stmt of sorted) {
    const base = monthLabel(stmt);
    const p = (stmt.period || '').toLowerCase();
    const suffix = /acum|acumul|ytd/.test(p) ? ' Acum' : /ltm|ttm/.test(p) ? ' LTM' : '';
    let label = `${base}${suffix}`;
    if (out.has(label) && suffix === '') {
      out.set(label, { label, stmt });
      continue;
    }
    if (out.has(label)) {
      let i = 2;
      while (out.has(`${label} ${i}`)) i++;
      label = `${label} ${i}`;
    }
    out.set(label, { label, stmt });
  }
  return Array.from(out.values());
}

function excelString(value: string) {
  return `"${value.replace(/"/g, '""')}"`;
}

function covenantDataRef(refKey: string, periodHeaderCell: string) {
  return `N(IFERROR(INDEX('Datos Covenant'!$D:$ZZ,MATCH(${excelString(refKey)},'Datos Covenant'!$A:$A,0),MATCH(${periodHeaderCell},'Datos Covenant'!$D$1:$ZZ$1,0)),0))`;
}

const COVENANT_METRIC_DEFS: Array<[string, string]> = [
  ['revenue', 'Ingresos'],
  ['interestIncome', 'Ingresos por intereses'],
  ['feeIncome', 'Ingresos por comisiones'],
  ['coreBusinessIncome', 'Ingresos core del negocio'],
  ['adjustedFinancialMargin', 'Margen financiero ajustado'],
  ['adjustedOperatingIncome', 'Utilidad operativa ajustada'],
  ['adminSellingOperatingExpenses', 'Gastos adm., venta y operación'],
  ['ebitda', 'EBITDA'],
  ['interestExpense', 'Gasto financiero'],
  ['netIncome', 'Utilidad neta'],
  ['currentAssets', 'Activo corriente'],
  ['currentLiabilities', 'Pasivo corriente'],
  ['totalDebt', 'Deuda total'],
  ['banksFundsShortTerm', 'Bancos y fondos CP'],
  ['banksFundsLongTerm', 'Bancos y fondos LP'],
  ['totalLiabilities', 'Total pasivo'],
  ['totalAssets', 'Total activo'],
  ['equity', 'Capital contable'],
  ['cash', 'Bancos / efectivo'],
  ['availableInvestments', 'Inversiones disponibles no comprometidas'],
  ['loanPortfolio', 'Cartera de crédito'],
  ['netPortfolio', 'Cartera neta'],
  ['managedPortfolio', 'Cartera administrada'],
  ['pastDuePortfolio', 'Cartera vencida'],
  ['loanLossReserves', 'Estimación preventiva'],
  ['productiveAssets', 'Activos productivos'],
];

function formulaRefKeys(formula: string): string[] {
  const f = (formula || '').trim();
  const refs = new Set<string>();
  if (f.startsWith('expr:')) {
    try {
      (JSON.parse(f.slice('expr:'.length)) as string[]).forEach(token => {
        if (token.startsWith('ref:')) refs.add(token.slice(4));
      });
    } catch {}
  } else if (f.startsWith('ratio:')) {
    const [num, den] = f.slice('ratio:'.length).split('/');
    if (num) refs.add(num);
    if (den) refs.add(den);
  } else {
    const low = f.toLowerCase();
    if (low.includes('deuda') && low.includes('ebitda')) ['totalDebt', 'ebitda'].forEach(ref => refs.add(ref));
    else if (low.includes('dscr') || (low.includes('ebitda') && low.includes('interes'))) ['ebitda', 'interestExpense'].forEach(ref => refs.add(ref));
    else if (low.includes('corriente')) ['currentAssets', 'currentLiabilities'].forEach(ref => refs.add(ref));
    else if (low.includes('liquidez inmediata')) ['cash', 'availableInvestments', 'currentLiabilities'].forEach(ref => refs.add(ref));
    else if (low.includes('roa')) ['netIncome', 'totalAssets'].forEach(ref => refs.add(ref));
    else if (low.includes('roe')) ['netIncome', 'equity'].forEach(ref => refs.add(ref));
    else if (low.includes('apalanc')) ['banksFundsShortTerm', 'banksFundsLongTerm', 'totalAssets'].forEach(ref => refs.add(ref));
    else if (low.includes('equity') || low.includes('capital')) ['totalDebt', 'equity'].forEach(ref => refs.add(ref));
  }
  return Array.from(refs);
}

function formulaToExcel(formula: string, periodHeaderCell: string): string {
  const f = (formula || '').trim();
  const ref = (key: string) => covenantDataRef(key, periodHeaderCell);
  if (f.startsWith('expr:')) {
    try {
      const tokens = JSON.parse(f.slice('expr:'.length)) as string[];
      const body = tokens.map(t => {
        if (t.startsWith('ref:')) return ref(t.slice(4));
        if (t.startsWith('num:')) return t.slice(4);
        return t;
      }).join('');
      return `=IFERROR(${body},"")`;
    } catch {
      return '=""';
    }
  }
  if (f.startsWith('ratio:')) {
    const [num, den] = f.slice('ratio:'.length).split('/');
    return num && den ? `=IFERROR(${ref(num)}/${ref(den)},"")` : '=""';
  }
  const low = f.toLowerCase();
  if (low.includes('deuda') && low.includes('ebitda')) return `=IFERROR(${ref('totalDebt')}/${ref('ebitda')},"")`;
  if (low.includes('dscr') || (low.includes('ebitda') && low.includes('interes'))) return `=IFERROR(${ref('ebitda')}/${ref('interestExpense')},"")`;
  if (low.includes('corriente')) return `=IFERROR(${ref('currentAssets')}/${ref('currentLiabilities')},"")`;
  if (low.includes('liquidez inmediata')) return `=IFERROR((${ref('cash')}+${ref('availableInvestments')})/${ref('currentLiabilities')},"")`;
  if (low.includes('roa')) return `=IFERROR(${ref('netIncome')}/${ref('totalAssets')},"")`;
  if (low.includes('roe')) return `=IFERROR(${ref('netIncome')}/${ref('equity')},"")`;
  if (low.includes('apalanc')) return `=IFERROR((${ref('banksFundsShortTerm')}+${ref('banksFundsLongTerm')})/${ref('totalAssets')},"")`;
  if (low.includes('equity') || low.includes('capital')) return `=IFERROR(${ref('totalDebt')}/${ref('equity')},"")`;
  return '=""';
}

function covenantDataRowMap(statements: FinancialStatement_DB[], concepts: DefinedConcept[] = []): Record<string, number> {
  const rows: Record<string, number> = {};
  let row = 2;
  COVENANT_METRIC_DEFS.forEach(([key]) => { rows[key] = row++; });

  const rawKeys = new Map<string, string>();
  const periods = normalizedPeriods(statements);
  periods.forEach(p => p.stmt.rawLineItems.forEach(item => rawKeys.set(`account:${rawAccountKey(item)}`, item.name)));
  Array.from(rawKeys.keys()).forEach(key => { rows[key] = row++; });
  concepts.forEach(concept => { rows[`concept:${concept.id}`] = row++; });
  return rows;
}

// Las referencias "del mes" restan el corte anterior, que en la hoja de datos no siempre es la columna contigua:
// se escribe el valor calculado por la app en lugar de una fórmula de celdas.
function covenantExcelValue(formula: string, dataCol: string, rowMap: Record<string, number>, stmt: FinancialStatement_DB, siblings: FinancialStatement_DB[]): string | number {
  if ((formula || '').includes('"ref:month:')) return evaluateFormula(formula, stmt, siblings) ?? '=""';
  return formulaToExcelCellRefs(formula, dataCol, rowMap);
}

function formulaToExcelCellRefs(formula: string, dataCol: string, rowMap: Record<string, number>): string {
  const f = (formula || '').trim();
  const ref = (key: string) => {
    const row = rowMap[key];
    return row ? `'Datos Covenant'!${dataCol}$${row}` : '0';
  };
  if (f.startsWith('expr:')) {
    try {
      const tokens = JSON.parse(f.slice('expr:'.length)) as string[];
      const body = tokens.map(t => {
        if (t.startsWith('ref:')) return ref(t.slice(4));
        if (t.startsWith('num:')) return t.slice(4);
        return t;
      }).join('');
      return `=IFERROR(${body},"")`;
    } catch {
      return '=""';
    }
  }
  if (f.startsWith('ratio:')) {
    const [num, den] = f.slice('ratio:'.length).split('/');
    return num && den ? `=IFERROR(${ref(num)}/${ref(den)},"")` : '=""';
  }
  const low = f.toLowerCase();
  if (low.includes('deuda') && low.includes('ebitda')) return `=IFERROR(${ref('totalDebt')}/${ref('ebitda')},"")`;
  if (low.includes('dscr') || (low.includes('ebitda') && low.includes('interes'))) return `=IFERROR(${ref('ebitda')}/${ref('interestExpense')},"")`;
  if (low.includes('corriente')) return `=IFERROR(${ref('currentAssets')}/${ref('currentLiabilities')},"")`;
  if (low.includes('liquidez inmediata')) return `=IFERROR((${ref('cash')}+${ref('availableInvestments')})/${ref('currentLiabilities')},"")`;
  if (low.includes('roa')) return `=IFERROR(${ref('netIncome')}/${ref('totalAssets')},"")`;
  if (low.includes('roe')) return `=IFERROR(${ref('netIncome')}/${ref('equity')},"")`;
  if (low.includes('apalanc')) return `=IFERROR((${ref('banksFundsShortTerm')}+${ref('banksFundsLongTerm')})/${ref('totalAssets')},"")`;
  if (low.includes('equity') || low.includes('capital')) return `=IFERROR(${ref('totalDebt')}/${ref('equity')},"")`;
  return '=""';
}

function textFormula(value: string) {
  return value.startsWith('=') ? `'${value}` : value;
}

// exportToExcel's generic styling picks a cell's numFmt from its COLUMN HEADER
// (does the header say "%"/"VAR"/"VERT"/"ROA"/"ROE"?). That works for tables
// where every row in a column shares one unit, but covenant tables put a
// different covenant — percent, ratio, or multiple — in every row of the same
// period column, so the header can't tell you the row's actual scale. Wrapping
// a value (or formula string) in fmtNum() forces its numFmt explicitly,
// overriding the column-header guess for just that cell.
interface FormattedCell {
  __fmtNum: true;
  raw: string | number | null;
  fmt: string;
  note?: string;
  result?: number | string | null;
}
function fmtNum(raw: string | number | null, fmt: string, note?: string): FormattedCell {
  return { __fmtNum: true, raw, fmt, note };
}
function covenantNumFmt(cov: Covenant_DB) {
  return isPercentCovenant(cov) ? '0.0%' : '#,##0.00;[Red](#,##0.00);-';
}

function covenantOperatorLabel(operator: Covenant_DB['operator']) {
  if (operator === 'gt') return '>';
  if (operator === 'gte') return '>=';
  if (operator === 'lt') return '<';
  if (operator === 'lte') return '<=';
  return '';
}

function covenantIsMinimum(operator: Covenant_DB['operator']) {
  return operator === 'gt' || operator === 'gte';
}

function covenantCompareFormula(actualCell: string, limitCell: string, operator: Covenant_DB['operator']) {
  const compare =
    operator === 'gt' ? `${actualCell}>${limitCell}` :
    operator === 'gte' ? `${actualCell}>=${limitCell}` :
    operator === 'lt' ? `${actualCell}<${limitCell}` :
    operator === 'lte' ? `${actualCell}<=${limitCell}` :
    'TRUE';
  return `=IF(OR(NOT(ISNUMBER(${actualCell})),NOT(ISNUMBER(${limitCell}))),"",IF(${compare},"CUMPLE","INCUMPLE"))`;
}

function covenantScheduledCompareFormula(actualCell: string, limitCell: string, effective: Covenant_DB, rule?: CovenantPeriodRule) {
  const comparison = covenantCompareFormula(actualCell, limitCell, effective.operator);
  if (!rule) return comparison;
  const second = rule.level2 ? resolveCovenantThreshold({ ...effective, threshold: rule.level2 }) : null;
  const breach = second === null ? '"INCUMPLE"' : `IF(${actualCell}${covenantOperatorLabel(effective.operator)}${second},"INCUMPLE NIVEL 1","INCUMPLE NIVEL 2")`;
  return comparison.replace('"INCUMPLE"', breach).replace('"CUMPLE"', `IF(${limitCell}=0,"CUMPLE",IF(ABS((${actualCell}-${limitCell})/${limitCell})<0.15,"ALERTA","CUMPLE"))`);
}

function covenantCushionFormula(actualCell: string, limitCell: string, operator: Covenant_DB['operator']) {
  const body = covenantIsMinimum(operator) ? `${actualCell}-${limitCell}` : `${limitCell}-${actualCell}`;
  return `=IF(OR(NOT(ISNUMBER(${actualCell})),NOT(ISNUMBER(${limitCell}))),"",${body})`;
}

function nrm(v: string) {
  return v.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9]+/g, ' ').trim();
}

function nkey(v: string) {
  return v.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9]+/g, '');
}

function rawValue(stmt: FinancialStatement_DB, account: string, type: 'balance_general' | 'estado_resultados') {
  return (stmt.rawLineItems || []).find(l => l.name === account && ((l.statementType || 'balance_general') === type))?.value ?? null;
}

function orderedAccounts(statements: FinancialStatement_DB[], type: 'balance_general' | 'estado_resultados') {
  const set = new Set<string>();
  statements.forEach(s => (s.rawLineItems || []).forEach(li => {
    const liType = li.statementType || 'balance_general';
    if (liType === type) set.add(li.name);
  }));
  return Array.from(set);
}

function mappedFieldFor(statements: FinancialStatement_DB[], key: string): string {
  for (const stmt of statements) {
    const found = (stmt.extraAccounts || []).find(a => a.key === key);
    if (found?.label) return found.label;
  }
  return '';
}

function exportSegment(item: FinancialStatement_DB['rawLineItems'][number]) {
  return classifyAccount(item.statementType || 'otro', item.name || '', item.sectionPath);
}

function accountSortRank(name: string, segment: string) {
  const n = nkey(name);
  if (segment === 'ACTIVO') {
    if (/(efectivo|caja|banco|disponibilidad)/.test(n)) return 10;
    if (/(inversion|valores)/.test(n)) return 20;
    if (/(cliente|cuentas?porcobrar|cxc|derechodecobro|cartera|credito|vigente|vencida)/.test(n)) return 30;
    if (/(estimacion|reserva|preventiva|deterioro)/.test(n)) return 35;
    if (/(inventario|iva|impuestoacreditable|pagosanticipados|anticipo)/.test(n)) return 40;
    if (/(propiedad|inmueble|mobiliario|equipo|activo fijo|activofijo)/.test(n)) return 60;
    if (/(intangible|software|deposito|garantia|diferido)/.test(n)) return 70;
    if (/(total|suma)/.test(n)) return 99;
    return 50;
  }
  if (segment === 'PASIVO') {
    if (/(proveedor|cuentas?porpagar|cxp|acreedor)/.test(n)) return 10;
    if (/(impuesto|seguro|social|imss|isr|iva|ptu|provision)/.test(n)) return 20;
    if (/(deuda|prestamo|credito|banco|linea|bursatil|arrendamiento)/.test(n)) return 30;
    if (/(largo|nocorriente|nocirculante)/.test(n)) return 60;
    if (/(total|suma)/.test(n)) return 99;
    return 40;
  }
  if (segment === 'CAPITAL') {
    if (/(capitalsocial|capital)/.test(n)) return 10;
    if (/(prima|reserva)/.test(n)) return 20;
    if (/(resultado|utilidad|perdida|retenida|acumulada)/.test(n)) return 30;
    if (/(total|suma)/.test(n)) return 99;
    return 50;
  }
  if (segment === 'Estado de Resultados') {
    if (/(ingreso|venta)/.test(n) && !/(otro|gasto)/.test(n)) return 10;
    if (/(costo)/.test(n)) return 20;
    if (/(utilidadbruta|margenbruto|margenfinanciero)/.test(n)) return 30;
    if (/(gasto|administracion|venta|operativo|nomina|sueldo|depreciacion|amortizacion)/.test(n)) return 40;
    if (/(utilidadoperativa|resultadooperativo|resultadodeoperacion|perdidadeoperacion|utilidaddeoperacion|ebitda)/.test(n)) return 50;
    if (/(otroingreso|otrosingresos|otrogasto|otrosgastos|financiamiento|interes)/.test(n)) return 60;
    if (/(antesdeimpuesto|antesdeisr)/.test(n)) return 70;
    if (/(impuesto|isr|ptu)/.test(n)) return 80;
    if (/(utilidadneta|resultadoneto|perdidaneta)/.test(n)) return 99;
    return 65;
  }
  return 50;
}

// Broader than the rank-10 "primary income" bucket in accountSortRank: also
// counts secondary/other income lines (e.g. "Otros ingresos por intereses")
// so INGRESOS TOTALES doesn't silently drop real revenue. Still excludes
// anything gasto-flavored and every subtotal/result line (Margen Financiero,
// Resultado de Operación, Resultado Neto, etc. never contain "ingreso"/"venta").
function isIncomeStatementRevenueLine(name: string) {
  const n = nkey(name);
  return /(ingreso|venta)/.test(n) && !/(gasto)/.test(n);
}

function rawValueByKey(stmt: FinancialStatement_DB, key: string) {
  const item = stmt.rawLineItems.find(i => `${i.statementType || 'otro'}||${i.name}` === key);
  return item?.value ?? null;
}

function verticalBaseValue(stmt: FinancialStatement_DB, segment: string, bases: VerticalBaseConfig = {}, concepts: DefinedConcept[] = []) {
  const find = (names: string[]) => stmt.rawLineItems.find(i => {
    const n = nkey(i.name);
    return names.some(name => n.includes(nkey(name)));
  })?.value ?? null;
  const totalAssets = stmt.mappedData.totalAssets || find(['suma del activo', 'total activo', 'activos totales']);
  if (segment === 'ACTIVO' || segment === 'PASIVO' || segment === 'CAPITAL' || segment === 'Balance General sin clasificar') {
    return totalAssets;
  }

  if (segment === 'Estado de Resultados') return incomeStatementVerticalValue(stmt, bases[segment] || '', concepts);
  const customKey = bases[segment];
  if (customKey) {
    const concept = customKey.startsWith('concept:') ? concepts.find(c => c.id === customKey.slice('concept:'.length)) : undefined;
    const custom = concept ? evaluateDefinedConcept(concept, stmt) : rawValueByKey(stmt, customKey);
    if (custom !== null) return custom;
  }
  return null;
}

function valueColForAnalysisPeriod(periodIndex: number) {
  return 3 + periodIndex * 2;
}

function verticalColForAnalysisPeriod(periodIndex: number) {
  return 4 + periodIndex * 2;
}

function horizontalDeltaCol(periodCount: number, priorPeriodIndex: number) {
  return 3 + periodCount * 2 + priorPeriodIndex * 2;
}

function isBalanceTotalAccount(name: string, segment: string) {
  if (segment === 'Estado de Resultados') return false;
  const n = nkey(name);
  // Mexican balance sheets commonly report a second tier of subtotal under
  // CAPITAL (Capital Contribuido / Capital Ganado, per NIF B-6) without the
  // word "total" appearing anywhere in the label. Left unexcluded, these get
  // summed as a "detail" row alongside the very rows that already make them
  // up — e.g. Capital Contribuido = Capital Social + Aportaciones — silently
  // doubling that portion of TOTAL CAPITAL CONTABLE.
  if (/(capitalcontribuido|capitalganado)/.test(n)) return true;
  return /(total|suma)/.test(n);
}

// True when the line IS the source's own grand total for the given section
// (e.g. "TOTAL ACTIVO"). Used by the faithful CNBV renderer to place the
// section total on the source's own line rather than a synthesized SUM.
function isSectionGrandTotalName(name: string, section: string): boolean {
  const n = nkey(name);
  if (isCombinedGrandTotalName(name)) return false;
  if (section === 'ACTIVO') return /^(totalactivo|sumadelactivo|activostotales)/.test(n);
  if (section === 'PASIVO') return /^(totalpasivo|sumadelpasivo|pasivototal)/.test(n) && !/capital|patrimonio/.test(n);
  if (section === 'CAPITAL') return /(totalcapitalcontable|totalcapital|sumadelcapital|totalpatrimonio|totaldelcapital)/.test(n) && !/pasivo/.test(n);
  return false;
}

// "TOTAL PASIVO Y CAPITAL CONTABLE" style lines — the grand-grand total that
// equals TOTAL ACTIVO. Redundant with the balance-check row, and misclassified
// by name, so the faithful renderer drops it from display.
function isCombinedGrandTotalName(name: string): boolean {
  const n = nkey(name);
  return /totalpasivoycapital|totalpasivomascapital|sumapasivoycapital|totaldepasivoycapital/.test(n);
}

function totalLabelForSection(section: string) {
  if (section === 'ACTIVO') return 'TOTAL ACTIVO';
  if (section === 'PASIVO') return 'TOTAL PASIVO';
  if (section === 'CAPITAL') return 'TOTAL CAPITAL CONTABLE';
  if (section === 'Estado de Resultados') return 'INGRESOS TOTALES';
  return `TOTAL ${section.toUpperCase()}`;
}

function sumFormulaForRows(rowNumbers: number[], valueCol: number) {
  if (!rowNumbers.length) return null;
  return `=SUM(${rowNumbers.map(row => `${colName(valueCol)}${row}`).join(',')})`;
}

// Live SUM formulas are only trustworthy when the detail rows they add up are
// a genuinely non-overlapping partition of the section. isBalanceTotalAccount
// catches the common case ("total"/"suma" in the label), but a source can
// still report a second-tier subtotal under a label that says neither — e.g.
// "Capital Contribuido" already equals "Capital Social" + "Aportaciones", so
// summing all three double-counts. There's no way to enumerate every such
// label a source document might use, so this is the safety net: numerically
// pre-check the sum against the source's own reported total, and if they
// disagree by more than rounding-level noise, trust the source's figure
// instead of a formula that's very likely double-counting something.
function numericDetailSum(stmt: FinancialStatement_DB, detailKeys: string[]): number | null {
  const values = detailKeys.map(key => rawValueByKey(stmt, key)).filter((v): v is number => v !== null);
  return values.length ? values.reduce((sum, v) => sum + v, 0) : null;
}

function sumLooksTrustworthy(numericSum: number | null, base: number | null): boolean {
  if (numericSum === null || base === null) return true;
  const diff = Math.abs(numericSum - base);
  return diff <= Math.max(1000, Math.abs(base) * 0.01);
}

// The total cell is always a live =SUM of the classified detail rows. When
// that sum diverges from the figure the source EFF actually reported, flag it
// on the cell (as an Excel note) — the gap is exactly what an analyst needs to
// go reconcile, but the total itself stays a real, auditable sum rather than a
// hardcoded number. The full extracted-vs-summed breakdown lives in the
// Auditoría module.
function divergenceNote(reference: number | null, numericSum: number | null): string | undefined {
  if (reference === null || numericSum === null) return undefined;
  const gap = reference - numericSum;
  if (Math.abs(gap) <= Math.max(1000, Math.abs(reference) * 0.01)) return undefined;
  const formatted = Math.abs(gap).toLocaleString('es-MX', { maximumFractionDigits: 0 });
  const referenceFormatted = reference.toLocaleString('es-MX', { maximumFractionDigits: 0 });
  const direction = gap > 0
    ? `faltan aprox. $${formatted} por clasificar (revisa la hoja "Cuentas Sin Clasificar")`
    : `hay aprox. $${formatted} de más, posible doble conteo`;
  return `Este total es la SUMA en vivo de las cuentas clasificadas de arriba. El EFF de origen reportó $${referenceFormatted}: respecto a esa cifra ${direction}. Reconcilia la diferencia en la pestaña Auditoría del cliente.`;
}

// The section total the source EFF itself reported (the "TOTAL ACTIVO" /
// "TOTAL PASIVO" / "TOTAL CAPITAL CONTABLE" line), read straight from the raw
// items. In CNBV/audited SOFOM statements this figure is authoritative and
// frequently CANNOT be reconstructed by summing the visible detail lines: the
// source mixes leaves, subtotals and net-of-contra lines in one flat list
// (e.g. "CARTERA DE CREDITO (NETO)" already nets "ESTIMACIÓN PREVENTIVA", and
// a lone "TOTAL INVERSIONES EN VALORES" has no detail beneath it), so a naive
// SUM double-counts some rows and drops others. Returns null when the source
// didn't report an explicit total for the section.
// Section grand totals (TOTAL ACTIVO / PASIVO / CAPITAL) are picked by the accounting identity, not by wording.
// "Total Pasivo circulante" starts with "total pasivo" and "SUMA EL PASIVO" doesn't match any pattern, so wording alone
// took a subtotal as the pasivo total (a fake gap and a fake balance mismatch). Rule: among the total-like lines of each
// section, choose the combination where Activo = Pasivo + Capital; if none closes, fall back to the extracted mapped values
// and then to the largest candidate.
function pickSectionTotals(stmt: FinancialStatement_DB): { activo: number | null; pasivo: number | null; capital: number | null } {
  const cands: Record<'ACTIVO' | 'PASIVO' | 'CAPITAL', number[]> = { ACTIVO: [], PASIVO: [], CAPITAL: [] };
  for (const it of stmt.rawLineItems || []) {
    if (typeof it.value !== 'number' || (it.statementType || 'balance_general') !== 'balance_general') continue;
    const n = nkey(it.name);
    if (!/(total|suma)/.test(n) || isCombinedGrandTotalName(it.name)) continue;
    const seg = exportSegment(it);
    if (seg === 'ACTIVO' || seg === 'PASIVO' || seg === 'CAPITAL') cands[seg].push(it.value);
  }
  const mapped = stmt.mappedData || ({} as FinancialStatement_DB['mappedData']);
  const A = [...new Set([...(mapped.totalAssets ? [mapped.totalAssets] : []), ...cands.ACTIVO])];
  const C = [...new Set([...(mapped.equity ? [mapped.equity] : []), ...cands.CAPITAL])];
  const P = cands.PASIVO;
  const close = (x: number, y: number) => Math.abs(x - y) <= Math.max(1, Math.abs(x) * 0.0001);
  for (const a of A) for (const c of C) {
    const p = P.find(v => close(v, a - c));
    if (p !== undefined) return { activo: a, pasivo: p, capital: c };
  }
  const activo = mapped.totalAssets || (A.length ? A.reduce((m, v) => (Math.abs(v) > Math.abs(m) ? v : m), A[0]) : null);
  const capital = mapped.equity || (C.length ? C[C.length - 1] : null);
  const pasivo = P.length ? P.reduce((m, v) => (Math.abs(v) > Math.abs(m) ? v : m), P[0]) : (activo !== null && capital !== null ? activo - capital : null);
  return { activo: activo || null, pasivo, capital: capital || null };
}

function reportedSectionTotal(stmt: FinancialStatement_DB, section: string): number | null {
  const match = (include: RegExp, exclude?: RegExp) => {
    for (const it of stmt.rawLineItems || []) {
      const n = nkey(it.name);
      if (exclude && exclude.test(n)) continue;
      if (include.test(n) && typeof it.value === 'number') return it.value;
    }
    return null;
  };
  if (section === 'ACTIVO' || section === 'PASIVO' || section === 'CAPITAL') {
    const picked = pickSectionTotals(stmt);
    const value = section === 'ACTIVO' ? picked.activo : section === 'PASIVO' ? picked.pasivo : picked.capital;
    if (value !== null) return value;
  }
  if (section === 'ACTIVO') return match(/^(totalactivo|sumadelactivo|activostotales)/, /pasivo|capital|patrimonio/);
  if (section === 'PASIVO') return match(/^(totalpasivo|sumadelpasivo|pasivototal)/, /capital|patrimonio/);
  if (section === 'CAPITAL') return match(/(totalcapitalcontable|totalcapital|sumadelcapital|totalpatrimonio|totaldelcapital)/, /pasivo/);
  return null;
}

// Note for the case where the itemized SUM can't reconstruct the source's
// reported total, so the reported figure is used for the total row instead.
function reportedTotalNote(reported: number, numericSum: number | null): string | undefined {
  // Only annotate when the itemized lines genuinely don't re-sum to the
  // reported total; when they reconcile, the reported figure needs no caveat.
  if (numericSum === null) return undefined;
  const gapValue = Math.abs(reported - numericSum);
  if (gapValue <= Math.max(1000, Math.abs(reported) * 0.01)) return undefined;
  const reportedFormatted = reported.toLocaleString('es-MX', { maximumFractionDigits: 0 });
  const gap = gapValue.toLocaleString('es-MX', { maximumFractionDigits: 0 });
  return `Total reportado por el EFF de origen ($${reportedFormatted}). Las cuentas de detalle suman aprox. $${gap} distinto — típico en estados dictaminados (CNBV) que reportan subtotales y líneas netas que no se re-suman línea por línea. Desglose en la pestaña Auditoría.`;
}

function totalValueForSection(
  stmt: FinancialStatement_DB,
  section: string,
  valueCol: number,
  detailRows: number[],
  detailKeys: string[],
  bases: VerticalBaseConfig = {},
  concepts: DefinedConcept[] = [],
): { value: string | number | null; note?: string } {
  // Preference order for the total:
  //   1. Live =SUM(detail) when it actually reconstructs the source's own
  //      reported total (auditable by clicking, per the financial-consolidator
  //      rule) — the normal case for flat statements like the SOFOM management
  //      accounts.
  //   2. The source's reported total when the SUM can't reconstruct it — the
  //      normal case for CNBV/audited statements whose flat item list mixes
  //      leaves, subtotals and net-of-contra lines (summing them double-counts
  //      or drops figures). A correct reported total beats a wrong live sum.
  //   3. The derived reference (mapped totals) only when the source reported no
  //      explicit total line.
  const detailSum = sumFormulaForRows(detailRows, valueCol);
  const numericSum = numericDetailSum(stmt, detailKeys);

  // The section's OWN total the source explicitly reported (null if it didn't).
  const reported = reportedSectionTotal(stmt, section);

  // Reference figure for annotating / falling back — the reported line when
  // present, otherwise derived from mapped data. (verticalBaseValue() is the
  // %-vertical denominator — always TOTAL ACTIVO — so it is NOT this section's
  // total; only the ACTIVO branch may use it.)
  let reference = reported;
  if (reference === null) {
    if (section === 'PASIVO') {
      const totalAssets = reportedSectionTotal(stmt, 'ACTIVO') ?? verticalBaseValue(stmt, 'ACTIVO', bases, concepts);
      const equity = reportedSectionTotal(stmt, 'CAPITAL') ?? stmt.mappedData.equity ?? null;
      reference = totalAssets !== null && equity !== null ? totalAssets - equity : null;
    } else if (section === 'CAPITAL') {
      reference = stmt.mappedData.equity || null;
    } else {
      // ACTIVO, Estado de Resultados, and any other single-total section.
      reference = verticalBaseValue(stmt, section, bases, concepts);
    }
  }

  // When the source reported an explicit total for this section, it is
  // authoritative — use it verbatim so the balance check ties reported-vs-
  // reported and cuadra to the peso (a within-tolerance SUM still carries the
  // source's own per-section rounding and would leave the balance a few pesos
  // off). If the reported totals themselves don't cuadrar, the DIFERENCIA row
  // surfaces that honestly rather than hiding it behind a re-summed figure.
  if (reported !== null) {
    return { value: reported, note: detailSum !== null ? reportedTotalNote(reported, numericSum) : undefined };
  }

  // No explicit reported total — the live =SUM(detail) is the best auditable
  // figure (the normal case for flat management statements like ASTRO's).
  if (detailSum !== null) {
    return { value: detailSum, note: divergenceNote(reference, numericSum) };
  }
  return { value: reference };
}

// Flat statement lists (CNBV, management accounts) mix leaves with subtotals that
// don't always say "total" ("Cartera de crédito, neta", "Margen financiero",
// "Total Ingresos" next to "Ingresos"). Summing all of them double-counts. A line
// is treated as a subtotal when its value equals the sum of the run of lines
// directly above it — those lines are its components, so only the components count.
function detectSubtotalKeys(items: Array<{ name: string; statementType?: string | null; value?: number | null; sectionPath?: string }>, opts: { childrenBelow?: boolean } = {}): Set<string> {
  const subtotals = new Set<string>();
  // A line whose name is the heading of other lines' section path ("Efectivo" above
  // "Efectivo > Caja", "Bancos"...) is the parent total of those lines, not a leaf.
  const pathHeads = new Set<string>();
  items.forEach(it => {
    const last = (it.sectionPath || '').split('>').pop();
    if (last) pathHeads.add(nkey(last));
  });
  items.forEach(item => {
    if (typeof item.value === 'number' && Math.abs(item.value) >= 1 && pathHeads.has(nkey(item.name))) {
      subtotals.add(`${item.statementType || 'otro'}||${item.name}`);
    }
  });
  const keyOf = (it: { name: string; statementType?: string | null }) => `${it.statementType || 'otro'}||${it.name}`;
  items.forEach((item, i) => {
    const v = typeof item.value === 'number' ? item.value : null;
    if (v === null || Math.abs(v) < 1 || subtotals.has(keyOf(item))) return;
    const tolerance = Math.max(1, Math.abs(v) * 0.0001);
    const totalish = /(total|suma|neto|neta)/.test(nkey(item.name));
    // (1) children ABOVE the parent. First over leaves only (lines already known to be subtotals are skipped, so an
    // intermediate subtotal inside the run is not double counted), then over everything above.
    for (const leavesOnly of [true, false]) {
      let run = 0; let nonZero = 0; let found = false;
      for (let k = 1; k <= i; k++) {
        const prev = items[i - k];
        if (typeof prev.value !== 'number') break;
        if (leavesOnly && subtotals.has(keyOf(prev))) continue;
        run += prev.value;
        if (Math.abs(prev.value) >= 1) nonZero += 1;
        const enough = nonZero >= 2 || (nonZero === 1 && totalish);
        if (enough && Math.abs(run - v) <= tolerance) { found = true; break; }
      }
      if (found) { subtotals.add(keyOf(item)); return; }
    }
    // (2) children BELOW the parent ("Efectivo" followed by Caja, Bancos…): the parent equals the next lines' sum. Balance sheets only:
    // in an income statement (signed, mixed subtotals) a coincidence is far likelier than a parent listed above its children.
    if (!opts.childrenBelow) return;
    let run = 0; let nonZero = 0;
    for (let k = 1; i + k < items.length && k <= 40; k++) {
      const next = items[i + k];
      if (typeof next.value !== 'number') break;
      run += next.value;
      if (Math.abs(next.value) >= 1) nonZero += 1;
      if (nonZero >= 2 && Math.abs(run - v) <= tolerance) { subtotals.add(keyOf(item)); return; }
    }
  });
  return subtotals;
}

export interface SectionReconciliationResult {
  section: 'ACTIVO' | 'PASIVO' | 'CAPITAL' | 'Estado de Resultados';
  extractedTotal: number | null;
  computedSum: number | null;
  detailCount: number;
  trustworthy: boolean;
  // 'ok' = el detalle suma al total; 'unverifiable' = el detalle trae subtotales/niveles
  // que no se pueden re-sumar de forma fiable; 'divergence' = lista plana que no cuadra.
  status: 'ok' | 'unverifiable' | 'divergence';
  excludedCount: number;
  gap: number | null;
  label?: string;   // qué se compara cuando no es el total de la sección (p. ej. "Resultado neto vs. sus componentes")
}


export interface ReclassificationSuggestion {
  from: SectionReconciliationResult['section'];
  to: SectionReconciliationResult['section'];
  amount: number;
  accounts: Array<{ name: string; statementType: string; value: number }>;
}

export interface StatementReconciliation {
  suggestions: ReclassificationSuggestion[];
  statementId: string;
  period: string;
  periodDate: string;
  sections: SectionReconciliationResult[];
  balanceCheck: { totalActivo: number | null; totalPasivoMasCapital: number | null; diferencia: number | null };
}

// Numeric-only counterpart to totalValueForSection() — same reference-value
// and trustworthy-sum logic, but returns plain numbers instead of Excel
// formula strings tied to in-progress row numbers, so it can run outside the
// sheet-building process (e.g. for an in-app reconciliation view). Reusing
// the exact same helpers (verticalBaseValue/numericDetailSum/
// sumLooksTrustworthy) guarantees this never disagrees with the Excel export.
export function computeStatementReconciliation(
  stmt: FinancialStatement_DB,
  bases: VerticalBaseConfig = {},
  concepts: DefinedConcept[] = [],
): StatementReconciliation {
  const itemsBySegment = new Map<string, Array<{ name: string; statementType?: string | null; value?: number | null; sectionPath?: string }>>();
  // Regla: con jerarquía, la sección (Activo / Pasivo / Capital) sale del árbol — el renglón pertenece a la sección de su
  // ancestro raíz ("Total activo", "Total pasivo", "Total capital contable") —, no del nombre: "Préstamos a la LLC" es un
  // ACTIVO aunque diga "préstamos" (Flieben Capital: el pasivo salía al doble).
  const balanceItems = (stmt.rawLineItems || []).filter(i => (i.statementType || 'balance_general') === 'balance_general');
  const byName = new Map(balanceItems.map(i => [i.name, i]));
  const treeSegment = (item: any): string | null => {
    if (!balanceItems.some(i => (i as any).parent)) return null;
    let cur = item; const seen = new Set<string>();
    for (let guard = 0; guard < 20; guard += 1) {
      const n = nkey(cur.name);
      if (/activo/.test(n) && /total|suma/.test(n) && !/pasivo|capital/.test(n)) return 'ACTIVO';
      if (/pasivo/.test(n) && /total|suma/.test(n) && !/capital/.test(n)) return 'PASIVO';
      if (/capital/.test(n) && /total|suma/.test(n) && !/pasivo/.test(n)) return 'CAPITAL';
      const parent = (cur as any).parent;
      if (!parent || seen.has(parent) || !byName.has(parent)) return null;
      seen.add(parent); cur = byName.get(parent);
    }
    return null;
  };
  (stmt.rawLineItems || []).forEach(item => {
    const segment = ((item.statementType || 'balance_general') === 'balance_general' && treeSegment(item)) || exportSegment(item);
    if (!itemsBySegment.has(segment)) itemsBySegment.set(segment, []);
    itemsBySegment.get(segment)!.push({ name: item.name, statementType: item.statementType, value: item.value, sectionPath: item.sectionPath, parent: (item as any).parent } as any);
  });

  const picked = pickSectionTotals(stmt);
  // Renglones que son padre de otro (solo si el estado trae jerarquía del balance).
  const bgItems = (stmt.rawLineItems || []).filter(i => (i.statementType || 'balance_general') === 'balance_general');
  const hierarchyParents: Set<string> | null = bgItems.some(i => (i as any).parent)
    ? new Set(bgItems.filter(i => (i as any).parent).map(i => `balance_general||${(i as any).parent}`))
    : null;
  const grandOf = (segment: string) => (segment === 'ACTIVO' ? picked.activo : segment === 'PASIVO' ? picked.pasivo : segment === 'CAPITAL' ? picked.capital : null);
  const detailFor = (segment: string, extraFilter?: (name: string) => boolean, countLoneTotals = false) => {
    const segmentItems = itemsBySegment.get(segment) || [];
    const subtotals = detectSubtotalKeys(segmentItems, { childrenBelow: segment !== 'Estado de Resultados' });
    const grand = grandOf(segment);
    // A "Total…/Suma…" line is excluded only when it IS something already made of other lines (the section grand total, or a
    // subtotal whose components are listed). A lone total with no components listed ("TOTAL INVERSIONES EN VALORES" with
    // nothing beneath it) is the only figure available for that account, so it counts as a leaf.
    const isSubtotalByName = (item: { name: string; value?: number | null }) => {
      const n = nkey(item.name);
      if (segment === 'Estado de Resultados') return /(total|suma)/.test(n);
      if (/(capitalcontribuido|capitalganado)/.test(n)) return true;
      if (!/(total|suma)/.test(n)) return false;
      if (!countLoneTotals) return true; // default: any "Total…/Suma…" line is a subtotal
      return grand !== null && typeof item.value === 'number' && Math.abs(item.value - grand) <= Math.max(1, Math.abs(grand) * 0.0001);
    };
    const keys: string[] = [];
    let excluded = 0;
    // Regla: con jerarquía (parent), subtotal = el renglón que TIENE detalle debajo; todo lo demás es hoja y suma, aunque se
    // llame "Capital contribuido" o "Total…". Por nombre fallaba: un subtotal con un hijo en 0 se sumaba dos veces (Red
    // Girasol mar-25, pasivo −24.5M) y un "Capital contribuido" sin desglose se descartaba (oct/nov-25, capital −51.3M).
    if (hierarchyParents) {
      segmentItems.forEach(item => {
        if (extraFilter && !extraFilter(item.name)) return;
        const key = `${item.statementType || 'otro'}||${item.name}`;
        // Hojas = renglones DEL árbol (tienen padre) sin detalle propio. Los renglones sin padre son totales o memoria
        // ("Total del pasivo a corto plazo" informativo) y no se suman.
        const inTree = !!(item as any).parent;
        if (hierarchyParents.has(key) || !inTree) { excluded += 1; return; }
        keys.push(key);
      });
      return { keys, excluded };
    }
    segmentItems.forEach(item => {
      if (extraFilter && !extraFilter(item.name)) return;
      const key = `${item.statementType || 'otro'}||${item.name}`;
      if (isSubtotalByName(item) || subtotals.has(key)) { excluded += 1; return; }
      keys.push(key);
    });
    return { keys, excluded };
  };

  const sectionResult = (
    section: SectionReconciliationResult['section'],
    detail: { keys: string[]; excluded: number },
    extractedTotal: number | null,
  ): SectionReconciliationResult => {
    const numericSum = numericDetailSum(stmt, detail.keys);
    const trustworthy = sumLooksTrustworthy(numericSum, extractedTotal);
    const gap = extractedTotal !== null && numericSum !== null ? extractedTotal - numericSum : null;
    // Un detalle con subtotales/niveles (o el EFF pegó totales entre las cuentas) no es una
    // partición limpia: que no sume no prueba un error de extracción.
    // En Estado de Resultados las líneas con "ingreso" incluyen otros ingresos/productos financieros que no
    // forman parte del renglón de ingresos extraído, así que ahí la suma nunca es una partición fiable.
    const hasHierarchy = section === 'Estado de Resultados' || detail.excluded > 0 || (itemsBySegment.get(section) || []).some(it => (it.sectionPath || '').split('>').length > 2);
    const status: SectionReconciliationResult['status'] = trustworthy ? 'ok' : hasHierarchy ? 'unverifiable' : 'divergence';
    return { section, extractedTotal, computedSum: numericSum, detailCount: detail.keys.length, trustworthy, status, excludedCount: detail.excluded, gap };
  };

  // Activo y Capital salen de lo ya extraído (mappedData). Pasivo: el mayor de los renglones "Total pasivo"
  // (los subtotales como "Total pasivo a corto plazo" siempre son menores que el total del pasivo).
  const reportedPasivo = picked.pasivo;
  const totalActivo = picked.activo ?? verticalBaseValue(stmt, 'ACTIVO', bases, concepts);
  const equity = picked.capital ?? (stmt.mappedData.equity || null);
  const totalRevenue = verticalBaseValue(stmt, 'Estado de Resultados', bases, concepts);

  // Business rule: find a decomposition that ties. Try "every Total… line is a subtotal" first; if that doesn't reach the
  // reported total, try counting lone totals (a "Total X" with no components listed beneath it is the only figure for X).
  // Only when no decomposition ties is the section reported as not comparable.
  const expectedFor = (segment: string): number | null => (segment === 'PASIVO' ? (reportedPasivo ?? (totalActivo !== null && equity !== null ? totalActivo - equity : null)) : segment === 'ACTIVO' ? totalActivo : segment === 'CAPITAL' ? equity : null);
  const bestDetail = (segment: 'ACTIVO' | 'PASIVO' | 'CAPITAL') => {
    const first = detailFor(segment);
    const expected = expectedFor(segment);
    if (expected === null || sumLooksTrustworthy(numericDetailSum(stmt, first.keys), expected)) return first;
    const second = detailFor(segment, undefined, true);
    return sumLooksTrustworthy(numericDetailSum(stmt, second.keys), expected) && second.keys.length > 0 ? second : first;
  };
  const detailBySection = {
    ACTIVO: bestDetail('ACTIVO'),
    PASIVO: bestDetail('PASIVO'),
    CAPITAL: bestDetail('CAPITAL'),
    'Estado de Resultados': detailFor('Estado de Resultados', name => isIncomeStatementRevenueLine(name) && !/^otr[oa]s/.test(nkey(name))),
  };
  // Regla de negocio (statementRules.checkHierarchy): con jerarquía, el ER se valida renglón por renglón y el resultado
  // neto contra la suma de todas sus hojas; sin jerarquía se usa la comparación de ingresos de siempre.
  const erTree = checkHierarchy(stmt.rawLineItems || [], 'estado_resultados');
  const erSection: SectionReconciliationResult = erTree?.top
    ? {
        section: 'Estado de Resultados', extractedTotal: erTree.top.reported, computedSum: erTree.top.leafSum, detailCount: erTree.leaves,
        trustworthy: erTree.ok, status: erTree.ok ? 'ok' : 'divergence', excludedCount: 0, gap: erTree.top.gap,
        label: erTree.failures.length
          ? `${erTree.top.name} vs. sus componentes · no cuadra: ${erTree.failures.slice(0, 2).map(f => `${f.name} (${f.gap > 0 ? '+' : ''}${Math.round(f.gap).toLocaleString('es-MX')})`).join(', ')}`
          : `${erTree.top.name} vs. sus componentes · ${erTree.nodesChecked} subtotales cuadran`,
      }
    : sectionResult('Estado de Resultados', detailBySection['Estado de Resultados'], totalRevenue);
  const sections: SectionReconciliationResult[] = [
    sectionResult('ACTIVO', detailBySection.ACTIVO, totalActivo),
    sectionResult('PASIVO', detailBySection.PASIVO, reportedPasivo ?? (totalActivo !== null && equity !== null ? totalActivo - equity : null)),
    sectionResult('CAPITAL', detailBySection.CAPITAL, equity),
    erSection,
  ];

  // Business rule: a section that is over/under its reported total is first explained by a MISPLACED ACCOUNT. When the surplus
  // of one section equals the deficit of another and a (1-3)-account subset of the surplus section adds up to that amount,
  // propose moving those accounts instead of just reporting "no comparable".
  const suggestions: ReclassificationSuggestion[] = [];
  const balanceSections = sections.filter(sec => sec.section !== 'Estado de Resultados' && sec.extractedTotal !== null && sec.computedSum !== null);
  for (const over of balanceSections) {
    const surplus = (over.computedSum as number) - (over.extractedTotal as number);
    for (const under of balanceSections) {
      if (under === over) continue;
      const deficit = (under.extractedTotal as number) - (under.computedSum as number);
      const tol = Math.max(1, Math.abs(under.extractedTotal as number) * 0.0001);
      if (surplus <= tol || deficit <= tol || Math.abs(surplus - deficit) > Math.max(tol, surplus * 0.0001)) continue;
      const lines = detailBySection[over.section as 'ACTIVO' | 'PASIVO' | 'CAPITAL'].keys
        .map(key => ({ key, value: rawValueByKey(stmt, key) }))
        .filter((l): l is { key: string; value: number } => typeof l.value === 'number' && Math.abs(l.value) >= 1);
      const target = deficit;
      let found: typeof lines | null = null;
      const tolSubset = Math.max(1, target * 0.0001);
      outer: for (let i = 0; i < lines.length; i++) {
        if (Math.abs(lines[i].value - target) <= tolSubset) { found = [lines[i]]; break; }
        for (let j = i + 1; j < lines.length; j++) {
          if (Math.abs(lines[i].value + lines[j].value - target) <= tolSubset) { found = [lines[i], lines[j]]; break outer; }
          for (let k = j + 1; k < lines.length; k++) {
            if (Math.abs(lines[i].value + lines[j].value + lines[k].value - target) <= tolSubset) { found = [lines[i], lines[j], lines[k]]; break outer; }
          }
        }
      }
      if (found) suggestions.push({ from: over.section, to: under.section, amount: target, accounts: found.map(l => { const [t, ...n] = l.key.split('||'); return { name: n.join('||'), statementType: t, value: l.value }; }) });
    }
  }

  // Ecuación contable con totales REPORTADOS. Si el EFF no trae total de pasivo, se cae a la suma
  // del detalle (nunca a Activo − Capital, que cuadraría por construcción y no probaría nada).
  const pasivoForCheck = reportedPasivo ?? sections.find(s => s.section === 'PASIVO')?.computedSum ?? null;
  const totalPasivoMasCapital = pasivoForCheck !== null && equity !== null ? pasivoForCheck + equity : null;
  const diferencia = totalActivo !== null && totalPasivoMasCapital !== null ? totalActivo - totalPasivoMasCapital : null;

  return {
    statementId: stmt.id,
    period: stmt.period,
    periodDate: stmt.periodDate,
    sections,
    suggestions,
    balanceCheck: { totalActivo, totalPasivoMasCapital, diferencia },
  };
}

function addVerticalBaseRow(
  rows: SheetDef['rows'],
  section: string,
  periods: Array<{ label: string; stmt: FinancialStatement_DB }>,
  detailRows: number[],
  detailKeys: string[],
  denominatorRowNumber?: number,
  bases: VerticalBaseConfig = {},
  concepts: DefinedConcept[] = [],
) {
  const rowNumber = rows.length + 1;
  const row: SheetDef['rows'][0] = [section === 'Estado de Resultados' ? 'BASE DEL ANÁLISIS VERTICAL' : totalLabelForSection(section), section];
  const denominatorRow = denominatorRowNumber || rowNumber;
  periods.forEach((p, i) => {
    const valueCol = valueColForAnalysisPeriod(i);
    const { value, note } = section === 'Estado de Resultados'
      ? { value: incomeStatementVerticalValue(p.stmt, bases[section] || '', concepts), note: `Base vertical: ${incomeStatementVerticalBase(p.stmt, bases[section] || '', concepts).label}` }
      : totalValueForSection(p.stmt, section, valueCol, detailRows, detailKeys, bases, concepts);
    row.push(note ? fmtNum(value, '#,##0;[Red](#,##0);-', note) : value);
    row.push(`=IFERROR(${colName(valueCol)}${rowNumber}/${colName(valueCol)}$${denominatorRow},"")`);
  });
  periods.slice(1).forEach((_, i) => {
    const prevValueCol = valueColForAnalysisPeriod(i);
    const valueCol = valueColForAnalysisPeriod(i + 1);
    row.push(`=IFERROR(${colName(valueCol)}${rowNumber}-${colName(prevValueCol)}${rowNumber},"")`);
    row.push(`=IFERROR((${colName(valueCol)}${rowNumber}-${colName(prevValueCol)}${rowNumber})/ABS(${colName(prevValueCol)}${rowNumber}),"")`);
  });
  rows.push(row);
  return rowNumber;
}

function addAnalysisRow(rows: SheetDef['rows'], label: string, section: string, key: string, periods: Array<{ label: string; stmt: FinancialStatement_DB }>, baseRowNumber: number) {
  const rowNumber = rows.length + 1;
  const row: SheetDef['rows'][0] = [label, section];
  const values = periods.map(p => rawValueByKey(p.stmt, key));
  values.forEach((value, i) => {
    const valueCol = valueColForAnalysisPeriod(i);
    row.push(value);
    row.push(`=IFERROR(IF(${colName(valueCol)}${rowNumber}="","",${colName(valueCol)}${rowNumber}/${colName(valueCol)}$${baseRowNumber}),"")`);
  });
  periods.slice(1).forEach((_, i) => {
    const prevValueCol = valueColForAnalysisPeriod(i);
    const valueCol = valueColForAnalysisPeriod(i + 1);
    row.push(`=IFERROR(${colName(valueCol)}${rowNumber}-${colName(prevValueCol)}${rowNumber},"")`);
    row.push(`=IFERROR((${colName(valueCol)}${rowNumber}-${colName(prevValueCol)}${rowNumber})/ABS(${colName(prevValueCol)}${rowNumber}),"")`);
  });
  rows.push(row);
  return rowNumber;
}

function addBalanceCheckRows(rows: SheetDef['rows'], periods: Array<{ label: string; stmt: FinancialStatement_DB }>, totalRows: Record<string, number>) {
  const assetRow = totalRows.ACTIVO;
  const liabilityRow = totalRows.PASIVO;
  const equityRow = totalRows.CAPITAL;
  if (!assetRow || !liabilityRow || !equityRow) return;

  rows.push([]);

  const liabilityEquityRowNumber = rows.length + 1;
  const liabilityEquityRow: SheetDef['rows'][0] = ['TOTAL PASIVO + CAPITAL', 'Balance General'];
  periods.forEach((_, i) => {
    const valueCol = valueColForAnalysisPeriod(i);
    liabilityEquityRow.push(`=${colName(valueCol)}${liabilityRow}+${colName(valueCol)}${equityRow}`);
    liabilityEquityRow.push(`=IFERROR(${colName(valueCol)}${liabilityEquityRowNumber}/${colName(valueCol)}$${assetRow},"")`);
  });
  periods.slice(1).forEach((_, i) => {
    const prevValueCol = valueColForAnalysisPeriod(i);
    const valueCol = valueColForAnalysisPeriod(i + 1);
    liabilityEquityRow.push(`=IFERROR(${colName(valueCol)}${liabilityEquityRowNumber}-${colName(prevValueCol)}${liabilityEquityRowNumber},"")`);
    liabilityEquityRow.push(`=IFERROR((${colName(valueCol)}${liabilityEquityRowNumber}-${colName(prevValueCol)}${liabilityEquityRowNumber})/ABS(${colName(prevValueCol)}${liabilityEquityRowNumber}),"")`);
  });
  rows.push(liabilityEquityRow);

  const differenceRowNumber = rows.length + 1;
  const differenceRow: SheetDef['rows'][0] = ['DIFERENCIA ACTIVO - PASIVO + CAPITAL', 'Balance General'];
  periods.forEach((_, i) => {
    const valueCol = valueColForAnalysisPeriod(i);
    differenceRow.push(`=${colName(valueCol)}${assetRow}-${colName(valueCol)}${liabilityEquityRowNumber}`);
    differenceRow.push(`=IFERROR(${colName(valueCol)}${differenceRowNumber}/${colName(valueCol)}$${assetRow},"")`);
  });
  periods.slice(1).forEach((_, i) => {
    const prevValueCol = valueColForAnalysisPeriod(i);
    const valueCol = valueColForAnalysisPeriod(i + 1);
    differenceRow.push(`=IFERROR(${colName(valueCol)}${differenceRowNumber}-${colName(prevValueCol)}${differenceRowNumber},"")`);
    differenceRow.push(`=IFERROR((${colName(valueCol)}${differenceRowNumber}-${colName(prevValueCol)}${differenceRowNumber})/ABS(${colName(prevValueCol)}${differenceRowNumber}),"")`);
  });
  rows.push(differenceRow);
}

function buildSegmentedAnalysisSheet(
  statements: FinancialStatement_DB[],
  name: string,
  segments: string[],
  bases: VerticalBaseConfig = {},
  concepts: DefinedConcept[] = [],
  footerRows: SheetDef['rows'] = [],
): SheetDef {
  const periods = normalizedPeriods(statements);
  const keys = new Map<string, { name: string; segment: string; sourceOrder: number }>();
  let sourceOrder = 0;
  periods.forEach(p => p.stmt.rawLineItems.forEach(item => {
    const segment = exportSegment(item);
    if (!segments.includes(segment)) return;
    const key = `${item.statementType || 'otro'}||${item.name}`;
    if (!keys.has(key)) keys.set(key, { name: item.name, segment, sourceOrder: sourceOrder++ });
  }));
  const rows: SheetDef['rows'] = [statementHeaders(periods)];
  const totalRows: Record<string, number> = {};
  segments.forEach(segment => {
    const items = Array.from(keys.entries())
      .filter(([, meta]) => meta.segment === segment)
      .filter(([, meta]) => !isBalanceTotalAccount(meta.name, segment))
      .sort((a, b) => accountSortRank(a[1].name, segment) - accountSortRank(b[1].name, segment)
        || a[1].sourceOrder - b[1].sourceOrder);
    if (!items.length) return;
    rows.push([segment]);
    const detailBaseRow = name === 'Balance General' && segment !== 'ACTIVO' && totalRows.ACTIVO
      ? totalRows.ACTIVO
      : rows.length + items.length + 1;
    const itemRows = items.map(([key, meta]) => ({ key, meta, row: addAnalysisRow(rows, meta.name, segment, key, periods, detailBaseRow) }));
    // For Estado de Resultados, only revenue-flavored lines (primary AND
    // secondary/other income) feed the "INGRESOS TOTALES" sum — gastos and
    // subtotal rows like Margen Financiero or Resultado Neto are shown on
    // their own row but must not be summed together with revenue, which
    // would double-count and produce nonsense.
    const revenueFilteredRows = segment === 'Estado de Resultados'
      ? itemRows.filter(({ meta }) => isIncomeStatementRevenueLine(meta.name))
      : itemRows;
    const detailRows = revenueFilteredRows.map(({ row }) => row);
    const detailKeys = revenueFilteredRows.map(({ key }) => key);
    const denominatorRow = name === 'Balance General' && segment !== 'ACTIVO' && totalRows.ACTIVO
      ? totalRows.ACTIVO
      : undefined;
    totalRows[segment] = addVerticalBaseRow(rows, segment, periods, detailRows, detailKeys, denominatorRow, bases, concepts);
  });
  if (name === 'Balance General') addBalanceCheckRows(rows, periods, totalRows);
  if (footerRows.length > 0) {
    rows.push([], [], [], [], [], ...footerRows);
  }
  const nCols = rows[0].length;
  return { name, rows, colWidths: statementColWidths(periods.length), outlineColumns: statementOutlineColumns(nCols) };
}

function statementHeaders(periods: Array<{ label: string; stmt: FinancialStatement_DB }>) {
  return [
    'Cuenta',
    'Sección',
    ...periods.flatMap(p => [p.label, `% Vertical ${p.label}`]),
    ...periods.slice(1).flatMap(p => [`Δ ${p.label}`, `Δ% ${p.label}`]),
  ];
}

function addStatementRow(rows: SheetDef['rows'], label: string, section: string, periods: Array<{ label: string; stmt: FinancialStatement_DB }>, valueFn: (stmt: FinancialStatement_DB) => number | null, baseRowByPeriod: number[]) {
  const rowNumber = rows.length + 1;
  const row: SheetDef['rows'][0] = [label, section];
  periods.forEach((p, i) => {
    const valueCol = 3 + i * 2;
    row.push(valueFn(p.stmt));
    row.push(`=IFERROR(IF(${colName(valueCol)}${rowNumber}="","",${colName(valueCol)}${rowNumber}/${colName(valueCol)}${baseRowByPeriod[i]}),"")`);
  });
  periods.slice(1).forEach((_, i) => {
    const prevValueCol = 3 + i * 2;
    const valueCol = 5 + i * 2;
    row.push(`=IFERROR(${colName(valueCol)}${rowNumber}-${colName(prevValueCol)}${rowNumber},"")`);
    row.push(`=IFERROR((${colName(valueCol)}${rowNumber}-${colName(prevValueCol)}${rowNumber})/ABS(${colName(prevValueCol)}${rowNumber}),"")`);
  });
  rows.push(row);
}

function statementColWidths(periods: number) {
  return [38, 20, ...Array(periods).flatMap(() => [15, 10]), ...Array(Math.max(0, periods - 1)).flatMap(() => [14, 10])];
}

function statementOutlineColumns(nCols: number) {
  return Array.from({ length: Math.max(0, nCols - 2) }, (_, i) => i + 3);
}

export function buildEFFDashboard(statements: FinancialStatement_DB[], clientName: string): SheetDef {
  const periods = normalizedPeriods(statements);
  const latest = periods.at(-1)?.stmt;
  const rows: SheetDef['rows'] = [
    [`FINMONITOR EFF — ${clientName || 'Cliente'}`],
    [],
    ['Resumen SaaS', 'Valor'],
    ['Periodos cargados', periods.length],
    ['Último periodo', periods.at(-1)?.label || 'N/A'],
    ['Archivos fuente', new Set(statements.map(s => s.fileName).filter(Boolean)).size],
    [],
    ['KPIs últimos estados', 'Valor'],
    ['Ingresos', latest?.mappedData.revenue ?? null],
    ['EBITDA / Utilidad operativa', latest ? getMetric(latest, 'ebitda') : null],
    ['Utilidad neta', latest?.mappedData.netIncome ?? null],
    ['Activo total', latest?.mappedData.totalAssets ?? null],
    ['Deuda total', latest?.mappedData.totalDebt ?? null],
    ['Capital', latest?.mappedData.equity ?? null],
    [],
    ['Periodos incluidos'],
    ['Etiqueta', 'Fecha', 'Archivo'],
    ...periods.map(p => [p.label, p.stmt.periodDate, p.stmt.fileName || '']),
    [],
    ['Notas'],
    ['Las hojas BG/ER tienen una columna de valor por mes, % vertical por mes, y Δ / Δ% entre meses consecutivos.'],
    ['Las columnas de análisis están agrupadas con outline para colapsar/expandir desde Excel.'],
  ];
  return { name: 'Dashboard EFF', rows, colWidths: [34, 22, 42] };
}

export function buildDefinedConcepts(statements: FinancialStatement_DB[], concepts: DefinedConcept[]): SheetDef {
  const periods = normalizedPeriods(statements);
  if (!concepts.length) return { name: 'Conceptos Definidos', rows: [['Sin conceptos definidos']] };
  const labels: Record<string, string> = {};
  periods.forEach(p => p.stmt.rawLineItems.forEach(item => {
    labels[`account:${item.statementType || 'otro'}::${item.name}`] = item.name;
  }));
  const rows: SheetDef['rows'] = [
    ['CONCEPTOS DEFINIDOS'],
    [],
    ['Concepto', 'Fórmula', ...periods.map(p => p.label)],
  ];
  concepts.forEach(concept => {
    const formula = `expr:${JSON.stringify(concept.tokens)}`;
    rows.push([
      concept.name,
      formulaLabel(formula, labels),
      ...periods.map(p => evaluateDefinedConcept(concept, p.stmt)),
    ]);
  });
  return { name: 'Conceptos Definidos', rows, colWidths: [30, 60, ...Array(periods.length).fill(14)] };
}

export function buildCovenantDataSheet(statements: FinancialStatement_DB[], concepts: DefinedConcept[] = []): SheetDef {
  const periods = normalizedPeriods(statements);
  const rows: SheetDef['rows'] = [
    ['Referencia interna (no editar)', 'Tipo', 'Nombre visible', ...periods.map(p => p.label)],
  ];
  COVENANT_METRIC_DEFS.forEach(([key, label]) => {
    rows.push([key, 'Métrica', label, ...periods.map(p => getMetric(p.stmt, key))]);
  });

  const rawKeys = new Map<string, string>();
  periods.forEach(p => p.stmt.rawLineItems.forEach(item => rawKeys.set(`account:${rawAccountKey(item)}`, item.name)));
  Array.from(rawKeys.entries()).forEach(([key, label]) => {
    rows.push([
      key,
      'Cuenta extraída',
      label,
      ...periods.map(p => {
        const item = p.stmt.rawLineItems.find(i => `account:${rawAccountKey(i)}` === key);
        return item?.value ?? null;
      }),
    ]);
  });

  concepts.forEach(concept => {
    rows.push([
      `concept:${concept.id}`,
      'Concepto definido',
      concept.name,
      ...periods.map((_, i) => formulaToExcel(`expr:${JSON.stringify(concept.tokens)}`, `${colName(4 + i)}$1`)),
    ]);
  });

  return {
    name: 'Datos Covenant',
    rows,
    colWidths: [42, 18, 36, ...Array(periods.length).fill(14)],
  };
}

function likelySourceAccount(stmt: FinancialStatement_DB, metricKey: string, value: number | null) {
  if (value === null) return '';
  const metricText = nkey(metricLabels[metricKey] || metricKey);
  const candidates = (stmt.rawLineItems || [])
    .filter(item => item.value === value || Math.abs(Math.abs(item.value) - Math.abs(value)) < 0.000001)
    .map(item => {
      const name = nkey(item.name || '');
      let score = 0;
      if (name === metricText) score += 100;
      if (name.includes(metricText) || metricText.includes(name)) score += 70;
      if (name.includes('total') || name.includes('subtotal') || nkey(item.sectionPath || '').includes('total')) score += 25;
      if (metricKey.toLowerCase().includes('debt') && /(prestamo|deuda|fondeo)/.test(name)) score += 35;
      if (metricKey.toLowerCase().includes('portfolio') && /(cartera|credito|etapa)/.test(name)) score += 35;
      if (metricKey.toLowerCase().includes('liabilit') && /(pasivo)/.test(name)) score += 35;
      if (metricKey.toLowerCase().includes('expense') && /(gasto|interes)/.test(name)) score += 35;
      return { item, score };
    })
    .sort((a, b) => b.score - a.score);
  const best = candidates[0]?.item;
  if (!best) return 'Métrica normalizada / mapped field';
  return `${best.statementType || 'otro'} / ${best.name}${best.sectionPath ? ` (${best.sectionPath})` : ''}`;
}

export function buildCovenantTraceability(
  covenants: Covenant_DB[],
  statements: FinancialStatement_DB[],
  concepts: DefinedConcept[] = [],
  transactionNames: TransactionNameMap = {},
): SheetDef {
  const financial = covenants.filter(c => c.type === 'financial');
  const periods = normalizedPeriods(statements);
  const labels = formulaLabelsFromStatements(statements, concepts);
  if (financial.length === 0 || periods.length === 0) {
    return { name: 'Trazabilidad Covenant', rows: [['Sin indicadores financieros definidos']] };
  }

  const rows: SheetDef['rows'] = [
    ['TRAZABILIDAD DE COVENANTS'],
    ['Refs editables: cambia la fórmula desde el Chat Formula Builder o modifica celdas en Datos Covenant para probar escenarios.'],
    [],
    ['Covenant', 'Facility', 'Fórmula editable', 'Fórmula legible', 'Periodo', 'Ref', 'Métrica / cuenta', 'Valor usado', 'Fuente probable'],
  ];

  financial.forEach(cov => {
    const facility = cov.transactionId ? transactionNames[cov.transactionId] || 'Facility sin nombre' : 'General / legacy';
    periods.forEach(period => {
      const resolved = resolveCovenantPeriod(cov, period.stmt.periodDate, period.stmt.period);
      const formula = resolved.covenant.formula;
      if (!resolved.applicable) { rows.push([cov.name, facility, formula, formulaLabel(formula, labels), period.label, '', 'No aplica en este corte', '', resolved.rule?.name || '']); return; }
      const refs = formulaRefKeys(formula);
      if (refs.length === 0) {
        rows.push([cov.name, facility, formula, formulaLabel(formula, labels), period.label, '', 'Fórmula no tokenizada', '', 'Usar Chat Formula Builder para convertir a expr/ratio']);
        return;
      }
      refs.forEach(ref => {
        const value = ref.startsWith('account:')
          ? period.stmt.rawLineItems.find(item => `account:${rawAccountKey(item)}` === ref)?.value ?? null
          : getMetric(period.stmt, ref);
        const source = ref.startsWith('account:')
          ? (labels[ref] || ref)
          : likelySourceAccount(period.stmt, ref, value);
        rows.push([
          cov.name,
          facility,
          formula,
          formulaLabel(formula, labels),
          period.label,
          ref,
          labels[ref] || metricLabels[ref] || ref,
          value,
          source,
        ]);
      });
    });
  });

  return {
    name: 'Trazabilidad Covenant',
    rows,
    colWidths: [30, 24, 50, 50, 14, 28, 34, 14, 70],
    wrapColumns: [1, 2, 3, 4, 7, 9],
  };
}

function relBelowSection(sectionPath: string | null | undefined, section: string): string[] {
  const segs = (sectionPath || '').split('>').map(s => s.trim()).filter(Boolean);
  const idx = segs.findIndex(s => s.toUpperCase() === section.toUpperCase());
  return idx >= 0 ? segs.slice(idx + 1) : [];
}

// Hierarchical Balance General: reproduces the source's structure and renders
// every subtotal and the section grand total as a REAL =SUM() formula of its
// children (recovered from the sectionPath tree or arithmetically for flat
// statements — see balanceHierarchy.ts), with the vertical analysis dividing by
// the final TOTAL ACTIVO cell. A cell becomes a formula only when its children
// numerically tie to the source's own figure for that period; otherwise the
// source literal is kept, so a formula never displays a wrong number.
function buildHierarchicalBG(
  statements: FinancialStatement_DB[],
  segments: string[],
  footerRows: SheetDef['rows'],
): SheetDef {
  const periods = normalizedPeriods(statements);

  // Union of lines per segment, in source order, with their relative path.
  const linesBySegment = new Map<string, BalanceLine[]>();
  const seen = new Set<string>();
  periods.forEach(p => p.stmt.rawLineItems.forEach(item => {
    const segment = exportSegment(item);
    if (!segments.includes(segment)) return;
    if (isCombinedGrandTotalName(item.name)) return; // drop "TOTAL PASIVO Y CAPITAL"
    const key = `${item.statementType || 'otro'}||${item.name}`;
    const scoped = `${segment}::${key}`;
    if (seen.has(scoped)) return;
    seen.add(scoped);
    if (!linesBySegment.has(segment)) linesBySegment.set(segment, []);
    linesBySegment.get(segment)!.push({ key, name: item.name, rel: relBelowSection(item.sectionPath, segment), role: item.role, parent: item.parent });
  }));

  // Pass 1 — assign a worksheet row number to every line (header is row 1).
  const rowByKey = new Map<string, number>();
  const grandRowBySegment: Record<string, number> = {};
  type LayoutEntry = { kind: 'sub'; segment: string } | { kind: 'line'; segment: string; line: BalanceLine; row: number };
  const layout: LayoutEntry[] = [];
  let cursor = 2;
  segments.forEach(segment => {
    const lines = linesBySegment.get(segment) || [];
    if (!lines.length) return;
    layout.push({ kind: 'sub', segment });
    cursor += 1;
    lines.forEach(line => {
      rowByKey.set(`${segment}::${line.key}`, cursor);
      if (isSectionGrandTotalName(line.name, segment)) grandRowBySegment[segment] = cursor;
      layout.push({ kind: 'line', segment, line, row: cursor });
      cursor += 1;
    });
  });
  const grandActivoRow = grandRowBySegment.ACTIVO || 0;

  // Per segment × period classification. Crucially this runs over EACH PERIOD's
  // OWN line list in its own source order (not the multi-period union) — the
  // arithmetic subtotal detection depends on contiguous runs, which blank
  // lines carried in from other periods would break. The returned child keys
  // map back to the shared union rows via rowByKey (keys are identical).
  const classification = new Map<string, ReturnType<typeof classifyBalanceSection>>();
  periods.forEach((p, i) => {
    const linesForPeriod = new Map<string, BalanceLine[]>();
    const seenP = new Set<string>();
    p.stmt.rawLineItems.forEach(item => {
      const segment = exportSegment(item);
      if (!segments.includes(segment)) return;
      if (isCombinedGrandTotalName(item.name)) return;
      const key = `${item.statementType || 'otro'}||${item.name}`;
      const scoped = `${segment}::${key}`;
      if (seenP.has(scoped)) return;
      seenP.add(scoped);
      if (!linesForPeriod.has(segment)) linesForPeriod.set(segment, []);
      linesForPeriod.get(segment)!.push({ key, name: item.name, rel: relBelowSection(item.sectionPath, segment), role: item.role, parent: item.parent });
    });
    segments.forEach(segment => {
      classification.set(`${segment}#${i}`, classifyBalanceSection(segment, linesForPeriod.get(segment) || [], key => rawValueByKey(p.stmt, key)));
    });
  });

  // Pass 2 — emit rows.
  const rows: SheetDef['rows'] = [statementHeaders(periods)];
  layout.forEach(entry => {
    if (entry.kind === 'sub') { rows.push([entry.segment]); return; }
    const { segment, line, row } = entry;
    const rowArr: SheetDef['rows'][0] = [line.name, segment];
    periods.forEach((p, i) => {
      const cls = classification.get(`${segment}#${i}`)!;
      const valueCol = valueColForAnalysisPeriod(i);
      const col = colName(valueCol);
      const own = rawValueByKey(p.stmt, line.key);
      const children = cls.childrenByKey.get(line.key);
      let cell: string | number | null = own;
      if (children && children.length) {
        const childVals = children.map(k => rawValueByKey(p.stmt, k));
        if (childrenTie(childVals, own)) {
          cell = `=SUM(${children.map(k => `${col}${rowByKey.get(`${segment}::${k}`) ?? row}`).join(',')})`;
        }
      }
      rowArr.push(cell);
      // Vertical % divides by THIS period's own TOTAL ACTIVO cell (statements
      // whose structure drifts across periods report the grand total on
      // different rows), falling back to the global ACTIVO total row.
      const activoCls = classification.get(`ACTIVO#${i}`);
      const periodGrandRow = (activoCls?.grandKey && rowByKey.get(`ACTIVO::${activoCls.grandKey}`)) || grandActivoRow;
      const base = periodGrandRow > 0 ? `${col}$${periodGrandRow}` : `${col}${row}`;
      rowArr.push(`=IFERROR(IF(${col}${row}="","",${col}${row}/${base}),"")`);
    });
    periods.slice(1).forEach((_, i) => {
      const prevCol = colName(valueColForAnalysisPeriod(i));
      const vCol = colName(valueColForAnalysisPeriod(i + 1));
      rowArr.push(`=IFERROR(${vCol}${row}-${prevCol}${row},"")`);
      rowArr.push(`=IFERROR((${vCol}${row}-${prevCol}${row})/ABS(${prevCol}${row}),"")`);
    });
    rows.push(rowArr);
  });

  const totalRows: Record<string, number> = {
    ACTIVO: grandRowBySegment.ACTIVO,
    PASIVO: grandRowBySegment.PASIVO,
    CAPITAL: grandRowBySegment.CAPITAL,
  };
  addBalanceCheckRows(rows, periods, totalRows);
  if (footerRows.length > 0) rows.push([], [], [], [], [], ...footerRows);

  const nCols = rows[0].length;
  return { name: 'Balance General', rows, colWidths: statementColWidths(periods.length), outlineColumns: statementOutlineColumns(nCols) };
}

// 2. Balance General — ordered monthly time-series
export function buildBG(statements: FinancialStatement_DB[], bases: VerticalBaseConfig = {}, concepts: DefinedConcept[] = [], covenants: Covenant_DB[] = []): SheetDef {
  const periods = normalizedPeriods(statements);
  const calculated = covenants
    .filter(c => c.type === 'financial')
    .map(c => ({ covenant: c, values: periods.map(p => evaluateCovValue(c, p.stmt, periods.map(q => q.stmt))) }))
    .filter(row => row.values.some(value => value !== null));
  const footerRows: SheetDef['rows'] = calculated.length
    ? [
        ['COVENANTS CALCULADOS'],
        ['Covenant', 'Resultado', ...periods.flatMap(p => [p.label, ''])],
        ...calculated.map(({ covenant, values }) => [
          covenant.name,
          'Valor',
          ...values.flatMap(value => [fmtNum(value, covenantNumFmt(covenant)), null]),
        ]),
      ]
    : [];
  const segments = ['ACTIVO', 'PASIVO', 'CAPITAL', 'Balance General sin clasificar'];
  // When the source reports its own section totals, build a real hierarchy with
  // =SUM subtotals/totals; otherwise fall back to the synthesized single-total
  // sheet (flat management statements like ASTRO).
  const hasSourceTotals = periods.some(p =>
    reportedSectionTotal(p.stmt, 'ACTIVO') !== null ||
    p.stmt.rawLineItems.some(it => it.role === 'total' || it.role === 'subtotal'));
  return hasSourceTotals
    ? buildHierarchicalBG(statements, segments, footerRows)
    : buildSegmentedAnalysisSheet(statements, 'Balance General', segments, bases, concepts, footerRows);
}

// 3. Estado de Resultados — ordered monthly time-series
export function buildER(statements: FinancialStatement_DB[], bases: VerticalBaseConfig = {}, concepts: DefinedConcept[] = []): SheetDef {
  return buildSegmentedAnalysisSheet(statements, 'Estado de Resultados', ['Estado de Resultados'], bases, concepts);
}

// 3b. Flujo de Efectivo — direct transcription of every classified cash-flow
// line, in source order, with period-over-period Δ/Δ%. Deliberately does NOT
// synthesize a grand total: Mexican cash-flow statements are usually structured
// as Operación/Inversión/Financiamiento sub-totals feeding a net figure, and
// naively SUM-ing every non-"total"-labeled row (the same trick buildBG/buildER
// use for their single-total sections) would double-count whichever subtotal
// lines don't literally contain "total"/"suma" in their name. Any subtotal or
// net-flow line the source document itself reports still shows up here as its
// own row, verbatim — it's just not re-derived.
export function buildFlujoEfectivo(statements: FinancialStatement_DB[]): SheetDef {
  const periods = normalizedPeriods(statements);
  const keys = new Map<string, { name: string; sourceOrder: number }>();
  let sourceOrder = 0;
  periods.forEach(p => p.stmt.rawLineItems.forEach(item => {
    if (exportSegment(item) !== 'Flujo de Efectivo') return;
    const key = `${item.statementType || 'otro'}||${item.name}`;
    if (!keys.has(key)) keys.set(key, { name: item.name, sourceOrder: sourceOrder++ });
  }));
  if (!keys.size || !periods.length) {
    return {
      name: 'Flujo de Efectivo',
      rows: [
        ['FLUJO DE EFECTIVO'],
        [],
        ['No se detectaron líneas de flujo de efectivo en los EFF cargados.'],
        ['Si el cliente sí reporta un estado de flujo de efectivo, confirma que se haya clasificado como tal al subir el EFF.'],
      ],
      colWidths: [60],
    };
  }
  const items = Array.from(keys.entries()).sort((a, b) => a[1].sourceOrder - b[1].sourceOrder);
  const rows: SheetDef['rows'] = [
    ['FLUJO DE EFECTIVO'],
    ['Transcripción directa de las líneas reportadas en cada EFF, en el orden en que aparecen. Subtotales y el flujo neto ya vienen del estado de origen — no se recalculan aquí.'],
    [],
    ['Cuenta', ...periods.map(p => p.label), ...periods.slice(1).flatMap(p => [`Δ ${p.label}`, `Δ% ${p.label}`])],
  ];
  items.forEach(([key, meta]) => {
    const rowNumber = rows.length + 1;
    const row: SheetDef['rows'][0] = [meta.name, ...periods.map(p => rawValueByKey(p.stmt, key))];
    periods.slice(1).forEach((_, j) => {
      const prevCol = colName(2 + j);
      const curCol = colName(3 + j);
      row.push(`=IFERROR(${curCol}${rowNumber}-${prevCol}${rowNumber},"")`);
      row.push(`=IFERROR((${curCol}${rowNumber}-${prevCol}${rowNumber})/ABS(${prevCol}${rowNumber}),"")`);
    });
    rows.push(row);
  });
  return {
    name: 'Flujo de Efectivo',
    rows,
    colWidths: [42, ...Array(periods.length).fill(15), ...Array(Math.max(0, periods.length - 1) * 2).fill(12)],
  };
}

// 3c. Cuentas Sin Clasificar — every raw line item exportSegment() couldn't
// place into ACTIVO/PASIVO/CAPITAL/Estado de Resultados/Flujo de Efectivo
// (segment === 'Otros': untyped/legacy rows, or explicit "otros" overrides
// from the Auditoría tab). These used to be silently dropped from every
// sheet — buildBG/buildER/buildFlujoEfectivo only pull the segments they
// each care about. Kept here, visibly, until reclassified in the app.
export function buildCuentasSinClasificar(statements: FinancialStatement_DB[]): SheetDef {
  const periods = normalizedPeriods(statements);
  type UnclassifiedItem = { name: string; statementType: string; sectionPath: string; sourceOrder: number };
  const keys = new Map<string, UnclassifiedItem>();
  let sourceOrder = 0;
  periods.forEach(p => p.stmt.rawLineItems.forEach(item => {
    if (exportSegment(item) !== 'Otros') return;
    const key = `${item.statementType || 'otro'}||${item.sectionPath || ''}||${item.name}`;
    if (!keys.has(key)) {
      keys.set(key, {
        name: item.name,
        statementType: item.statementType || 'sin tipo',
        sectionPath: item.sectionPath || '',
        sourceOrder: sourceOrder++,
      });
    }
  }));
  if (!keys.size || !periods.length) {
    return {
      name: 'Cuentas Sin Clasificar',
      rows: [
        ['CUENTAS SIN CLASIFICAR'],
        [],
        ['No hay cuentas sin clasificar en los EFF cargados.'],
      ],
      colWidths: [60],
    };
  }
  const items = Array.from(keys.entries()).sort((a, b) => a[1].sourceOrder - b[1].sourceOrder);
  const rows: SheetDef['rows'] = [
    ['CUENTAS SIN CLASIFICAR'],
    ['Cuentas que no se pudieron ubicar en Balance General, Estado de Resultados ni Flujo de Efectivo — por eso no aparecen sumadas en ninguna otra hoja. Clasifícalas en la pestaña Auditoría del cliente para que se incorporen a los totales.'],
    [],
    ['Cuenta', 'Tipo original', 'Sección detectada', ...periods.map(p => p.label)],
  ];
  items.forEach(([, meta]) => {
    rows.push([meta.name, meta.statementType, meta.sectionPath, ...periods.map(p => {
      const item = p.stmt.rawLineItems.find(i =>
        i.name === meta.name
        && (i.statementType || 'sin tipo') === meta.statementType
        && (i.sectionPath || '') === meta.sectionPath);
      return item?.value ?? null;
    })]);
  });
  return {
    name: 'Cuentas Sin Clasificar',
    rows,
    colWidths: [42, 18, 30, ...Array(periods.length).fill(15)],
  };
}

// 3c. VALIDACIONES — cross-statement accounting-identity checks. Each check is
// computed from the same account-resolution engine (getMetric) used everywhere
// else in the app, so a check failing here means the resolved figures
// genuinely don't tie out — not a re-derivation bug local to this sheet.
// "Margen Financiero Ajustado" (per NIF/CNBV reporting for regulated Mexican
// lenders) is Margen Financiero (Ingresos - Gastos por Intereses) minus the
// PERIOD's credit-loss provision expense — a P&L line, distinct from
// loanLossReserves (the cumulative balance-sheet reserve getMetric already
// exposes, restricted to statementType 'balance_general'). There's no shared
// metric for the P&L version, so this looks it up locally rather than
// expanding getMetric's surface for a check used only here.
function periodProvisionExpense(stmt: FinancialStatement_DB): number {
  const item = stmt.rawLineItems.find(i => i.statementType === 'estado_resultados' && /estimacionpreventiva/.test(nkey(i.name)));
  return item ? Math.abs(item.value) : 0;
}

export function buildValidaciones(statements: FinancialStatement_DB[], tolerance = 1000): SheetDef {
  const periods = normalizedPeriods(statements);
  if (!periods.length) return { name: 'Validaciones', rows: [['Sin periodos cargados']] };

  const checks: Array<{ code: string; label: string; values: Array<number | null> }> = [
    {
      code: 'BG-2/3',
      label: 'Total Activo − (Total Pasivo + Total Capital Contable)',
      values: periods.map(p => {
        const activo = getMetric(p.stmt, 'totalAssets');
        const pasivo = getMetric(p.stmt, 'totalLiabilities');
        const capital = getMetric(p.stmt, 'equity');
        return activo === null || pasivo === null || capital === null ? null : activo - (pasivo + capital);
      }),
    },
    {
      code: 'ER-1',
      label: 'Margen Financiero Ajustado − (Ingresos por Intereses − Gastos por Intereses − Estimación Preventiva del periodo)',
      values: periods.map(p => {
        const margin = getMetric(p.stmt, 'adjustedFinancialMargin');
        const income = getMetric(p.stmt, 'interestIncome');
        const expense = getMetric(p.stmt, 'interestExpense');
        if (margin === null || income === null || expense === null) return null;
        const provision = periodProvisionExpense(p.stmt);
        return margin - (income - expense - provision);
      }),
    },
  ];

  const rows: SheetDef['rows'] = [
    ['VALIDACIONES'],
    [`Diferencias dentro de ±${tolerance.toLocaleString('es-MX')} se marcan en verde; fuera de ese rango, en rojo. No se espera cero exacto porque los EFF de origen redondean distinto entre secciones — si un chequeo sale en rojo, revisa la cuenta faltante o mal capturada en ese periodo antes de ampliar la tolerancia.`],
    [],
    ['Chequeo', ...periods.map(p => p.label)],
  ];
  const conditionalFormats: Array<{ ref: string; tolerance: number }> = [];
  checks.forEach(check => {
    const rowNumber = rows.length + 1;
    rows.push([`${check.code} | ${check.label}`, ...check.values]);
    conditionalFormats.push({ ref: `B${rowNumber}:${colName(1 + periods.length)}${rowNumber}`, tolerance });
  });

  return {
    name: 'Validaciones',
    rows,
    colWidths: [58, ...Array(periods.length).fill(14)],
    wrapColumns: [1],
    conditionalFormats,
  };
}

// 4. VARIACION A CIERRES — YoY comparison from two most recent December periods
export function buildVariacion(statements: FinancialStatement_DB[], clientName = ''): SheetDef {
  const sorted = [...statements].sort((a, b) => a.periodDate.localeCompare(b.periodDate));
  const decPeriods = sorted.filter(s => periodMonth(s) === 12);

  // fallback: use last two if no December periods
  const [prev, curr] = decPeriods.length >= 2
    ? decPeriods.slice(-2)
    : sorted.length >= 2 ? sorted.slice(-2) : [undefined, sorted[sorted.length - 1]];

  if (!curr) return { name: 'VARIACION A CIERRES', rows: [['Sin datos suficientes']] };

  const prevLabel = prev ? monthLabel(prev) : '—';
  const currLabel = monthLabel(curr);

  // Build account map using rawLineItems
  const accountSet = new Set<string>();
  for (const s of [prev, curr].filter(Boolean) as FinancialStatement_DB[]) {
    for (const li of s.rawLineItems || []) accountSet.add(li.name);
  }
  const accounts = Array.from(accountSet);

  const rows: SheetDef['rows'] = [
    ['VARIACION A CIERRES — ' + (clientName || curr.clientId).toUpperCase()],
    [],
    ['CUENTA', prevLabel, '% VERT', currLabel, '% VERT', 'VAR %'],
  ];

  // Balance sheet section
  rows.push(['BALANCE GENERAL']);
  const bgAccounts = accounts.filter(acc => {
    const inPrev = (prev?.rawLineItems || []).find(l => l.name === acc && (!l.statementType || l.statementType === 'balance_general'));
    const inCurr = (curr.rawLineItems || []).find(l => l.name === acc && (!l.statementType || l.statementType === 'balance_general'));
    return inPrev || inCurr;
  });

  const totalAssetsPrev = prev?.mappedData.totalAssets || 0;
  const totalAssetsCurr = curr.mappedData.totalAssets || 0;

  for (const acc of bgAccounts) {
    const vPrev = (prev?.rawLineItems || []).find(l => l.name === acc)?.value ?? null;
    const vCurr = (curr.rawLineItems || []).find(l => l.name === acc)?.value ?? null;
    const vertPrev = vPrev !== null && totalAssetsPrev ? vPrev / totalAssetsPrev : null;
    const vertCurr = vCurr !== null && totalAssetsCurr ? vCurr / totalAssetsCurr : null;
    const varPct = vPrev && vCurr ? (vCurr - vPrev) / Math.abs(vPrev) : null;
    rows.push([acc, vPrev, vertPrev, vCurr, vertCurr, varPct]);
  }

  // Mapped totals
  rows.push([], ['ESTADO DE RESULTADOS']);
  const erLines: [string, keyof FinancialStatement_DB['mappedData']][] = [
    ['Ingresos por Intereses', 'revenue'],
    ['Gastos por Intereses', 'interestExpense'],
    ['EBITDA', 'ebitda'],
    ['Resultado Neto', 'netIncome'],
    ['Activo Total', 'totalAssets'],
    ['Capital Contable', 'equity'],
    ['Deuda Total', 'totalDebt'],
  ];
  const revPrev = prev?.mappedData.revenue || 0;
  const revCurr = curr.mappedData.revenue || 0;
  for (const [label, key] of erLines) {
    const vPrev = prev?.mappedData[key] ?? null;
    const vCurr = curr.mappedData[key] ?? null;
    const vertPrev = vPrev !== null && revPrev ? (vPrev as number) / revPrev : null;
    const vertCurr = vCurr !== null && revCurr ? (vCurr as number) / revCurr : null;
    const varPct = vPrev && vCurr ? ((vCurr as number) - (vPrev as number)) / Math.abs(vPrev as number) : null;
    rows.push([label, vPrev, vertPrev, vCurr, vertCurr, varPct]);
  }

  return {
    name: 'VARIACION A CIERRES',
    rows,
    colWidths: [36, 16, 10, 16, 10, 10],
  };
}

// 5. MONITOREO — Dynamic covenant time-series
export function buildMonitoreo(
  covenants: Covenant_DB[],
  statements: FinancialStatement_DB[],
  concepts: DefinedConcept[] = [],
  transactionNames: TransactionNameMap = {},
): SheetDef {
  // Formato amigable (2026-10-23): un renglón de valor por covenant + renglón "Cumple" (fórmula, verde/rojo) cuando hay
  // límite; los indicadores sin límite van aparte; los que no se pueden calcular se listan al final con el motivo.
  const financial = covenants.filter(c => c.type === 'financial');
  const periods = normalizedPeriods(statements);
  const labels = formulaLabelsFromStatements(statements, concepts);
  const rowMap = covenantDataRowMap(statements, concepts);
  if (financial.length === 0 || periods.length === 0) return { name: 'Monitoreo', rows: [['Sin indicadores financieros definidos']] };

  const rows: SheetDef['rows'] = [];
  const kinds: NonNullable<SheetDef['rowKinds']> = [];
  const cellStyles: NonNullable<SheetDef['cellStyles']> = [];
  const push = (r: SheetDef['rows'][number], k?: NonNullable<SheetDef['rowKinds']>[number]) => { rows.push(r); kinds.push(k); return rows.length; };
  const FIRST = 6;   // columna F = primer periodo (A covenant · B facility · C cálculo · D condición · E límite vigente)
  const computable = (cov: Covenant_DB) => periods.some(p => { const r = resolveCovenantPeriod(cov, p.stmt.periodDate, p.stmt.period); return evaluateCovValue(r.covenant, p.stmt, periods.map(q => q.stmt)) !== null; });
  // Un covenant "tiene límite" si CUALQUIER corte lo tiene (reglas por periodo: aplica en ciertos meses, nivel 2, etc.).
  const hasLimit = (cov: Covenant_DB) => periods.some(p => { const r = resolveCovenantPeriod(cov, p.stmt.periodDate, p.stmt.period); return r.applicable && r.covenant.operator !== 'none' && resolveCovenantThreshold(r.covenant) !== null; });
  // Con límite se muestra siempre (un corte sin dato dice SIN DATO, nunca desaparece); sin límite y sin datos → al final.
  const withLimit = financial.filter(c => hasLimit(c));
  const noLimit = financial.filter(c => !withLimit.includes(c) && computable(c));
  const broken = financial.filter(c => !withLimit.includes(c) && !computable(c));
  const facility = (cov: Covenant_DB) => (cov.transactionId ? transactionNames[cov.transactionId] || 'Facility sin nombre' : 'General');
  const header = ['Covenant / indicador', 'Facility', 'Cómo se calcula', 'Condición', 'Límite', ...periods.map(p => p.label)];

  push([`MONITOREO DE COVENANTS — ${periods.at(-1)?.label}`], 'title');
  const latestStatuses = withLimit.map(cov => {
    const last = periods.at(-1)!.stmt;
    const result = evaluateCovenantForStatement(cov, last, statements);
    const effective = resolveCovenantPeriod(cov, last.periodDate, last.period).covenant;
    return result.status === 'cumple' && (effective.operator === 'none' || resolveCovenantThreshold(effective) === null) ? 'sin_limite' : result.status;
  });
  const incumple = latestStatuses.filter(status => status === 'incumple').length;
  const summary = [
    ['incumple', 'en incumplimiento'], ['alerta', 'en alerta'], ['cumple', 'cumplen'],
    ['sin_dato', 'sin dato'], ['pausado', 'sin monitoreo'], ['no_aplica', 'no aplican'], ['sin_limite', 'sin límite en este corte'],
  ].flatMap(([status, label]) => {
    const count = latestStatuses.filter(item => item === status).length;
    return count ? [`${count} ${label}`] : [];
  }).join(' · ');
  push([withLimit.length ? `${withLimit.length} covenant(s) con límite · Último periodo: ${summary} · ${noLimit.length} indicador(es) de seguimiento` : 'Sin covenants con límite: solo indicadores de seguimiento'], 'subheading');
  if (incumple) cellStyles.push({ row: rows.length, col: 1, fill: 'FDECEB', font: 'C2271C' });
  push([], 'blank');

  const valueCells = (cov: Covenant_DB) => {
    const fmt = covenantNumFmt(cov);
    return periods.map((p, i) => {
      const r = resolveCovenantPeriod(cov, p.stmt.periodDate, p.stmt.period);
      return fmtNum(r.applicable && !hasMissingMonitoringInputs(r.covenant.formula, p.stmt, periods.map(q => q.stmt)) ? covenantExcelValue(r.covenant.formula, colName(4 + i), rowMap, p.stmt, periods.map(q => q.stmt)) : '=""', fmt);
    });
  };
  if (withLimit.length) {
    push(['COVENANTS CON LÍMITE'], 'subheading');
    push(header, 'headers');
    withLimit.forEach(cov => {
      const fmt = covenantNumFmt(cov);
      const last = periods.at(-1)!;
      const lastRule = resolveCovenantPeriod(cov, last.stmt.periodDate, last.stmt.period).covenant;
      const lim = resolveCovenantThreshold(lastRule) ?? resolveCovenantThreshold(cov);
      const op = lastRule.operator !== 'none' ? lastRule.operator : cov.operator;
      const limTxt = lim === null ? 'por periodo' : fmt.includes('%') ? `${(Number(lim) * 100).toFixed(2)}%` : `${Number(lim).toFixed(2)}x`;
      const valueRow = push([cov.name, facility(cov), formulaLabel(cov.formula || cov.name, labels), `${covenantOperatorLabel(op)} ${limTxt}`, lim === null ? null : fmtNum(lim, fmt), ...valueCells(cov)], 'data');
      const statusRow = rows.length + 1;
      push(['', '', 'Cumplimiento', '', '', ...periods.map((p, i) => {
        const r = resolveCovenantPeriod(cov, p.stmt.periodDate, p.stmt.period);
        if (cov.monitoringPaused) return 'SIN MONITOREO';
        if (!r.applicable) return 'NO APLICA';
        if (hasMissingMonitoringInputs(r.covenant.formula, p.stmt, periods.map(q => q.stmt))) return 'SIN DATO';
        const l = resolveCovenantThreshold(r.covenant);
        if (r.covenant.operator === 'none' || l === null) return '';
        const cell = `${colName(FIRST + i)}${valueRow}`;
        const v = evaluateCovValue(r.covenant, p.stmt, periods.map(q => q.stmt));
        if (v !== null && !r.rule) { const ok = compareCovenant(v, r.covenant.operator, Number(l)); cellStyles.push({ row: statusRow, col: FIRST + i, fill: ok ? 'E4F7EC' : 'FDECEB', font: ok ? '128A48' : 'C2271C' }); }
        if (r.rule) return covenantScheduledCompareFormula(cell, String(l), r.covenant, r.rule);
        return `=IFERROR(IF(${cell}${covenantOperatorLabel(r.covenant.operator)}${l},"CUMPLE","INCUMPLE"),"")`;
      })], 'data');
    });
    push([], 'blank');
  }
  if (noLimit.length) {
    push(['INDICADORES DE SEGUIMIENTO (sin límite contractual)'], 'subheading');
    push(header, 'headers');
    noLimit.forEach(cov => push([cov.name, facility(cov), formulaLabel(cov.formula || cov.name, labels), 'Sin límite', null, ...valueCells(cov)], 'data'));
    push([], 'blank');
  }
  if (broken.length) {
    push(['NO SE PUDIERON CALCULAR (revisa la fórmula o las cuentas del covenant)'], 'subheading');
    push(['Covenant', 'Facility', 'Fórmula guardada', 'Motivo'], 'headers');
    broken.forEach(cov => push([cov.name, facility(cov), cov.formula || '—', 'Ninguna cuenta de la fórmula existe en los estados cargados'], 'data'));
  }
  return { name: 'Monitoreo', rows, rowKinds: kinds, cellStyles, freezeRows: 0, colWidths: [34, 22, 54, 14, 11, ...Array(periods.length).fill(13)], wrapColumns: [3] };
}

function compareCovenant(v: number, op: Covenant_DB['operator'], lim: number): boolean {
  if (op === 'gt') return v > lim;
  if (op === 'gte') return v >= lim;
  if (op === 'lt') return v < lim;
  if (op === 'lte') return v <= lim;
  return true;
}

export function buildCovenantsCalculados(
  covenants: Covenant_DB[],
  statements: FinancialStatement_DB[],
  concepts: DefinedConcept[] = [],
  transactionNames: TransactionNameMap = {},
): SheetDef {
  // Solo covenants con límite que se pueden calcular: los indicadores sin límite ya están en Monitoreo (no 4 renglones vacíos).
  const financial = covenants.filter(c => c.type === 'financial' && statements.some(st => {
    const r = resolveCovenantPeriod(c, st.periodDate, st.period);
    return r.applicable && r.covenant.operator !== 'none' && resolveCovenantThreshold(r.covenant) !== null;
  }));
  const periods = normalizedPeriods(statements);
  const labels = formulaLabelsFromStatements(statements, concepts);
  const rowMap = covenantDataRowMap(statements, concepts);

  if (financial.length === 0 || periods.length === 0) {
    return { name: 'Covenants Calculados', rows: [['Sin indicadores financieros definidos']] };
  }

  const rows: SheetDef['rows'] = [
    ['COVENANTS CALCULADOS'],
    ['Cada covenant muestra Real, Límite, Holgura y Cumple. Las celdas de periodos son fórmulas auditables.'],
    [],
    ['Covenant', 'Facility', 'Línea', 'Fórmula / criterio', 'Fuente', ...periods.map(p => p.label)],
  ];
  const statusRowNumbers: number[] = [];

  financial.forEach(cov => {
    const formula = cov.formula || cov.name;
    const threshold = resolveCovenantThreshold(cov);
    const facility = cov.transactionId ? transactionNames[cov.transactionId] || 'Facility sin nombre' : 'General / legacy';
    const opLabel = covenantOperatorLabel(cov.operator);
    const realRow = rows.length + 1;
    const limitRow = realRow + 1;
    const cushionRow = realRow + 2;
    const statusRow = realRow + 3;
    statusRowNumbers.push(statusRow);
    const resolved = periods.map(p => resolveCovenantPeriod(cov, p.stmt.periodDate, p.stmt.period));
    const valueFormulas = periods.map((p, i) => resolved[i].applicable && !hasMissingMonitoringInputs(resolved[i].covenant.formula, p.stmt, periods.map(q => q.stmt)) ? covenantExcelValue(resolved[i].covenant.formula, colName(4 + i), rowMap, p.stmt, periods.map(q => q.stmt)) : '=""');
    const cushionFormulas = periods.map((_, i) => {
      const col = colName(6 + i);
      const { covenant: effective, applicable } = resolved[i];
      return !applicable || effective.operator === 'none' || resolveCovenantThreshold(effective) === null ? '=""' : covenantCushionFormula(`${col}${realRow}`, `${col}${limitRow}`, effective.operator);
    });
    const statusFormulas = periods.map((_, i) => {
      const col = colName(6 + i);
      const { covenant: effective, applicable, rule } = resolved[i];
      if (cov.monitoringPaused) return 'SIN MONITOREO';
      if (!applicable) return 'NO APLICA';
      if (hasMissingMonitoringInputs(effective.formula, periods[i].stmt, periods.map(q => q.stmt))) return 'SIN DATO';
      if (effective.operator === 'none' || resolveCovenantThreshold(effective) === null) return '=""';
      return covenantScheduledCompareFormula(`${col}${realRow}`, `${col}${limitRow}`, effective, rule);
    });

    const fmt = covenantNumFmt(cov);
    rows.push([
      cov.name,
      facility,
      'Real',
      textFormula(formulaLabel(formula, labels)),
      'Datos Covenant',
      ...valueFormulas.map(f => fmtNum(f, fmt)),
    ]);
    rows.push([
      cov.name,
      facility,
      `Límite ${opLabel || 'N/A'}`,
      textFormula(opLabel ? (covenantIsMinimum(cov.operator) ? '=Mínimo requerido' : '=Máximo permitido') : '=Sin límite contractual'),
      'Umbral covenant',
      ...resolved.map(item => { const limit = resolveCovenantThreshold(item.covenant); return !item.applicable || limit === null ? null : fmtNum(limit, fmt); }),
    ]);
    rows.push([
      cov.name,
      facility,
      'Holgura',
      textFormula(covenantIsMinimum(cov.operator) ? '=Real - Límite' : '=Límite - Real'),
      'Cálculo',
      ...cushionFormulas.map(f => fmtNum(f, fmt)),
    ]);
    rows.push([
      cov.name,
      facility,
      'Cumple',
      textFormula(opLabel ? `=IF(Real${opLabel}Límite,"CUMPLE","INCUMPLE")` : '=Sin prueba'),
      'Cálculo',
      ...statusFormulas,
    ]);
    if (resolved.some(item => item.rule)) {
      rows.push([cov.name, facility, 'Regla de vigencia', 'Regla aplicable al corte', 'Configuración contractual', ...resolved.map(item => item.rule?.name || 'Global')]);
      rows.push([cov.name, facility, 'Límite nivel 2', 'Incumplimiento más severo', 'Configuración contractual', ...resolved.map(item => item.applicable && item.rule?.level2 ? fmtNum(resolveCovenantThreshold({ ...item.covenant, threshold: item.rule.level2 }), fmt) : null)]);
    }
    rows.push([]);
  });

  rows.push(
    [],
    ['RESUMEN DE INCUMPLIMIENTOS POR PERIODO'],
    ['Métrica', '', '', 'Fórmula', 'Notas', ...periods.map(p => p.label)],
    [
      'Incumplimientos',
      '',
      '',
      textFormula('=COUNTIF(statuses,"INCUMPLE")'),
      'Cuenta covenants incumplidos por fecha',
      ...periods.map((_, i) => {
        const col = colName(6 + i);
        const statusCells = statusRowNumbers.map(rowNumber => `${col}${rowNumber}`);
        return `=${statusCells.map(cell => `COUNTIF(${cell},"INCUMPLE*")`).join('+')}`;
      }),
    ],
  );

  return {
    name: 'Covenants Calculados',
    rows,
    colWidths: [32, 24, 16, 48, 22, ...Array(periods.length).fill(14)],
    wrapColumns: [1, 2, 4, 5],
  };
}

// CAGR only makes sense for absolute growth metrics (Ingresos, EBITDA,
// Cartera, Activo, Utilidad, Capital) — a ratio like ICAP or DSCR isn't a
// "quantity" that compounds, so it's kept separate from the ratio list below.
const CAGR_METRIC_KEYS: Array<[string, string]> = [
  ['revenue', 'Ingresos'],
  ['ebitda', 'EBITDA'],
  ['managedPortfolio', 'Cartera Administrada'],
  ['totalAssets', 'Activo Total'],
  ['netIncome', 'Utilidad Neta'],
  ['equity', 'Capital Contable'],
];

function yearsBetween(startIso: string, endIso: string): number {
  const start = new Date(startIso).getTime();
  const end = new Date(endIso).getTime();
  if (!Number.isFinite(start) || !Number.isFinite(end)) return 0;
  return Math.max((end - start) / (365.25 * 24 * 60 * 60 * 1000), 0);
}

function buildCagrRows(periods: Array<{ label: string; stmt: FinancialStatement_DB }>, rowMap: Record<string, number>): SheetDef['rows'] {
  if (periods.length < 2) return [];
  const first = periods[0];
  const last = periods.at(-1)!;
  const years = yearsBetween(first.stmt.periodDate, last.stmt.periodDate);
  const rows: SheetDef['rows'] = [
    ['CRECIMIENTO (CAGR)'],
    [`Tasa de crecimiento anual compuesta de ${first.label} a ${last.label} (~${years.toFixed(2)} años). Solo aplica a montos absolutos, no a razones.`],
    [],
    ['Métrica', `CAGR ${first.label} → ${last.label}`],
  ];
  CAGR_METRIC_KEYS.forEach(([key, label]) => {
    const row = rowMap[key];
    if (!row) return;
    const startCell = `'Datos Covenant'!D$${row}`;
    const endCell = `'Datos Covenant'!${colName(3 + periods.length)}$${row}`;
    const formula = years > 0
      ? `=IFERROR(IF(AND(ISNUMBER(${startCell}),ISNUMBER(${endCell}),${startCell}>0),(${endCell}/${startCell})^(1/${years})-1,"n/a"),"n/a")`
      : '"n/a"';
    rows.push([label, fmtNum(formula, '0.0%')]);
  });
  rows.push([]);
  return rows;
}

// ExcelJS has no native chart-object API (verified against its type
// definitions and source — the only "chart" references are about not
// breaking when a *loaded* file already contains a chartsheet). Trend charts
// are rendered on an offscreen canvas and embedded as PNG pictures instead.
// Requires a real DOM (this module runs client-side, invoked from an export
// button click), so it degrades to "no chart" rather than throwing if not.
function renderTrendChartPng(title: string, labels: string[], values: Array<number | null>, isPercent: boolean): string | null {
  if (typeof document === 'undefined') return null;
  const width = 480;
  const height = 260;
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;

  ctx.fillStyle = '#FFFFFF';
  ctx.fillRect(0, 0, width, height);
  ctx.fillStyle = '#' + AX.ink;
  ctx.font = 'bold 13px Arial';
  ctx.fillText(title, 10, 20);

  const padding = { left: 55, right: 15, top: 32, bottom: 34 };
  const plotW = width - padding.left - padding.right;
  const plotH = height - padding.top - padding.bottom;
  const n = values.length;

  const present = values.filter((v): v is number => v !== null && Number.isFinite(v));
  if (!present.length) {
    ctx.fillStyle = '#' + AX.muted;
    ctx.font = '11px Arial';
    ctx.fillText('Sin datos suficientes', padding.left, padding.top + plotH / 2);
    return canvas.toDataURL('image/png').split(',')[1];
  }
  let min = Math.min(...present);
  let max = Math.max(...present);
  if (min === max) {
    const pad = Math.abs(min || 1) * 0.1;
    min -= pad;
    max += pad;
  }
  const range = max - min || 1;
  const xAt = (i: number) => padding.left + (n <= 1 ? plotW / 2 : (i / (n - 1)) * plotW);
  const yAt = (v: number) => padding.top + plotH - ((v - min) / range) * plotH;

  ctx.strokeStyle = '#' + AX.line;
  ctx.fillStyle = '#' + AX.muted;
  ctx.font = '9px Arial';
  ctx.lineWidth = 1;
  const gridLines = 4;
  for (let i = 0; i <= gridLines; i++) {
    const y = padding.top + plotH - (i / gridLines) * plotH;
    ctx.beginPath();
    ctx.moveTo(padding.left, y);
    ctx.lineTo(padding.left + plotW, y);
    ctx.stroke();
    const value = min + (i / gridLines) * range;
    const label = isPercent ? `${(value * 100).toFixed(2)}%` : value.toLocaleString('es-MX', { maximumFractionDigits: 2 });
    ctx.fillText(label, 4, y + 3);
  }

  ctx.strokeStyle = '#' + AX.blue;
  ctx.lineWidth = 2;
  ctx.beginPath();
  let started = false;
  values.forEach((v, i) => {
    if (v === null || !Number.isFinite(v)) { started = false; return; }
    const x = xAt(i);
    const y = yAt(v);
    if (!started) { ctx.moveTo(x, y); started = true; } else { ctx.lineTo(x, y); }
  });
  ctx.stroke();

  ctx.fillStyle = '#' + AX.blue;
  values.forEach((v, i) => {
    if (v === null || !Number.isFinite(v)) return;
    ctx.beginPath();
    ctx.arc(xAt(i), yAt(v), 2.5, 0, Math.PI * 2);
    ctx.fill();
  });

  ctx.fillStyle = '#' + AX.muted;
  ctx.font = '8px Arial';
  ctx.textAlign = 'center';
  const maxLabels = 6;
  const step = Math.max(1, Math.ceil(n / maxLabels));
  labels.forEach((lbl, i) => {
    if (i % step !== 0 && i !== n - 1) return;
    ctx.fillText(lbl, xAt(i), height - 12);
  });
  ctx.textAlign = 'left';

  return canvas.toDataURL('image/png').split(',')[1];
}

// GRÁFICAS — one trend chart per standard ratio across all loaded periods,
// laid out in a 2-column grid of embedded PNGs (see renderTrendChartPng: no
// native chart objects exist in ExcelJS to attach to the live cells instead).
export function buildGraficas(statements: FinancialStatement_DB[]): SheetDef {
  const periods = normalizedPeriods(statements);
  if (!periods.length) return { name: 'Gráficas', rows: [['Sin periodos cargados']] };
  const labels = periods.map(p => p.label);
  // Compute the full ratio set ONCE per period and reuse it for every chart.
  // (Previously standardRatios(p.stmt) — an expensive fuzzy-match over every
  // raw account — was recomputed for each indicator × period, i.e. dozens of
  // times per period; the dominant cost of generating the workbook.)
  const ratiosByPeriod = periods.map(p => standardRatios(p.stmt, statements));
  const byKey = new Map(ratiosByPeriod[ratiosByPeriod.length - 1].map(r => [r.key, r]));
  const rows: SheetDef['rows'] = [
    ['GRÁFICAS — RAZONES Y COVENANTS'],
    ['Tendencia de cada razón estándar a lo largo de los periodos cargados. Estas imágenes son una foto al generar el archivo — no se recalculan solas; vuelve a exportar tras cargar un nuevo periodo.'],
    [],
  ];
  const startRow = rows.length;
  const CHARTS_PER_ROW = 2;
  const COL_STRIDE = 9;
  const ROW_STRIDE = 14;
  const images: SheetDef['images'] = [];
  let chartIndex = 0;
  INDICADOR_KEYS.forEach(key => {
    const meta = byKey.get(key);
    if (!meta) return;
    const values = ratiosByPeriod.map(rs => rs.find(r => r.key === key)?.value ?? null);
    if (!values.some(v => v !== null)) return;
    const isPercent = isPercentCovenant({ name: meta.label, formula: standardRatioFormula(key), description: meta.formula } as Covenant_DB);
    const base64 = renderTrendChartPng(meta.label, labels, values, isPercent);
    if (!base64) return;
    const col = (chartIndex % CHARTS_PER_ROW) * COL_STRIDE;
    const row = startRow + Math.floor(chartIndex / CHARTS_PER_ROW) * ROW_STRIDE;
    images.push({ base64, col, row, width: 480, height: 260 });
    chartIndex++;
  });
  if (!chartIndex) rows.push(['Sin razones con suficientes datos para graficar.']);
  return { name: 'Gráficas', rows, colWidths: Array(20).fill(11), images };
}


// Reporte de pasivos: mismas hojas/estilo Axcess que el reporte de cartera — ver liabilitiesReport.ts.
export async function exportInstitutionalLiabilities(
  liabilities: InstitutionalLiability_DB[], clientName: string, assetLiability: AssetLiabilityAnalysis | null = null, target?: ReservedDownloadTarget,
): Promise<void> {
  await exportToExcel(buildLiabilitiesReportSheets(clientName, liabilities, assetLiability), `Pasivos_Institucionales_${clientName}`, target);
}

// INDICADORES — the full standard ratio set (independent of which ones happen
// to be configured as client covenants), one row per ratio, every value a live
// formula against the "Datos Covenant" sheet. Always built, not gated behind
// the client having covenants configured — ratios are a standard deliverable.
const INDICADOR_KEYS = [
  'ifnb_financial_margin', 'ifnb_operating_profitability', 'ifnb_net_margin', 'ifnb_operating_efficiency',
  'debt_ebitda', 'dscr', 'current_ratio', 'leverage', 'debt_equity', 'capitalization', 'adjusted_capitalization',
  'roa', 'roe', 'past_due_portfolio', 'net_past_due_portfolio', 'past_due_coverage',
  'debt_coverage_productive_assets', 'funding_cost', 'portfolio_yield', 'financial_spread',
  'immediate_liquidity', 'past_due_to_equity',
];

export function buildIndicadores(statements: FinancialStatement_DB[], concepts: DefinedConcept[] = []): SheetDef {
  const periods = normalizedPeriods(statements);
  if (!periods.length) return { name: 'Indicadores', rows: [['Sin periodos cargados']] };
  const rowMap = covenantDataRowMap(statements, concepts);
  const byKey = new Map(standardRatios(periods.at(-1)!.stmt, statements).map(r => [r.key, r]));

  const rows: SheetDef['rows'] = [
    ['INDICADORES FINANCIEROS'],
    ['Cada indicador es una fórmula viva contra la hoja "Datos Covenant" — da clic en cualquier celda para ver de dónde sale.'],
    [],
    ...buildCagrRows(periods, rowMap),
    ['RAZONES'],
    ['Indicador', 'Fórmula', ...periods.map(p => p.label)],
  ];

  INDICADOR_KEYS.forEach(key => {
    const meta = byKey.get(key);
    if (!meta) return;
    const formula = standardRatioFormula(key);
    const fmt = covenantNumFmt({ name: meta.label, formula, description: meta.formula } as Covenant_DB);
    const values = periods.map((_, i) => fmtNum(formulaToExcelCellRefs(formula, colName(4 + i), rowMap), fmt));
    rows.push([meta.label, meta.formula, ...values]);
  });

  return {
    name: 'Indicadores',
    rows,
    colWidths: [34, 46, ...Array(periods.length).fill(13)],
    wrapColumns: [2],
  };
}

export function buildCovenantTrendAnalysis(
  covenants: Covenant_DB[],
  statements: FinancialStatement_DB[],
  clientName: string,
  contractCovenantKeys: string[] = [],
  transactionNames: TransactionNameMap = {},
): SheetDef {
  const performance = prioritizedLatestCovenantPerformance(
    covenants.filter(c => c.type === 'financial'),
    statements,
    contractCovenantKeys,
  );
  const covenantById = new Map(covenants.map(cov => [cov.id, cov]));
  const insight = buildCovenantAnalystInsight(performance);
  const rows: SheetDef['rows'] = [
    [`ANÁLISIS DE TENDENCIA DE COVENANTS — ${clientName.toUpperCase()}`],
    [],
    ['INSIGHT PARA EL ANALISTA'],
    [insight.headline],
    ...insight.bullets.map(bullet => [`• ${bullet}`]),
    [],
    ['PRIORIDAD', 'CONTRATO', 'FACILITY', 'COVENANT', 'ÚLTIMO PERIODO', 'VALOR ACTUAL', 'VALOR ANTERIOR', 'CAMBIO', 'CAMBIO %', 'TENDENCIA', 'ESTADO', 'LÍMITE'],
    ...performance.map((row, index) => [
      index + 1,
      row.isContractCovenant ? 'SÍ' : 'NO',
      covenantById.get(row.covenantId)?.transactionId
        ? transactionNames[covenantById.get(row.covenantId)!.transactionId!] || 'Facility sin nombre'
        : 'General / legacy',
      row.covenantName,
      row.period,
      ...((): Array<FormattedCell | null> => {
        const c = covenantById.get(row.covenantId);
        const f = c ? covenantNumFmt(c) : '#,##0.00';
        const v = (x: number | null | undefined) => (x === null || x === undefined || !Number.isFinite(x) ? null : fmtNum(x, f));
        return [v(row.value), v(row.previousValue), v(row.delta), row.deltaPct === null || row.deltaPct === undefined || !Number.isFinite(row.deltaPct) ? null : fmtNum(row.deltaPct, '0.00%;[Red]-0.00%;-')];
      })(),
      row.movementLabel,
      row.status.toUpperCase(),
      row.operator === 'none' ? 'Sin límite' : `${covenantOperatorLabel(row.operator)} ${row.threshold}`,
    ]),
  ];
  return {
    name: 'Análisis Covenant',
    rows,
    colWidths: [10, 11, 24, 32, 16, 15, 15, 14, 12, 15, 14, 16],
  };
}

function evaluateCovValue(cov: Covenant_DB, s: FinancialStatement_DB, siblings: FinancialStatement_DB[] = []): number | null {
  if (hasMissingMonitoringInputs(resolveCovenantPeriod(cov, s.periodDate, s.period).covenant.formula, s, siblings)) return null;
  if (covenantPeriodRules(cov).length) return evaluateCovenantForStatement(cov, s, siblings).value;
  const formula = cov.formulaByPeriod?.[s.period] || cov.formula || cov.name;
  const computed = evaluateFormula(formula, s, siblings);
  if (computed !== null) return computed;
  const m = s.mappedData;
  const low = formula.toLowerCase();
  if (low.includes('deuda') && low.includes('ebitda')) return m.ebitda ? m.totalDebt / m.ebitda : null;
  if (low.includes('dscr') || (low.includes('ebitda') && low.includes('interes'))) return m.interestExpense ? m.ebitda / m.interestExpense : null;
  if (low.includes('corriente') || low.includes('liquidez')) return m.currentLiabilities ? m.currentAssets / m.currentLiabilities : null;
  if (low.includes('capital') || low.includes('equity')) return m.totalAssets ? (m.equity / m.totalAssets) * 100 : null;
  if (low.includes('capitalización') || low.includes('capitalizacion')) return m.totalAssets ? m.equity / m.totalAssets : null;
  if (low.includes('vencida')) return m.totalDebt && m.currentLiabilities ? m.currentLiabilities / m.totalDebt : null;
  return null;
}

// 6. OBLIGACIONES — templated (matches OBLIGACIONES DE HACER Y NO HACER.xlsx exactly)
export interface HacerNoHacerCompliance {
  log: ComplianceLog;
  month: string;
  transactionNames?: Record<string, string>;
}

async function exportHacerNoHacerExcel(covenants: Covenant_DB[], clientName: string, compliance?: HacerNoHacerCompliance): Promise<void> {
  const ExcelJS = await loadExcelJS();
  const hacer = covenants.filter(c => c.type === 'hacer');
  const noHacer = covenants.filter(c => c.type === 'noHacer');

  const wb = new ExcelJS.Workbook();
  wb.creator = 'FinMonitor';
  wb.created = new Date();
  const ws = wb.addWorksheet('Obligaciones');

  ws.columns = [
    { width: 2.0 },   // A — margin
    { width: 5.0 },   // B — número
    { width: 109.0 }, // C — contenido
    { width: 22.0 },  // D — frecuencia / condiciones
    { width: 2.0 },   // E — margin
  ];

  const BLUE      = 'FF1E1ECC';
  const LT_BLUE   = 'FFEBF3FF';
  const GRAY_NUM  = 'FFF2F2F2';
  const WHITE     = 'FFFFFFFF';

  const thinLine = { style: 'thin' as const, color: { argb: 'FFBFBFBF' } };
  const allBorders = { left: thinLine, right: thinLine, top: thinLine, bottom: thinLine };

  const put = (row: number, col: number, value: string | number | null, opts: {
    bg?: string; fg?: string; bold?: boolean; sz?: number;
    align?: 'left' | 'center' | 'right'; bdr?: boolean; wrap?: boolean;
  } = {}) => {
    const cell = ws.getCell(row, col);
    cell.value = value;
    cell.fill  = { type: 'pattern', pattern: 'solid', fgColor: { argb: opts.bg ?? WHITE } };
    cell.font  = { name: 'Arial', size: opts.sz ?? 9, bold: opts.bold ?? false, color: { argb: opts.fg ?? 'FF000000' } };
    cell.alignment = { horizontal: opts.align ?? 'left', vertical: 'middle', wrapText: opts.wrap ?? false };
    if (opts.bdr) cell.border = allBorders;
  };

  let r = 1;

  // spacer rows 1–3
  ws.mergeCells(r, 1, r, 5); ws.getRow(r).height = 4.5;  r++;
  ws.getRow(r).height = 24.0; r++;
  ws.mergeCells(r, 1, r, 5); ws.getRow(r).height = 4.5;  r++;

  // Title — B4:E4
  ws.mergeCells(r, 2, r, 5);
  put(r, 2, 'OBLIGACIONES DE HACER Y NO HACER', { bg: BLUE, fg: 'FFFFFFFF', bold: true, sz: 9, bdr: true });
  ws.getRow(r).height = 21.75; r++;

  // Subtitle — B5:E5
  ws.mergeCells(r, 2, r, 5);
  const dateStr = new Date().toLocaleDateString('es-MX', { day: '2-digit', month: 'long', year: 'numeric' });
  put(r, 2, `Documento informativo · ${clientName} · ${dateStr}`, { bg: LT_BLUE, sz: 8, bdr: true });
  ws.getRow(r).height = 13.5; r++;

  // spacer row 6
  ws.getRow(r).height = 7.5; r++;

  // Disclaimer — B7:D7
  ws.mergeCells(r, 2, r, 4);
  put(r, 2,
    'Este documento es un resumen ejecutivo sobre las obligaciones contractuales. ' +
    'Las obligaciones completas, sus definiciones y consecuencias de incumplimiento constan en el Contrato de Crédito respectivo.',
    { bg: WHITE, sz: 8, bdr: true, wrap: true });
  ws.getRow(r).height = 19.5; r++;

  // spacer row 8
  ws.getRow(r).height = 7.5; r++;

  // ── I. HACER ────────────────────────────────────────────────────────────────
  ws.mergeCells(r, 2, r, 4);
  put(r, 2, '  I.  OBLIGACIONES DE HACER', { bg: BLUE, fg: 'FFFFFFFF', bold: true, sz: 9, bdr: true });
  ws.getRow(r).height = 13.5; r++;

  put(r, 2, '#',                  { bg: BLUE, fg: 'FFFFFFFF', bold: true, sz: 8, bdr: true, align: 'center' });
  put(r, 3, 'Obligación',         { bg: BLUE, fg: 'FFFFFFFF', bold: true, sz: 8, bdr: true, align: 'center' });
  put(r, 4, 'Frecuencia / Plazo', { bg: BLUE, fg: 'FFFFFFFF', bold: true, sz: 8, bdr: true, align: 'center' });
  ws.getRow(r).height = 13.5; r++;

  if (hacer.length === 0) {
    put(r, 2, '', { bdr: true });
    put(r, 3, 'Sin obligaciones de hacer registradas', { sz: 9, bdr: true });
    put(r, 4, '', { bdr: true });
    ws.getRow(r).height = 19.5; r++;
  }
  for (let i = 0; i < hacer.length; i++) {
    const bg = i % 2 === 0 ? LT_BLUE : WHITE;
    put(r, 2, String(i + 1), { bg: GRAY_NUM, bold: true, sz: 9, bdr: true, align: 'center' });
    put(r, 3, hacer[i].description || hacer[i].name, { bg, sz: 9, bdr: true, wrap: true });
    put(r, 4, '',                                    { bg, sz: 9, bdr: true });
    ws.getRow(r).height = 19.5; r++;
  }

  // spacer between sections
  ws.getRow(r).height = 15.75; r++;

  // ── II. NO HACER ────────────────────────────────────────────────────────────
  ws.mergeCells(r, 2, r, 4);
  put(r, 2, '  II.  OBLIGACIONES DE NO HACER', { bg: BLUE, fg: 'FFFFFFFF', bold: true, sz: 9, bdr: true });
  ws.getRow(r).height = 13.5; r++;

  put(r, 2, '#',                           { bg: BLUE, fg: 'FFFFFFFF', bold: true, sz: 8, bdr: true, align: 'center' });
  put(r, 3, 'Restricción',                 { bg: BLUE, fg: 'FFFFFFFF', bold: true, sz: 8, bdr: true, align: 'center' });
  put(r, 4, 'Condiciones / Excepciones',   { bg: BLUE, fg: 'FFFFFFFF', bold: true, sz: 8, bdr: true, align: 'center' });
  ws.getRow(r).height = 13.5; r++;

  if (noHacer.length === 0) {
    put(r, 2, '', { bdr: true });
    put(r, 3, 'Sin obligaciones de no hacer registradas', { sz: 9, bdr: true });
    put(r, 4, '', { bdr: true });
    ws.getRow(r).height = 19.5; r++;
  }
  for (let i = 0; i < noHacer.length; i++) {
    const bg = i % 2 === 0 ? LT_BLUE : WHITE;
    put(r, 2, String(i + 1), { bg: GRAY_NUM, bold: true, sz: 9, bdr: true, align: 'center' });
    put(r, 3, noHacer[i].description || noHacer[i].name, { bg, sz: 9, bdr: true, wrap: true });
    put(r, 4, '',                                        { bg, sz: 9, bdr: true });
    ws.getRow(r).height = 19.5; r++;
  }
  ws.getRow(r).height = 15.75;

  if (compliance) addComplianceSheets(wb, [...hacer, ...noHacer], compliance);

  const buf = await wb.xlsx.writeBuffer();
  downloadBlob(
    new Blob([buf as ArrayBuffer], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }),
    `${todayStamp()} - Obligaciones_${clientName}.xlsx`,
  );
}

// Matriz mes a mes (12 meses al mes de revisión) + bitácora de incumplimientos con su motivo.
function addComplianceSheets(wb: any, covenants: Covenant_DB[], c: HacerNoHacerCompliance) {
  const months = monthsEndingAt(c.month, 12);
  const STYLE: Record<string, { text: string; fill: string; font: string }> = {
    cumple: { text: '✓', fill: 'FFE4F7EC', font: 'FF128A48' },
    incumple: { text: '✗', fill: 'FFFDECEB', font: 'FFC2271C' },
    na: { text: 'N.A.', fill: 'FFF1F5F9', font: 'FF64748B' },
  };
  const header = (ws: any, values: string[]) => {
    const row = ws.addRow(values);
    row.eachCell((cell: any) => {
      cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF1430E6' } };
      cell.font = { name: 'Arial', size: 9, bold: true, color: { argb: 'FFFFFFFF' } };
      cell.alignment = { horizontal: 'center', vertical: 'middle', wrapText: true };
    });
  };

  const ws = wb.addWorksheet('Cumplimiento mensual', { views: [{ state: 'frozen', xSplit: 3, ySplit: 3 }] });
  ws.columns = [{ width: 48 }, { width: 10 }, { width: 24 }, ...months.map(() => ({ width: 9 })), { width: 10 }, { width: 10 }, { width: 12 }];
  ws.addRow([`CUMPLIMIENTO MENSUAL — al ${complianceMonthLabel(c.month)}`]).font = { name: 'Arial', size: 11, bold: true, color: { argb: 'FF1430E6' } };
  ws.addRow(['✓ cumple · ✗ incumple · N.A. no aplica · vacío = pendiente de revisar']).font = { name: 'Arial', size: 8, italic: true, color: { argb: 'FF5D6B8A' } };
  header(ws, ['Obligación', 'Tipo', 'Contrato', ...months.map(complianceMonthLabel), 'Cumple', 'Incumple', '% cumple']);
  // Conteos con fórmula (CONTAR.SI sobre ✓/✗) para que el resumen se pueda verificar en el propio archivo.
  const firstM = colName(4), lastM = colName(3 + months.length), cCol = 4 + months.length;
  const firstDataRow = ws.rowCount + 1;
  covenants.forEach(cov => {
    const row = ws.addRow([
      cov.name, cov.type === 'hacer' ? 'Hacer' : 'No hacer', `${(cov.transactionId && c.transactionNames?.[cov.transactionId]) || 'General'}${cov.monitoringPaused ? ' · Sin monitoreo (historial)' : ''}`,
      ...months.map(m => { const e = c.log[cov.id]?.[m]; return e ? STYLE[e.status].text : ''; }),
    ]);
    row.font = { name: 'Arial', size: 9 };
    months.forEach((m, i) => {
      const e = c.log[cov.id]?.[m];
      const cell = row.getCell(4 + i);
      cell.alignment = { horizontal: 'center' };
      if (!e) return;
      cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: STYLE[e.status].fill } };
      cell.font = { name: 'Arial', size: 9, bold: true, color: { argb: STYLE[e.status].font } };
      if (e.reason) cell.note = e.reason;
    });
    const r = row.number;
    row.getCell(cCol).value = { formula: `COUNTIF(${firstM}${r}:${lastM}${r},"${STYLE.cumple.text}")` } as any;
    row.getCell(cCol + 1).value = { formula: `COUNTIF(${firstM}${r}:${lastM}${r},"${STYLE.incumple.text}")` } as any;
    row.getCell(cCol + 2).value = { formula: `IFERROR(${colName(cCol)}${r}/(${colName(cCol)}${r}+${colName(cCol + 1)}${r}),"")` } as any;
    row.getCell(cCol + 2).numFmt = '0.00%';
    [cCol, cCol + 1, cCol + 2].forEach(k => { row.getCell(k).alignment = { horizontal: 'center' }; row.getCell(k).font = { name: 'Arial', size: 9, bold: true }; });
  });
  if (covenants.length) {
    const lastDataRow = ws.rowCount;
    const t = ws.addRow(['TOTAL', '', '', ...months.map(() => ''), '', '', '']);
    t.getCell(cCol).value = { formula: `SUM(${colName(cCol)}${firstDataRow}:${colName(cCol)}${lastDataRow})` } as any;
    t.getCell(cCol + 1).value = { formula: `SUM(${colName(cCol + 1)}${firstDataRow}:${colName(cCol + 1)}${lastDataRow})` } as any;
    t.getCell(cCol + 2).value = { formula: `IFERROR(${colName(cCol)}${t.number}/(${colName(cCol)}${t.number}+${colName(cCol + 1)}${t.number}),"")` } as any;
    t.getCell(cCol + 2).numFmt = '0.00%';
    t.font = { name: 'Arial', size: 9, bold: true };
    t.eachCell(cell => { cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFE4F7EC' } }; cell.border = { top: { style: 'thin' } }; });
  }

  const wb2 = wb.addWorksheet('Historial de incumplimientos', { views: [{ state: 'frozen', ySplit: 1 }] });
  wb2.columns = [{ width: 10 }, { width: 44 }, { width: 24 }, { width: 70 }, { width: 14 }, { width: 28 }, { width: 22 }, { width: 14 }];
  header(wb2, ['Mes', 'Obligación', 'Contrato', 'Motivo', 'Fuente', 'Certificado', 'Capturó', 'Fecha']);
  const rows: any[][] = [];
  covenants.forEach(cov => Object.entries(c.log[cov.id] || {}).forEach(([m, e]) => {
    if (e.status !== 'incumple') return;
    rows.push([m, cov.name, (cov.transactionId && c.transactionNames?.[cov.transactionId]) || 'General', e.reason || '', e.source === 'certificado' ? 'Certificado' : 'Manual', e.certificate || '', e.userName || '', (e.updatedAt || '').slice(0, 10)]);
  }));
  rows.sort((a, b) => (a[0] < b[0] ? 1 : a[0] > b[0] ? -1 : 0)).forEach(r => {
    const row = wb2.addRow([complianceMonthLabel(r[0]), ...r.slice(1)]);
    row.font = { name: 'Arial', size: 9 };
    row.getCell(4).alignment = { wrapText: true, vertical: 'top' };
  });
  if (!rows.length) wb2.addRow(['—', 'Sin incumplimientos registrados']);
}

// 7. TRANSACCIONES
export function buildTransacciones(transactions: Transaction[]): SheetDef {
  const rows: SheetDef['rows'] = [
    ['TRANSACCIONES'],
    [],
    ['Nombre', 'Tipo de Crédito', 'Monto', 'Moneda', 'Fecha', 'Firma', 'Vencimiento', 'Descripción'],
    ...transactions.map(t => [
      t.name, t.creditType, parseFinancialNumber(t.originalAmount), t.currency,
      fmtDate(t.date), fmtDate(t.signedAt), fmtDate(t.maturityAt), t.description,
    ]),
  ];
  return {
    name: 'Transacciones',
    rows,
    colWidths: [28, 20, 16, 10, 14, 14, 14, 40],
  };
}

// 8. LOAN TAPE
export function buildLoanTape(tapes: LoanTape_DB[], contexts = buildLoanTapeExportContexts(tapes)): SheetDef {
  const contextById = new Map(contexts.map(context => [context.tape.id, context]));
  const rows: SheetDef['rows'] = [
    ['LOAN TAPES'],
    [],
    ['Nombre', 'Tipo', 'Fecha Carga', 'Archivo', 'Preparación', 'Analizable', 'Campos críticos', 'Siguiente acción'],
    ...tapes.map(t => {
      const profile = contextById.get(t.id)?.profile;
      return [
        t.name,
        t.tapeType,
        fmtDate(t.uploadDate),
        t.fileName || '',
        profile?.readinessScore ?? null,
        profile?.canAnalyze ? 'Sí' : 'No',
        profile?.missingFields.filter(field => field.severity !== 'low').map(field => field.field).join(', ') || 'Ninguno',
        profile?.nextActions[0] || 'Sin acciones críticas',
      ];
    }),
  ];

  // Loan tapes are loaded newest-first; append legacy array data from the latest.
  const latest = tapes[0];
  if (latest?.extractedData) {
    const data = latest.extractedData;
    if (Array.isArray(data) && data.length > 0) {
      rows.push([]);
      rows.push(['DATOS EXTRAÍDOS — ' + latest.name]);
      const keys = Object.keys(data[0]);
      rows.push(keys);
      for (const row of data) rows.push(keys.map(k => row[k] ?? null));
    }
  }

  return {
    name: 'Loan Tape',
    rows,
    colWidths: [30, 16, 14, 32, 14, 12, 34, 60],
    wrapColumns: [7, 8],
  };
}

function rowsFromObjects(title: string, rowsIn?: any[], preferredKeys?: string[]): SheetDef['rows'] {
  const rows: SheetDef['rows'] = [[title], []];
  if (!rowsIn?.length) {
    rows.push(['Sin datos']);
    return rows;
  }
  const keys = preferredKeys?.length ? preferredKeys : Array.from(new Set(rowsIn.flatMap(row => Object.keys(row || {}))));
  rows.push(keys);
  rowsIn.forEach(row => rows.push(keys.map(k => row?.[k] ?? null)));
  return rows;
}

function portableValue(value: any): string | number | null {
  if (value === null || value === undefined) return null;
  if (typeof value === 'number' || typeof value === 'string') return value;
  if (typeof value === 'boolean') return value ? 'Sí' : 'No';
  return JSON.stringify(value);
}

function workspaceBlockColumns(block: LoanTapeWorkspaceBlock) {
  if (block.columns?.length) return block.columns;
  return Object.keys(block.data[0] || {}).map(key => ({ key, label: key }));
}

function buildLoanTapeAnalystSheet(tapes: LoanTape_DB[]): SheetDef {
  const rows: SheetDef['rows'] = [['ANÁLISIS GUARDADO DEL LOAN TAPE'], []];

  tapes.forEach((tape, tapeIndex) => {
    const state = normalizeLoanTapeAnalystState(tape.analystState);
    if (tapeIndex > 0) rows.push([]);
    rows.push([`${tape.name.toUpperCase()} — WORKSPACE`]);
    rows.push(['Archivo', tape.fileName || tape.name, 'Actualizado', state.updatedAt ? fmtDate(state.updatedAt) : 'N/D']);

    if (state.qa.question || state.qa.answer || state.qa.draft) {
      rows.push([]);
      rows.push(['Q&A GUARDADO']);
      rows.push(['Campo', 'Contenido']);
      if (state.qa.question) rows.push(['Pregunta', state.qa.question]);
      if (state.qa.answer) rows.push(['Respuesta', state.qa.answer]);
      if (state.qa.draft && state.qa.draft !== state.qa.question) rows.push(['Borrador', state.qa.draft]);
    }

    if (!state.workspaceBlocks.length) {
      rows.push([]);
      rows.push(['Sin bloques de análisis guardados']);
      return;
    }

    state.workspaceBlocks.forEach((block, blockIndex) => {
      const columns = workspaceBlockColumns(block);
      rows.push([]);
      rows.push([`BLOQUE ${blockIndex + 1} — ${block.title}`]);
      rows.push(['Tipo', block.type, 'Creado', fmtDate(block.createdAt)]);
      rows.push(['Prompt', block.prompt]);
      rows.push(['Descripción', block.description]);
      rows.push([]);
      rows.push(columns.map(column => column.label));
      block.data.forEach(item => rows.push(columns.map(column => portableValue(item[column.key]))));
    });
  });

  return {
    name: 'Analisis Guardado',
    rows,
    colWidths: [30, 30, 22, 22, 18, 18, 18, 18, 18, 18, 18, 18],
    wrapColumns: [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12],
  };
}

// Lo que el cliente reporta, completo y tal cual (incluidas columnas en 0), más un diagnóstico por columna con alertas.
function buildReportedColumnsSheets(tapes: LoanTape_DB[]): SheetDef[] {
  const sources = tapes.flatMap(tape => {
    const tables: SourceTable[] = Array.isArray(tape.extractedData?._source) ? tape.extractedData._source : [];
    const mapping = Array.isArray(tape.extractedData?._mappingReport) ? tape.extractedData._mappingReport : [];
    return tables.map(table => ({ tape, table, profile: profileSourceColumns(table, mapping) }));
  });
  if (!sources.length) {
    return [{ name: 'Columnas Reportadas', rows: [['COLUMNAS REPORTADAS POR EL CLIENTE'], [], ['Este loan tape se cargó antes de que la app guardara las columnas originales. Vuelve a subir el archivo para verlas aquí.']], colWidths: [90] }];
  }
  const ALERT = { fill: 'FFF4DB', font: '9A6B00' };
  const profileRows: SheetDef['rows'] = [['COLUMNAS REPORTADAS POR EL CLIENTE'], ['Todas las columnas del archivo, aunque vengan en 0. "Alerta" marca las que vienen completas en 0 o vacías: el cliente las reporta, confirma si es correcto.'], [], ['Archivo', 'Hoja', 'Columna reportada', 'Usada como', 'Con dato', 'En 0', 'Total', 'Alerta']];
  const cellStyles: NonNullable<SheetDef['cellStyles']> = [];
  sources.forEach(({ tape, table, profile }) => profile.forEach(col => {
    profileRows.push([tape.fileName || tape.name, table.sheet, col.header, col.mappedTo || 'No se usa en el análisis', col.filled, col.zeros, col.total === null ? null : fmtNum(col.total, '#,##0.00'), col.flagText]);
    if (col.flag) cellStyles.push({ row: profileRows.length, col: 8, ...ALERT });
  }));
  const sheets: SheetDef[] = [{ name: 'Columnas Reportadas', rows: profileRows, colWidths: [30, 18, 34, 26, 10, 10, 18, 34], cellStyles, freezeRows: 4 }];
  sources.forEach(({ tape, table }, idx) => {
    const name = sources.length === 1 ? 'Datos Reportados' : `Reportados ${idx + 1}`;
    sheets.push({
      name,
      rows: [[`DATOS REPORTADOS — ${tape.fileName || tape.name} · hoja "${table.sheet}"`], [], table.headers, ...table.rows.map(r => r.map(v => (typeof v === 'boolean' ? (v ? 'Sí' : 'No') : v)))],
      colWidths: table.headers.map(h => Math.min(28, Math.max(10, String(h).length + 2))),
      freezeRows: 3,
    });
  });
  return sheets;
}

export function buildLoanTapeSheets(tapes: LoanTape_DB[]): SheetDef[] {
  const contexts = buildLoanTapeExportContexts(tapes);
  const summary = buildLoanTape(tapes, contexts);
  const allStandardized = contexts.flatMap(context => context.standardizedRows.map(row => ({ archivo: context.tape.fileName || context.tape.name, ...row })));
  const mapping = contexts.flatMap(context => context.mappingReport.map(row => ({ archivo: context.tape.fileName || context.tape.name, ...row })));
  const primaryContext = contexts[0];
  const analysis = primaryContext?.analysis || {} as any;
  const concentrations = analysis.concentrations || {};
  const anomalies = analysis.anomalies || {};

  return [
    summary,
    buildLoanTapeReadinessSheet(contexts),
    buildLoanTapeAnalystSheet(tapes),
    ...buildReportedColumnsSheets(tapes),
    {
      name: 'Datos Estandarizados',
      rows: rowsFromObjects('DATOS ESTANDARIZADOS', allStandardized, ['archivo', 'loan_id', 'client', 'amount', 'outstanding_balance', 'interest_rate', 'loan_status', 'start_date', 'end_date', 'loan_type', 'days_overdue', 'currency', 'industry', 'state', 'file_date']),
      colWidths: [32, 18, 28, 16, 18, 14, 16, 14, 14, 20, 12, 10, 18, 18, 14],
    },
    {
      name: 'Mapeo',
      rows: rowsFromObjects('MAPEO DE COLUMNAS', mapping, ['archivo', 'source_header', 'target_term', 'confidence', 'reasoning']),
      colWidths: [32, 28, 22, 14, 42],
    },
    {
      name: 'Validacion',
      rows: rowsFromObjects('VALIDACION DE DATOS', analysis.validation, ['loan_id', 'rule_id', 'field', 'message', 'severity']),
      colWidths: [20, 22, 20, 55, 14],
    },
    {
      name: 'Concentraciones',
      rows: [
        ...rowsFromObjects('CONCENTRACION POR CLIENTE', concentrations.by_client, ['name', 'count', 'balance', 'pct']),
        [],
        ...rowsFromObjects('CONCENTRACION POR PRODUCTO', concentrations.by_loan_type, ['name', 'count', 'balance', 'pct', 'avg_interest_rate', 'avg_term_months', 'avg_days_overdue', 'min_amount', 'max_amount', 'avg_amount']),
        [],
        ...rowsFromObjects('CONCENTRACION POR ESTADO', concentrations.by_state, ['name', 'count', 'balance', 'pct']),
        [],
        ...rowsFromObjects('CONCENTRACION POR INDUSTRIA', concentrations.by_industry, ['name', 'count', 'balance', 'pct']),
        [],
        ...rowsFromObjects('CONCENTRACION POR SOCIEDAD', concentrations.by_entity || [], ['name', 'count', 'balance', 'pct']),
      ],
      colWidths: [28, 14, 18, 12, 14, 14, 14, 16, 16, 16],
    },
    {
      name: 'Anomalias',
      rows: [
        ...rowsFromObjects('NUEVOS CREDITOS', anomalies.new_loans, ['loan_id', 'outstanding_balance', 'start_date', 'category', 'percentage']),
        [],
        ...rowsFromObjects('CREDITOS QUE DESAPARECEN', anomalies.disappeared_loans, ['loan_id', 'outstanding_balance', 'end_date', 'category', 'days_overdue_prev', 'percentage']),
        [],
        ...rowsFromObjects('VENCIDOS AUN ACTIVOS', anomalies.ended_loans, ['loan_id', 'outstanding_balance', 'end_date', 'days_overdue']),
        [],
        ...rowsFromObjects('DPD DETERIORO', anomalies.dpd_deterioration, ['loan_id', 'days_overdue_prev', 'days_overdue_latest']),
        [],
        ...rowsFromObjects('DPD MEJORA', anomalies.dpd_improvement, ['loan_id', 'days_overdue_prev', 'days_overdue_latest']),
        [],
        ...rowsFromObjects('DPD INCONSISTENTE', anomalies.dpd_inconsistency, ['loan_id', 'days_overdue_prev', 'days_overdue_latest', 'delta_days_overdue', 'category']),
        [],
        ...rowsFromObjects('CAMBIOS DE CONDICION', anomalies.condition_changes, ['loan_id', 'field_changed', 'value_prev', 'value_latest']),
      ],
      colWidths: [22, 18, 14, 24, 18, 14],
    },
  ];
}

function buildLoanTapeReadinessSheet(contexts: LoanTapeExportContext[]): SheetDef {
  const rows: SheetDef['rows'] = [['PREPARACIÓN Y CONTEXTO ANALÍTICO DEL LOAN TAPE'], []];

  contexts.forEach((context, contextIndex) => {
    const { tape, profile, analysis } = context;
    if (contextIndex > 0) rows.push([]);
    rows.push([`${tape.name.toUpperCase()} — DIAGNÓSTICO`]);
    rows.push(['Indicador', 'Valor', 'Contexto']);
    rows.push(
      ['Score de preparación', profile.readinessScore, 'Escala 0-100 calculada por completitud y validaciones'],
      ['Se puede analizar', profile.canAnalyze ? 'Sí' : 'No', profile.canAnalyze ? 'Hay campos suficientes para análisis local' : 'Faltan campos base para conclusiones confiables'],
      ['Registros', profile.totalRows, `Último corte: ${profile.latestFileDate || 'No identificado'} · ${profile.latestRows} registros en el corte`],
      ['Campos mapeados', profile.mappedFields.length, profile.mappedFields.join(', ') || 'Ninguno'],
      ['Alertas de validación', profile.validationCount, `${profile.duplicateCount} duplicado(s) detectado(s)`],
      ['Riesgo local', analysis.riskScore ?? 'N/D', Number.isFinite(analysis.riskScore) ? `Estado: ${analysis.overallStatus || 'N/D'} · Tendencia: ${analysis.trendDirection || 'N/D'}` : 'No evaluable: falta detalle o cobertura de DPD'],
    );
    rows.push([]);
    rows.push(['CAMPOS CRÍTICOS FALTANTES']);
    rows.push(['Campo', 'Mapeado', 'Filas vacías', '% vacío', 'Severidad', 'Impacto']);
    const missing = profile.missingFields.filter(field => field.severity !== 'low');
    if (missing.length) {
      missing.forEach(field => rows.push([
        field.field,
        field.mapped ? 'Sí' : 'No',
        field.missingRows,
        field.missingPct,
        field.severity,
        field.impact,
      ]));
    } else {
      rows.push(['Ninguno', 'Sí', 0, 0, 'low', 'No hay campos críticos faltantes relevantes.']);
    }
    rows.push([]);
    rows.push(['SIGUIENTES ACCIONES']);
    rows.push(['Prioridad', 'Acción', 'Fuente']);
    (profile.nextActions.length ? profile.nextActions : ['Sin acciones críticas pendientes.']).forEach((action, index) => {
      rows.push([index + 1, action, 'Perfil local determinístico']);
    });
    rows.push([]);
    rows.push(['CONTEXTO DE ANÁLISIS LOCAL']);
    rows.push(['Resumen', analysis.executiveSummary || 'Sin resumen local', '']);
    rows.push(['Métrica', 'Valor actual', 'Valor anterior', 'Cambio', 'Tendencia', 'Estado']);
    (analysis.metrics || []).forEach(metric => rows.push([
      metric.name,
      metric.latestValue,
      metric.previousValue || '',
      metric.change || '',
      metric.trend || '',
      metric.status || '',
    ]));
    rows.push([]);
    rows.push(['HALLAZGOS LOCALES RELEVANTES']);
    rows.push(['Severidad', 'Categoría', 'Hallazgo', 'Detalle', 'Recomendación']);
    const findings = (analysis.findings || []).slice(0, 12);
    if (findings.length) {
      findings.forEach(finding => rows.push([
        finding.severity,
        finding.category,
        finding.title,
        finding.detail,
        finding.recommendation,
      ]));
    } else {
      rows.push(['low', 'Análisis local', 'Sin hallazgos adicionales', '', '']);
    }
  });

  return {
    name: 'Preparacion',
    rows,
    colWidths: [28, 24, 24, 18, 22, 64],
    wrapColumns: [1, 2, 3, 4, 5, 6],
  };
}

function loanTapePdfPage(title: string, subtitle: string): HTMLDivElement {
  const page = document.createElement('div');
  page.className = 'export-page';
  Object.assign(page.style, {
    width: '794px',
    minHeight: '1123px',
    padding: '54px',
    boxSizing: 'border-box',
    background: '#ffffff',
    color: '#1e293b',
    fontFamily: 'Arial, Helvetica, sans-serif',
  });
  const heading = document.createElement('h1');
  heading.textContent = title;
  Object.assign(heading.style, { margin: '0', fontSize: '28px', color: '#0f172a' });
  const subheading = document.createElement('p');
  subheading.textContent = subtitle;
  Object.assign(subheading.style, { margin: '8px 0 28px', fontSize: '12px', color: '#64748b' });
  page.append(heading, subheading);
  return page;
}

function appendPdfSection(page: HTMLElement, title: string, rows: Array<[string, string]>, accent = '#312e81') {
  const section = document.createElement('section');
  section.style.marginBottom = '24px';
  const heading = document.createElement('h2');
  heading.textContent = title;
  Object.assign(heading.style, {
    margin: '0 0 10px',
    padding: '9px 12px',
    fontSize: '12px',
    textTransform: 'uppercase',
    letterSpacing: '0.08em',
    color: '#ffffff',
    background: accent,
  });
  section.appendChild(heading);
  rows.forEach(([label, value], index) => {
    const row = document.createElement('div');
    Object.assign(row.style, {
      display: 'grid',
      gridTemplateColumns: '190px 1fr',
      gap: '14px',
      padding: '9px 10px',
      fontSize: '11px',
      lineHeight: '1.35',
      background: index % 2 ? '#f8fafc' : '#ffffff',
      borderBottom: '1px solid #e2e8f0',
    });
    const labelEl = document.createElement('strong');
    labelEl.textContent = label;
    const valueEl = document.createElement('span');
    valueEl.textContent = value;
    row.append(labelEl, valueEl);
    section.appendChild(row);
  });
  page.appendChild(section);
}

function workspaceBlockPdfRows(block: LoanTapeWorkspaceBlock) {
  const columns = workspaceBlockColumns(block);
  return block.data.map((item, index) => {
    const values = columns.map(column => `${column.label}: ${portableValue(item[column.key]) ?? '—'}`);
    return [`${index + 1}`, values.join(' · ')] as [string, string];
  });
}

function buildLoanTapePdfPages(tapes: LoanTape_DB[], clientName: string): HTMLDivElement[] {
  const contexts = buildLoanTapeExportContexts(tapes);
  return contexts.flatMap(context => {
    const { tape, profile, analysis } = context;
    const subtitle = `${clientName || 'Cliente'} · ${tape.fileName || tape.name} · Exportado ${new Date().toLocaleDateString('es-MX')}`;
    const overview = loanTapePdfPage(`Loan Tape — ${tape.name}`, subtitle);
    appendPdfSection(overview, 'Preparación para análisis', [
      ['Score de preparación', `${profile.readinessScore}/100`],
      ['Se puede analizar', profile.canAnalyze ? 'Sí' : 'No'],
      ['Registros', String(profile.totalRows)],
      ['Último corte', profile.latestFileDate || 'No identificado'],
      ['Campos mapeados', profile.mappedFields.join(', ') || 'Ninguno'],
      ['Validaciones', `${profile.validationCount} alerta(s), ${profile.duplicateCount} duplicado(s)`],
    ]);
    appendPdfSection(overview, 'Campos críticos faltantes',
      (profile.missingFields.filter(field => field.severity !== 'low').slice(0, 9).map(field => [
        `${field.field} · ${field.severity}`,
        `${field.mapped ? `${(field.missingPct * 100).toFixed(2)}% vacío` : 'No mapeado'}. ${field.impact}`,
      ]) as Array<[string, string]>).concat(
        profile.missingFields.every(field => field.severity === 'low')
          ? [['Estado', 'No hay campos críticos faltantes relevantes.']]
          : [],
      ),
      '#be123c',
    );
    appendPdfSection(overview, 'Siguientes acciones',
      (profile.nextActions.length ? profile.nextActions : ['Sin acciones críticas pendientes.'])
        .map((action, index) => [`${index + 1}`, action]),
      '#b45309',
    );

    const local = loanTapePdfPage(`Contexto analítico local — ${tape.name}`, subtitle);
    appendPdfSection(local, 'Lectura ejecutiva', [
      ['Estado / riesgo', Number.isFinite(analysis.riskScore) ? `${analysis.overallStatus || 'N/D'} · ${analysis.riskScore}/100` : 'No evaluable · N/D'],
      ['Tendencia', analysis.trendDirection || 'N/D'],
      ['Resumen', analysis.executiveSummary || 'Sin resumen local'],
    ]);
    appendPdfSection(local, 'Métricas locales',
      (analysis.metrics || []).slice(0, 8).map(metric => [
        metric.name,
        `${metric.latestValue}${metric.previousValue ? ` · anterior ${metric.previousValue}` : ''}${metric.change ? ` · cambio ${metric.change}` : ''}`,
      ]),
    );
    appendPdfSection(local, 'Hallazgos y recomendaciones',
      (analysis.findings || []).slice(0, 10).map(finding => [
        `${finding.severity} · ${finding.category}`,
        `${finding.title}. ${finding.detail}${finding.recommendation ? ` Recomendación: ${finding.recommendation}` : ''}`,
      ]),
      '#0f766e',
    );

    const analystState = normalizeLoanTapeAnalystState(tape.analystState);
    const analystPages: HTMLDivElement[] = [];
    if (analystState.qa.question || analystState.qa.answer || analystState.qa.draft) {
      const qaPage = loanTapePdfPage(`Q&A guardado — ${tape.name}`, subtitle);
      appendPdfSection(qaPage, 'Consulta del analista', [
        ...(analystState.qa.question ? [['Pregunta', analystState.qa.question] as [string, string]] : []),
        ...(analystState.qa.answer ? [['Respuesta', analystState.qa.answer] as [string, string]] : []),
        ...(analystState.qa.draft && analystState.qa.draft !== analystState.qa.question
          ? [['Borrador', analystState.qa.draft] as [string, string]]
          : []),
      ], '#4338ca');
      analystPages.push(qaPage);
    }

    analystState.workspaceBlocks.forEach((block, blockIndex) => {
      const dataRows = workspaceBlockPdfRows(block);
      const chunks = dataRows.length
        ? Array.from({ length: Math.ceil(dataRows.length / 12) }, (_, index) => dataRows.slice(index * 12, (index + 1) * 12))
        : [[]];
      chunks.forEach((chunk, chunkIndex) => {
        const page = loanTapePdfPage(
          `${block.title}${chunks.length > 1 ? ` — ${chunkIndex + 1}/${chunks.length}` : ''}`,
          subtitle,
        );
        appendPdfSection(page, `Bloque ${blockIndex + 1} · ${block.type}`, [
          ['Prompt', block.prompt],
          ['Descripción', block.description],
          ['Creado', fmtDate(block.createdAt)],
        ], '#4338ca');
        appendPdfSection(page, 'Datos guardados',
          chunk.length ? chunk : [['Estado', 'El bloque no contiene filas.']],
          '#0f766e',
        );
        analystPages.push(page);
      });
    });

    return [overview, local, ...analystPages];
  });
}

// 9. BLANK TEMPLATE SHELLS (GR, CF, Fondeo, Cartera)
export function buildBlankShells(): SheetDef[] {
  return [
    {
      name: 'GR',
      rows: [['ESTADOS FINANCIEROS ANUALES — Plantilla'], [], ['Completar manualmente con datos anuales auditados.']],
      colWidths: [40],
    },
    {
      name: 'Fondeo',
      rows: [['ESTRUCTURA DE FONDEO — Plantilla'], [], ['Completar manualmente con líneas de crédito vigentes.']],
      colWidths: [40],
    },
    {
      name: 'Cartera',
      rows: [['PROYECCIONES DE CARTERA — Plantilla'], [], ['Completar manualmente con datos de cartera.']],
      colWidths: [40],
    },
  ];
}

// ── Panel export entry points ─────────────────────────────────────────────────

export async function exportResumen(
  client: Client, transactions: Transaction[], covenants: Covenant_DB[], format: 'excel' | 'pdf', el?: HTMLElement,
): Promise<void> {
  if (format === 'excel') {
    await exportToExcel([buildFichaContractual(client, transactions, covenants)], `Ficha_${client.name}`);
  } else {
    if (el) await exportToPdf([el], `Ficha_${client.name}`);
  }
}

export async function exportTransacciones(
  transactions: Transaction[], clientName: string, format: 'excel' | 'pdf', el?: HTMLElement,
): Promise<void> {
  if (format === 'excel') {
    await exportToExcel([buildTransacciones(transactions)], `Transacciones_${clientName}`);
  } else {
    if (el) await exportToPdf([el], `Transacciones_${clientName}`);
  }
}

// ── Estados financieros "amigables" (2026-10-23) ─────────────────────────────────────────────────────────────────────
// El usuario: "no se suman ni se validan". Regla de estas hojas:
//   · una columna por periodo (solo montos), cuentas en el orden del documento con sangría por nivel;
//   · todo subtotal/total con cuentas hijas es =SUM(hijas) cuando cuadran con la cifra reportada (±redondeo); si no cuadran
//     se deja la cifra reportada, se pinta en ámbar y el bloque CUADRE muestra la diferencia;
//   · bloque CUADRE al pie: (suma de hijas − reportado) por subtotal y periodo, y Activo − (Pasivo + Capital), verde = 0;
//   · % vertical y variaciones en hojas aparte, con fórmulas que apuntan a estas hojas.
type StmtType = 'balance_general' | 'estado_resultados';
interface StmtNode { name: string; role?: string | null; parent: string | null; key: number; depth: number; kids: string[] }

function statementTree(periods: Array<{ stmt: FinancialStatement_DB }>, type: StmtType): StmtNode[] {
  const nodes = new Map<string, StmtNode>();
  [...periods].reverse().forEach((p, pi) => p.stmt.rawLineItems.forEach((it, idx) => {
    if (it.statementType !== type || nodes.has(it.name)) return;
    nodes.set(it.name, { name: it.name, role: it.role, parent: it.parent ?? null, key: pi === 0 ? idx : Number.POSITIVE_INFINITY, depth: 0, kids: [] });
  }));
  nodes.forEach(n => { if (n.parent && nodes.has(n.parent) && n.parent !== n.name) nodes.get(n.parent)!.kids.push(n.name); else n.parent = null; });
  // Cuentas que solo existen en periodos viejos: justo antes del subtotal al que suman (o al final).
  let extra = 0;
  nodes.forEach(n => { if (!Number.isFinite(n.key)) { const par = n.parent ? nodes.get(n.parent) : null; n.key = par && Number.isFinite(par.key) ? par.key - 0.5 + (extra += 0.0001) : 1e6 + (extra += 1); } });
  nodes.forEach(n => { let d = 0, cur = n; const seen = new Set<string>(); while (cur.parent && !seen.has(cur.parent)) { seen.add(cur.parent); d += 1; cur = nodes.get(cur.parent)!; } n.depth = d; });
  return [...nodes.values()].sort((a, b) => a.key - b.key);
}

// Tolerancia de redondeo: $5 o 0.001% del monto; si el periodo viene en miles (cifras redondeadas a cientos), hasta $500.
const tiesTo = (sum: number, reported: number, unitTol = 5) => Math.abs(sum - reported) <= Math.max(unitTol, Math.abs(reported) * 0.00001);
function roundingTolerance(values: Array<number | null | undefined>): number {
  const nz = values.filter((v): v is number => typeof v === 'number' && Math.abs(v) >= 1);
  if (nz.length < 5) return 5;
  const share = (m: number) => nz.filter(v => Math.abs(v) % m === 0).length / nz.length;
  return share(1000) >= 0.9 ? 3000 : share(100) >= 0.9 ? 500 : 5;
}

function buildFriendlyStatement(statements: FinancialStatement_DB[], type: StmtType, sheetName: string, clientName: string): { sheet: SheetDef; rowOf: Map<string, number>; nodes: StmtNode[]; firstDataRow: number } | null {
  const periods = normalizedPeriods(statements);
  const nodes = statementTree(periods, type);
  if (!nodes.length || !periods.length) return null;
  const valueOf = (i: number, name: string) => periods[i].stmt.rawLineItems.find(it => it.statementType === type && it.name === name)?.value ?? null;
  // Las cuentas hijas se toman de CADA periodo (una cuenta puede cambiar de subtotal: Hexágono/Medusa de largo a corto plazo).
  const kidsByPeriod = periods.map(p => {
    const m = new Map<string, string[]>();
    p.stmt.rawLineItems.forEach(it => { if (it.statementType === type && it.parent) { if (!m.has(it.parent)) m.set(it.parent, []); m.get(it.parent)!.push(it.name); } });
    return m;
  });
  const kidsOf = (i: number, n: StmtNode) => (kidsByPeriod[i].size ? (kidsByPeriod[i].get(n.name) || []) : n.kids).filter(k => rowOfTmp.has(k));
  const rowOfTmp = new Set(nodes.map(n => n.name));
  const rows: SheetDef['rows'] = [];
  const rowKinds: NonNullable<SheetDef['rowKinds']> = [];
  const cellStyles: NonNullable<SheetDef['cellStyles']> = [];
  const conditionalFormats: NonNullable<SheetDef['conditionalFormats']> = [];
  const push = (r: SheetDef['rows'][number], k?: NonNullable<SheetDef['rowKinds']>[number]) => { rows.push(r); rowKinds.push(k); return rows.length; };
  const lastCol = colName(1 + periods.length);
  push([`${sheetName.toUpperCase()} — ${clientName}`], 'title');
  const summaryRow = push([''], 'subheading');
  push([], 'blank');
  push(['Cuenta', ...periods.map(p => p.label)], 'headers');
  const firstDataRow = rows.length + 1;
  const rowOf = new Map<string, number>();
  nodes.forEach((n, idx) => rowOf.set(n.name, firstDataRow + idx));
  let mismatches = 0;
  const unitTol = periods.map(p => roundingTolerance(p.stmt.rawLineItems.filter(it => it.statementType === type).map(it => it.value)));
  const cuadreLines: Array<{ node: StmtNode; formulas: string[]; tolerance: number }> = [];
  nodes.forEach(n => {
    const r = rowOf.get(n.name)!;
    const isTotal = n.kids.length > 0 || n.role === 'total' || n.role === 'subtotal';
    const cells: SheetDef['rows'][number] = [`${'   '.repeat(n.depth)}${n.name}`];
    const cuadre: string[] = [];
    let tol = 5;
    periods.forEach((_, i) => {
      const col = colName(2 + i);
      const own = valueOf(i, n.name);
      const kids = kidsOf(i, n);
      if (!kids.length) { cells.push(own); if (n.kids.length) cuadre.push(''); return; }
      const kidCells = kids.map(k => `${col}${rowOf.get(k)}`);
      const kidVals = kids.map(k => valueOf(i, k)).filter((v): v is number => typeof v === 'number');
      const sum = kidVals.reduce((a, b) => a + b, 0);
      if (own === null) { cells.push(kidVals.length ? `=SUM(${kidCells.join(',')})` : null); cuadre.push(''); return; }
      tol = Math.max(tol, unitTol[i], Math.abs(own) * 0.00001);
      if (kidVals.length && tiesTo(sum, own, unitTol[i])) cells.push(`=SUM(${kidCells.join(',')})`);
      else { cells.push(own); if (kidVals.length) { mismatches += 1; cellStyles.push({ row: r, col: 2 + i, fill: 'FFF4D6', font: '8A5A00' }); } }
      cuadre.push(kidVals.length ? `=SUM(${kidCells.join(',')})-(${own})` : '');
    });
    push(cells, isTotal ? 'total' : 'data');
    if (n.kids.length) cuadreLines.push({ node: n, formulas: cuadre, tolerance: Math.round(tol) });
  });
  // ── CUADRE ──
  push([], 'blank');
  push(['CUADRE — cada renglón debe dar 0 (verde = cuadra, se tolera redondeo de la fuente)'], 'subheading');
  push(['Validación', ...periods.map(p => p.label)], 'headers');
  cuadreLines.forEach(({ node, formulas, tolerance }) => {
    const r = push([`Suma de cuentas − reportado · ${node.name}`, ...formulas], 'data');
    conditionalFormats.push({ ref: `B${r}:${lastCol}${r}`, tolerance });
  });
  if (type === 'balance_general') {
    const find = (re: RegExp) => nodes.find(n => re.test(nkey(n.name)));
    const A = find(/^totalactivo$|^sumaelactivo$|^activototal$/), L = find(/^totalpasivo$|^sumaelpasivo$|^pasivototal$/), E = find(/^totalcapitalcontable$|^totalcapital$|^capitalcontable$/);
    if (A && L && E) {
      const r = push(['Activo − (Pasivo + Capital)', ...periods.map((_, i) => { const c = colName(2 + i); return `=${c}${rowOf.get(A.name)}-${c}${rowOf.get(L.name)}-${c}${rowOf.get(E.name)}`; })], 'total');
      const tol = Math.max(5, ...unitTol, ...periods.map((_, i) => Math.abs(valueOf(i, A.name) || 0) * 0.00001));
      conditionalFormats.push({ ref: `B${r}:${lastCol}${r}`, tolerance: Math.round(tol) });
      periods.forEach((_, i) => { const a = valueOf(i, A.name), l = valueOf(i, L.name), e = valueOf(i, E.name); if (a !== null && l !== null && e !== null && !tiesTo(l + e, a, unitTol[i])) mismatches += 1; });
    }
  }
  rows[summaryRow - 1] = [mismatches
    ? `⚠ ${mismatches} cifra(s) de la fuente no cuadran con la suma de sus cuentas: van en ámbar y su diferencia está en el bloque CUADRE.`
    : `✓ Todos los subtotales y totales son fórmulas que cuadran con lo reportado (${periods.length} periodos). Pesos.`];
  if (mismatches) cellStyles.push({ row: summaryRow, col: 1, fill: 'FFF4D6', font: '8A5A00' });
  return {
    sheet: { name: sheetName, rows, rowKinds, cellStyles, conditionalFormats, freezeRows: 4, colWidths: [58, ...periods.map(() => 16)] },
    rowOf, nodes, firstDataRow,
  };
}

function verticalBaseName(nodes: StmtNode[], type: StmtType): string | null {
  const by = (re: RegExp) => nodes.find(n => re.test(nkey(n.name)))?.name ?? null;
  if (type === 'balance_general') return by(/^totalactivo$|^sumaelactivo$|^activototal$/);
  return by(/^totaldeingresos$|^ingresostotales$|^totalingresos$/) || by(/^ingresosporintereses$/) || nodes.find(n => n.kids.length && /ingres/.test(nkey(n.name)))?.name || null;
}

function buildFriendlyVerticalAndVariation(statements: FinancialStatement_DB[], built: Array<{ type: StmtType; title: string; res: NonNullable<ReturnType<typeof buildFriendlyStatement>> }>, bases: VerticalBaseConfig = {}, concepts: DefinedConcept[] = []): SheetDef[] {
  const periods = normalizedPeriods(statements);
  const vRows: SheetDef['rows'] = [['ANÁLISIS VERTICAL — cada cuenta como % de su base (Total activo / Total de ingresos)'], []];
  const vKinds: NonNullable<SheetDef['rowKinds']> = ['title', 'blank'];
  const dRows: SheetDef['rows'] = [['VARIACIÓN CONTRA EL PERIODO ANTERIOR'], []];
  const dKinds: NonNullable<SheetDef['rowKinds']> = ['title', 'blank'];
  built.forEach(({ type, title, res }) => {
    const ref = (c: string, r: number) => `'${title}'!${c}${r}`;
    const baseName = verticalBaseName(res.nodes, type);
    const baseRow = baseName ? res.rowOf.get(baseName)! : null;
    vRows.push([type === 'estado_resultados' ? `${title} · base de ventas/ingresos seleccionada por periodo` : `${title}${baseName ? ` · base: ${baseName}` : ' · sin base identificada'}`], ['Cuenta', ...periods.map(p => `${p.label} %`)]); vKinds.push('subheading', 'headers');
    if (type === 'estado_resultados') {
      vRows.push(['Base del análisis vertical', ...periods.map(period => {
        const base = incomeStatementVerticalBase(period.stmt, bases['Estado de Resultados'] || '', concepts);
        return `${base.label}: ${base.value === null ? 'N/D' : base.value}`;
      })]);
      vKinds.push('subheading');
    }
    res.nodes.forEach(n => {
      const r = res.rowOf.get(n.name)!;
      vRows.push([`${'   '.repeat(n.depth)}${n.name}`, ...periods.map((period, i) => {
        const c = colName(2 + i);
        if (type === 'estado_resultados') {
          const base = incomeStatementVerticalBase(period.stmt, bases['Estado de Resultados'] || '', concepts);
          if (base.value === null || base.value === 0) return null;
          const ownBaseRow = bases['Estado de Resultados']?.startsWith('concept:') ? undefined : res.rowOf.get(base.label);
          return fmtNum(`=IFERROR(${ref(c, r)}/${ownBaseRow ? ref(c, ownBaseRow) : String(base.value)},"")`, '0.00%');
        }
        return baseRow ? fmtNum(`=IFERROR(${ref(c, r)}/${ref(c, baseRow)},"")`, '0.00%') : null;
      })]);
      vKinds.push(n.kids.length ? 'total' : 'data');
    });
    vRows.push([]); vKinds.push('blank');
    if (periods.length > 1) {
      dRows.push([`${title} — cambio en pesos`], ['Cuenta', ...periods.slice(1).map(p => `Δ ${p.label}`)]); dKinds.push('subheading', 'headers');
      res.nodes.forEach(n => { const r = res.rowOf.get(n.name)!; dRows.push([`${'   '.repeat(n.depth)}${n.name}`, ...periods.slice(1).map((_, i) => `=IFERROR(${ref(colName(3 + i), r)}-${ref(colName(2 + i), r)},"")`)]); dKinds.push(n.kids.length ? 'total' : 'data'); });
      dRows.push([], [`${title} — cambio en %`], ['Cuenta', ...periods.slice(1).map(p => `Δ% ${p.label}`)]); dKinds.push('blank', 'subheading', 'headers');
      res.nodes.forEach(n => { const r = res.rowOf.get(n.name)!; dRows.push([`${'   '.repeat(n.depth)}${n.name}`, ...periods.slice(1).map((_, i) => fmtNum(`=IFERROR((${ref(colName(3 + i), r)}-${ref(colName(2 + i), r)})/ABS(${ref(colName(2 + i), r)}),"")`, '0.00%;[Red]-0.00%;-'))]); dKinds.push(n.kids.length ? 'total' : 'data'); });
      dRows.push([]); dKinds.push('blank');
    }
  });
  const widths = [58, ...periods.map(() => 14)];
  const out: SheetDef[] = [{ name: 'Análisis vertical', rows: vRows, rowKinds: vKinds, freezeRows: 3, colWidths: widths }];
  if (periods.length > 1) out.push({ name: 'Variación', rows: dRows, rowKinds: dKinds, freezeRows: 3, colWidths: widths });
  return out;
}

export function buildFriendlyStatementSheets(statements: FinancialStatement_DB[], clientName: string, bases: VerticalBaseConfig = {}, concepts: DefinedConcept[] = []): SheetDef[] | null {
  const bg = buildFriendlyStatement(statements, 'balance_general', 'Balance General', clientName);
  const er = buildFriendlyStatement(statements, 'estado_resultados', 'Estado de Resultados', clientName);
  if (!bg && !er) return null;
  const built = [...(bg ? [{ type: 'balance_general' as StmtType, title: 'Balance General', res: bg }] : []), ...(er ? [{ type: 'estado_resultados' as StmtType, title: 'Estado de Resultados', res: er }] : [])];
  return [...built.map(b => b.res.sheet), ...buildFriendlyVerticalAndVariation(statements, built, bases, concepts)];
}

const sheetHasContent = (s: SheetDef) => s.rows.filter(r => r.some(c => c !== null && c !== undefined && c !== '')).length > 3;

export async function exportEstadosFinancieros(
  statements: FinancialStatement_DB[], clientName: string, format: 'excel' | 'pdf', el?: HTMLElement, covenants: Covenant_DB[] = [], verticalBases: VerticalBaseConfig = {}, concepts: DefinedConcept[] = [], target?: ReservedDownloadTarget,
): Promise<void> {
  if (format === 'excel') {
    // Hojas con jerarquía (role/parent) → formato amigable con fórmulas y cuadre; sin jerarquía → hojas anteriores.
    const friendly = statements.some(st => st.rawLineItems.some(it => it.parent)) ? buildFriendlyStatementSheets(statements, clientName, verticalBases, concepts) : null;
    const optional = [
      buildFlujoEfectivo(statements),
      buildCuentasSinClasificar(statements),
      buildDefinedConcepts(statements, concepts),
      ...(covenants.length ? [buildMonitoreo(covenants, statements, concepts), buildCovenantsCalculados(covenants, statements, concepts)] : []),
      buildGraficas(statements),
    ].filter(sheetHasContent);
    await exportToExcel([
      buildEFFDashboard(statements, clientName),
      ...(friendly || [buildBG(statements, verticalBases, concepts, covenants), buildER(statements, verticalBases, concepts), buildVariacion(statements, clientName)]),
      buildIndicadores(statements, concepts),
      buildValidaciones(statements),
      ...optional,
      buildCovenantDataSheet(statements, concepts),
    ], `EFF_${clientName}`, target);
  } else {
    if (el) await exportToPdf([el], `EFF_${clientName}`, target);
  }
}

export async function exportLoanTape(
  tapes: LoanTape_DB[], clientName: string, format: 'excel' | 'pdf', _el?: HTMLElement,
): Promise<void> {
  if (format === 'excel') {
    // Mismo reporte que el cockpit (tablas con totales =SUM, % con fórmula, gráficas nativas) + mapeo y columnas originales.
    const tapesWithRows = tapes.filter(t => Array.isArray(t.extractedData?._standardized) && t.extractedData._standardized.length);
    if (tapesWithRows.length) {
      const data = buildCockpitData(tapesWithRows);
      const focus = data.series[data.series.length - 1];
      if (focus) {
        const legacy = buildLoanTapeSheets(tapes).filter(sh => /^(Mapeo|Columnas Reportadas|Datos Reportados)/.test(sh.name) && sheetHasContent(sh));
        await exportToExcel([
          ...buildLoanTapeReportSheets(clientName, data.series.map(s => s.period), { data, vintage: buildVintage(data, focus.period), snapshot: snapshotAnalysis(tapesWithRows, focus.period), focusPeriod: focus.period, focusLabel: focus.label }),
          ...legacy,
        ], `LoanTape_${clientName}`);
        return;
      }
    }
    await exportToExcel(buildLoanTapeSheets(tapes), `LoanTape_${clientName}`);
  } else {
    const pages = buildLoanTapePdfPages(tapes, clientName);
    pages.forEach(page => {
      page.style.position = 'fixed';
      page.style.left = '0';
      page.style.top = '0';
      page.style.zIndex = '-1';
      page.style.pointerEvents = 'none';
      document.body.appendChild(page);
    });
    try {
      await exportToPdf(pages, `LoanTape_${clientName}`);
    } finally {
      pages.forEach(page => page.remove());
    }
  }
}

interface CockpitExportPayload {
  data: CockpitData;
  vintage: any[];
  snapshot: any;
  focusPeriod: string;
  focusLabel: string;
  groupOverrides?: Record<string, string>;
}

// Reporte de cartera (Cockpit): hojas con gráficas nativas de Excel — ver loanTapeReport.ts.
export function buildLoanTapeCockpitSheets(
  clientName: string, selectedPeriods: string[], payload: CockpitExportPayload,
): SheetDef[] {
  return buildLoanTapeReportSheets(clientName, selectedPeriods, payload);
}

export async function exportLoanTapeCockpit(
  _tapes: LoanTape_DB[], clientName: string, selectedPeriods: string[], payload: CockpitExportPayload, target?: ReservedDownloadTarget,
): Promise<void> {
  await exportToExcel(buildLoanTapeCockpitSheets(clientName, selectedPeriods, payload), `Cockpit_${clientName}`, target);
}

export async function exportCovenantsFinancieros(
  covenants: Covenant_DB[], statements: FinancialStatement_DB[], clientName: string, format: 'excel' | 'pdf', el?: HTMLElement, contractCovenantKeys: string[] = [], transactions: Transaction[] = [],
): Promise<void> {
  if (format === 'excel') {
    let concepts: DefinedConcept[] = [];
    const clientId = statements[0]?.clientId || covenants[0]?.clientId || '';
    try { concepts = readClientConcepts(clientId, localStorage); } catch {}
    const transactionNames = Object.fromEntries(transactions.map(tx => [tx.id, tx.name || tx.creditType || 'Facility sin nombre']));
    await exportToExcel([
      buildMonitoreo(covenants, statements, concepts, transactionNames),
      buildCovenantTrendAnalysis(covenants, statements, clientName, contractCovenantKeys, transactionNames),
      buildCovenantsCalculados(covenants, statements, concepts, transactionNames),
      buildCovenantTraceability(covenants, statements, concepts, transactionNames),
      buildCovenantDataSheet(statements, concepts),
    ].filter(sheetHasContent), `Monitoreo_${clientName}`);
  } else {
    if (el) await exportToPdf([el], `Monitoreo_${clientName}`);
  }
}

export async function exportHacerNoHacer(
  covenants: Covenant_DB[], clientName: string, format: 'excel' | 'pdf', el?: HTMLElement, compliance?: HacerNoHacerCompliance,
): Promise<void> {
  if (format === 'excel') {
    await exportHacerNoHacerExcel(covenants, clientName, compliance);
  } else {
    if (el) await exportToPdf([el], `Obligaciones_${clientName}`);
  }
}
