import { incrementCell } from './sparse-row.js';

export function countLedger(corpus, topics) {
  return {
    byDoc: corpus.documents.map(() => new Map()),
    byWord: corpus.tokens.map(() => new Map()),
    totals: new Int32Array(topics),
  };
}

export function updateCounts(counts, document, symbol, topic, delta) {
  incrementCell(counts.byDoc[document], topic, delta);
  incrementCell(counts.byWord[symbol], topic, delta);
  counts.totals[topic] += delta;
}
