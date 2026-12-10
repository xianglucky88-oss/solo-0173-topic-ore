export function incrementCell(row, topic, delta) {
  const value = (row.get(topic) ?? 0) + delta;
  if (value < 0) throw new RangeError('Negative topic count');
  if (value === 0) row.delete(topic);
  else row.set(topic, value);
}

export function equalRow(left, right) {
  return left.size === right.size && [...left].every(([topic, value]) => right.get(topic) === value);
}
