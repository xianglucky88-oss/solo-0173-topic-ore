import { createHash } from 'node:crypto';

export function corpusSignature(corpus, config) {
  const identity = [corpus.tokens, corpus.documents.map(({ id, symbols, omitted }) => [id, symbols, omitted]), config];
  return createHash('sha256').update(JSON.stringify(identity)).digest('hex');
}
