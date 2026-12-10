export function patchDocuments(documents, { remove = [], upsert = [] }) {
  if (!Array.isArray(remove) || !Array.isArray(upsert)) throw new RangeError('Expected remove and upsert arrays');
  const result = new Map(documents.map((doc) => [doc.id, doc]));
  const touched = new Set();
  for (const id of remove) {
    if (typeof id !== 'string' || touched.has(id) || !result.delete(id)) throw new RangeError('Unknown or repeated removal');
    touched.add(id);
  }
  for (const document of upsert) {
    const { id, text } = document;
    if (typeof id !== 'string' || !id || touched.has(id)) throw new RangeError('Conflicting document edit');
    touched.add(id);
    result.set(id, { id, text });
  }
  return [...result.values()];
}
