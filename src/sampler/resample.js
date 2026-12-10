import { updateCounts } from '../counts/ledger.js';
import { conditionalWeights } from './conditional.js';
import { chooseTopic } from './categorical.js';

export function resampleOccurrence(chain, doc, offset) {
  const { corpus, assignments, config, counts, random } = chain;
  const symbol = corpus.documents[doc].symbols[offset];
  const old = assignments[doc][offset];
  updateCounts(counts, doc, symbol, old, -1);
  const replacement = chooseTopic(conditionalWeights(counts, doc, symbol, corpus.tokens.length, config), random);
  updateCounts(counts, doc, symbol, replacement, 1);
  assignments[doc][offset] = replacement;
  return replacement !== old;
}
