import { terms } from '../text/terms.js';
import { encodeTerms, termIndex } from '../text/encode.js';
import { foldTopics } from './fold.js';
import { predictiveScore } from './scoring.js';

export function documentCompletion(model, observedText, hiddenText, options) {
  const index = termIndex(model.tokens);
  const evidence = encodeTerms(terms(observedText), index);
  const heldOut = encodeTerms(terms(hiddenText), index);
  const topics = foldTopics(model, evidence.symbols, options);
  return { ...predictiveScore(model, topics, heldOut.symbols), topics, observed: evidence.symbols.length, omitted: heldOut.omitted };
}
