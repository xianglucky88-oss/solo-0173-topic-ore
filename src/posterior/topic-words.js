export function topicWordTable(counts, beta, width) {
  return Array.from(counts.totals, (total, topic) => {
    const normalizer = total + width * beta;
    return Object.freeze(counts.byWord.map((row) => ((row.get(topic) ?? 0) + beta) / normalizer));
  });
}
