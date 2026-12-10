export function countLedger(corpus, topics) {
  return {
    byDoc: corpus.documents.map(() => new Int32Array(topics)),
    byTopic: Array.from({ length: topics }, () => new Int32Array(corpus.tokens.length)),
    totals: new Int32Array(topics),
  };
}

export function updateCounts(counts, document, symbol, topic, delta) {
  counts.byDoc[document][topic] += delta;
  counts.byTopic[topic][symbol] += delta;
  counts.totals[topic] += delta;
}
