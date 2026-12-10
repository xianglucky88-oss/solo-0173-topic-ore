export function lexicon(tokenized, minimum) {
  const frequency = new Map();
  for (const doc of tokenized) {
    for (const token of doc.words) frequency.set(token, (frequency.get(token) ?? 0) + 1);
  }
  const tokens = [...frequency.keys()].filter((token) => frequency.get(token) >= minimum).sort();
  if (tokens.length < 1 || tokens.length > 20000) throw new RangeError('Expected 1–20000 retained terms');
  return Object.freeze(tokens);
}
