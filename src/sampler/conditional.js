export function conditionalWeights(counts, doc, symbol, vocabularyWidth, config) {
  const document = counts.byDoc[doc];
  const word = counts.byWord[symbol];
  return Array.from(counts.totals, (total, topic) => {
    const wordLikelihood = ((word.get(topic) ?? 0) + config.beta) / (total + vocabularyWidth * config.beta);
    return ((document.get(topic) ?? 0) + config.alpha) * wordLikelihood;
  });
}
