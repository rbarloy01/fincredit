// Carga del reporte con reintentos: una lectura que falla o se cancela (p. ej. AbortError al
// cambiar de pestaña) no debe dejar el botón Exportar en "Preparando reporte..." para siempre.
export async function withReportRetry<T>(
  load: () => Promise<T>,
  isCancelled: () => boolean = () => false,
  { attempts = 3, delayMs = 700 }: { attempts?: number; delayMs?: number } = {},
): Promise<T> {
  let lastError: unknown;
  for (let attempt = 1; attempt <= attempts; attempt += 1) {
    try {
      return await load();
    } catch (error) {
      lastError = error;
      if (isCancelled() || attempt === attempts) break;
      await new Promise(resolve => setTimeout(resolve, delayMs * attempt));
      if (isCancelled()) break;
    }
  }
  throw lastError;
}
