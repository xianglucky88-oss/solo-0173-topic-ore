import { terms } from './terms.js';
import { lexicon } from './lexicon.js';
import { termIndex, encodeTerms } from './encode.js';

export function compileCorpus(documents, minimum) {
  if (!Array.isArray(documents) || documents.length < 1 || documents.length > 2048) throw new RangeError('Invalid corpus size');
  const seen = new Set();
  const tokenized = documents.map((document) => {
    if (typeof document.id !== 'string' || !document.id || seen.has(document.id)) throw new RangeError('Duplicate or invalid document id');
    seen.add(document.id);
    return { id: document.id, words: terms(document.text) };
  });
  const tokens = lexicon(tokenized, minimum);
  const index = termIndex(tokens);
  const encoded = tokenized.map((doc) => ({ id: doc.id, ...encodeTerms(doc.words, index) }));
  const count = encoded.reduce((sum, doc) => sum + doc.symbols.length, 0);
  if (count > 250000) throw new RangeError('Corpus exceeds 250000 retained occurrences');
  return { tokens, index, documents: encoded, count };
}
