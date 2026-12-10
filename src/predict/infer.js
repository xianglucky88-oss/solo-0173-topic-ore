import { terms } from '../text/terms.js';
import { encodeTerms, termIndex } from '../text/encode.js';
import { foldTopics } from './fold.js';

export function inferTopics(model, text, options) {
  const { symbols, omitted } = encodeTerms(terms(text), termIndex(model.tokens));
  const topics = foldTopics(model, symbols, options);
  return { topics, known: symbols.length, omitted };
}
