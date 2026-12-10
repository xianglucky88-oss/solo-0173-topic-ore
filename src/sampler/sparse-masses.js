export function sparseMasses(counts, doc, symbol, width, config) {
  const document = counts.byDoc[doc];
  const word = counts.byWord[symbol];
  const denominator = (topic) => counts.totals[topic] + width * config.beta;
  const sorted = (row) => [...row].sort(([a], [b]) => a - b);
  const documentMass = sorted(document).map(([topic, count]) => [topic, config.beta * count / denominator(topic)]);
  const wordMass = sorted(word).map(([topic, count]) => [topic, count * (config.alpha + (document.get(topic) ?? 0)) / denominator(topic)]);
  return { documentMass, wordMass };
}

export function sumMass(entries) {
  return entries.reduce((total, [, mass]) => total + mass, 0);
}

export function selectMass(entries, target) {
  for (const [topic, mass] of entries) {
    target -= mass;
    if (target < 0) return topic;
  }
  return entries.at(-1)?.[0];
}
