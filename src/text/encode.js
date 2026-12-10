export function termIndex(tokens) {
  return new Map(tokens.map((term, index) => [term, index]));
}

export function encodeTerms(words, index) {
  const symbols = [];
  let omitted = 0;
  for (const word of words) {
    const id = index.get(word);
    if (id === undefined) omitted++;
    else symbols.push(id);
  }
  return { symbols, omitted };
}
