export function topicEntropy(model) {
  return model.table.map((row, topic) => ({ topic, entropy: -row.reduce((sum, p) => sum + p * Math.log(p), 0) }));
}
