/** An absence claim requires a complete, unambiguous native inventory. */
export function validatedDocumentInventory(value: unknown): number[] | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined;
  const row = value as Record<string, unknown>;
  if (row.ok === false || !Array.isArray(row.documents)) return undefined;
  const ids: number[] = [];
  for (const document of row.documents) {
    if (!document || typeof document !== 'object' || Array.isArray(document)) return undefined;
    const id = document.id ?? document.document_id;
    if (typeof id !== 'number' || !Number.isSafeInteger(id) || id <= 0
      || (document.id !== undefined && document.document_id !== undefined && document.id !== document.document_id)) return undefined;
    ids.push(id);
  }
  if (new Set(ids).size !== ids.length) return undefined;
  if (row.count !== undefined && row.count !== ids.length) return undefined;
  if (row.active_document_id !== undefined && row.active_document_id !== null
    && !ids.includes(row.active_document_id as number)) return undefined;
  return ids;
}

export function freshDocumentInventory(bodies: unknown[]): number[] | undefined {
  if (bodies.some(body => body && typeof body === 'object' && (body as Record<string, unknown>).ok === false)) return undefined;
  const inventories: number[][] = [];
  for (const body of bodies) {
    if (!body || typeof body !== 'object' || Array.isArray(body)) continue;
    const row = body as Record<string, unknown>;
    const details = row.details;
    for (const candidate of [row, details]) {
      if (!candidate || typeof candidate !== 'object' || !Object.hasOwn(candidate, 'documents')) continue;
      const ids = validatedDocumentInventory(candidate);
      if (!ids) return undefined;
      inventories.push(ids.sort((a, b) => a - b));
    }
  }
  if (!inventories.length || inventories.some(ids => JSON.stringify(ids) !== JSON.stringify(inventories[0]))) return undefined;
  return inventories[0];
}
