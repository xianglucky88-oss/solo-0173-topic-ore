import { createHash } from 'node:crypto';

export function sourceDocuments(documents) {
  if (!Array.isArray(documents)) throw new RangeError('Expected documents');
  return documents.map(({ id, text }) => ({ id, text }));
}

export function sourceSignature(documents) {
  return createHash('sha256').update(JSON.stringify(documents.map(({ id, text }) => [id, text]))).digest('hex');
}
