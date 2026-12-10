export function predictiveScore(model, topics, symbols) {
  let logLikelihood = 0;
  for (const word of symbols) {
    const probability = model.table.reduce((sum, row, topic) => sum + topics[topic] * row[word], 0);
    logLikelihood += Math.log(probability);
  }
  return { logLikelihood, perplexity: symbols.length ? Math.exp(-logLikelihood / symbols.length) : null, scored: symbols.length };
}
