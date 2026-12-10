import { topicWordTable } from './topic-words.js';

export function topicSnapshot(chain) {
  return Object.freeze({ tokens: chain.corpus.tokens, alpha: chain.config.alpha, iterations: chain.iteration,
    table: Object.freeze(topicWordTable(chain.counts, chain.config.beta, chain.corpus.tokens.length)) });
}
