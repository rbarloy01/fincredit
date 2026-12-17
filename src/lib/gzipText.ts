// Compresión gzip con las APIs del navegador (también existen en Node 18+): filas de tapes enormes y originales de más
// de 49 MB se guardan comprimidos en Storage (límite del bucket).
export async function gzipText(text: string | Blob): Promise<Blob> {
  const source = typeof text === 'string' ? new Blob([text]) : text;
  return new Response(source.stream().pipeThrough(new CompressionStream('gzip'))).blob();
}

export async function gunzipText(blob: Blob): Promise<string> {
  return new Response(blob.stream().pipeThrough(new DecompressionStream('gzip'))).text();
}
