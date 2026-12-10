export function leadingTerms(model, limit) {
  if (!Number.isInteger(limit) || limit < 1) throw new RangeError('Invalid term limit');
  return model.table.map((row, topic) => ({ topic, terms: row.map((p, index) => ({ term: model.tokens[index], probability: p, index }))
    .sort((a, b) => b.probability - a.probability || a.index - b.index).slice(0, limit)
    .map(({ term, probability }) => ({ term, probability })) }));
}
