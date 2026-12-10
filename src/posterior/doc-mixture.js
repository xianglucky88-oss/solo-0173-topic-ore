export function topicMixture(counts, alpha, total) {
  const denominator = total + counts.length * alpha;
  return Array.from(counts, (value) => (value + alpha) / denominator);
}

export function documentMixtures(chain) {
  return chain.corpus.documents.map((doc, index) => ({ id: doc.id, omitted: doc.omitted, topics: topicMixture(Array.from(chain.counts.totals, (_, topic) => chain.counts.byDoc[index].get(topic) ?? 0), chain.config.alpha, doc.symbols.length) }));
}
