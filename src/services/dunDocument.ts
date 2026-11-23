import { extractDunReport, type AISettings, type AIDocumentContent } from './ai';
import { renderPdfPreviewImages } from '../lib/documentParsing';
import { readDunExtraction, type DunDraft } from '../lib/dunReconciliation';

// Se leen todas las páginas o se avisa; nunca se concilia un recorte silencioso del DUN.
export async function readDunPdf(file: File, settings: AISettings): Promise<DunDraft> {
  if (!window.pdfjsLib?.getDocument) throw new Error('El lector PDF no está disponible. Recarga la página o usa captura manual.');
  const task = window.pdfjsLib.getDocument({ data: await file.arrayBuffer() });
  const pdf = await task.promise;
  let text = '';
  const scannedPages: number[] = [];
  try {
    if (pdf.numPages > 60) throw new Error('El DUN supera 60 páginas. Usa la tabla Excel o captura sus créditos; no se leerá una parte como si fuera el reporte completo.');
    for (let number = 1; number <= pdf.numPages; number++) {
      const page = await pdf.getPage(number);
      const content = await page.getTextContent();
      const pageText = content.items.map((item: any) => `${item.str || ''}${item.hasEOL ? '\n' : ' '}`).join('');
      if ((pageText.match(/[a-záéíóúñ]{3,}/gi) || []).length < 12) scannedPages.push(number);
      text += `\nPágina ${number}\n${pageText}`;
      page.cleanup?.();
      if (text.length > 100000) throw new Error('El texto del DUN es demasiado extenso. Usa la tabla Excel o captura manual; no se truncó el reporte.');
    }
    if (scannedPages.length && pdf.numPages > 20) throw new Error('Hay páginas escaneadas y el reporte supera 20 páginas. Usa Excel o captura manual para evitar omitir créditos.');
    const document: AIDocumentContent = { text };
    if (scannedPages.length) {
      const images = await renderPdfPreviewImages(file, pdf.numPages, 1.1, 0.75);
      if (images.length !== pdf.numPages) throw new Error('No se pudieron leer todas las páginas del DUN. Usa captura manual.');
      document.media = images.map((base64, i) => ({ base64, mimeType: 'image/jpeg', fileName: `Página ${i + 1}` }));
      // No se considera completo el OCR de un documento con páginas sin texto.
      document.text = '';
    }
    const draft = readDunExtraction(await extractDunReport(settings, document));
    draft.sourceName = file.name;
    return draft;
  } catch (error: any) {
    // La lectura DUN se guarda únicamente después de la revisión, no al cargar.
    const message = String(error?.message || 'No se pudo leer el DUN.');
    if (/No JSON found|Respuesta JSON inválida o incompleta/.test(message)) throw new Error('La lectura del DUN no devolvió una tabla completa. Reintenta o captura los créditos manualmente; no se guardó ninguna fila.');
    throw new Error(message.replace(' Si estabas subiendo un documento, ya quedó guardado.', ''));
  } finally { await pdf.destroy?.(); }
}
