export interface ClientConcept { id: string; name: string; tokens: string[] }

// Debe coincidir con la caché por cliente de db.getClientSetting/setClientSetting.
export function readClientConcepts(clientId: string, storage: Pick<Storage, 'getItem'>): ClientConcept[] {
  if (!clientId) return [];
  try {
    const key = `finmonitor_defined_concepts_${clientId}::${clientId}`;
    const value = JSON.parse(storage.getItem(key) || '[]');
    return Array.isArray(value) ? value.filter(c => c && typeof c.id === 'string' && typeof c.name === 'string' && Array.isArray(c.tokens) && c.tokens.every((t: unknown) => typeof t === 'string')) : [];
  } catch { return []; }
}
