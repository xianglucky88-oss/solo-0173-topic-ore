export function topicMixture(counts, alpha, total) {
  const denominator = total + counts.length * alpha;
  return Array.from(counts, (value) => (value + alpha) / denominator);
}

export function documentMixtures(chain) {
  return chain.corpus.documents.map((doc, index) => ({ id: doc.id, omitted: doc.omitted, topics: topicMixture(chain.counts.byDoc[index], chain.config.alpha, doc.symbols.length) }));
}
