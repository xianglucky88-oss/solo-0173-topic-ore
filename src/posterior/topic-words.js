export function topicWordTable(counts, beta, width) {
  return counts.byTopic.map((row, topic) => {
    const normalizer = counts.totals[topic] + width * beta;
    return Object.freeze(Array.from(row, (n) => (n + beta) / normalizer));
  });
}
