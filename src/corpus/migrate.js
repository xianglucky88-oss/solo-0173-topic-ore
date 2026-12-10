// Match retained occurrences by document, normalized term and occurrence rank.
// New vocabulary IDs may differ even for words whose assignments survive.
export function migrateAssignments(corpus, assignments, next, topics, random) {
  const previous = new Map(corpus.documents.map((doc, index) => [doc.id, { doc, index }]));
  let preserved = 0;
  let initialized = 0;
  const migrated = next.documents.map((document) => {
    const old = previous.get(document.id);
    const pools = new Map();
    if (old !== undefined) {
      old.doc.symbols.forEach((symbol, offset) => {
        const term = corpus.tokens[symbol];
        if (!pools.has(term)) pools.set(term, { values: [], cursor: 0 });
        pools.get(term).values.push(assignments[old.index][offset]);
      });
    }
    return document.symbols.map((symbol) => {
      const pool = pools.get(next.tokens[symbol]);
      if (pool && pool.cursor < pool.values.length) {
        preserved++;
        return pool.values[pool.cursor++];
      }
      initialized++;
      return Math.floor(random.take() * topics);
    });
  });
  return { assignments: migrated, preserved, initialized, discarded: corpus.count - preserved };
}
