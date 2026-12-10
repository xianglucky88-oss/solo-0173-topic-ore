export function distinctTerms(model, topic, limit = 8) {
  if (!Number.isInteger(topic) || topic < 0 || topic >= model.table.length || !Number.isInteger(limit) || limit < 1) throw new RangeError('Invalid topic or limit');
  return model.tokens.map((term, index) => {
    const probability = model.table[topic][index];
    const rest = model.table.reduce((sum, row, k) => sum + (k === topic ? 0 : row[index]), 0) / (model.table.length - 1);
    return { term, probability, index, logLift: Math.log(probability) - Math.log(rest) };
  }).sort((a, b) => b.logLift - a.logLift || a.index - b.index).slice(0, limit).map(({ term, probability, logLift }) => ({ term, probability, logLift }));
}
