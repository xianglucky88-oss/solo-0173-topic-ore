export function conditionalWeights(counts, doc, symbol, vocabularyWidth, config) {
  return counts.byTopic.map((row, topic) => {
    const wordLikelihood = (row[symbol] + config.beta) / (counts.totals[topic] + vocabularyWidth * config.beta);
    return (counts.byDoc[doc][topic] + config.alpha) * wordLikelihood;
  });
}
