export function localTopics(symbols, topics, random) {
  const counts = new Int32Array(topics);
  const assignment = symbols.map(() => {
    const topic = Math.floor(random.take() * topics);
    counts[topic]++;
    return topic;
  });
  return { counts, assignment };
}
