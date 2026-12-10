import { countLedger, updateCounts } from './ledger.js';

export function rebuildLedger(corpus, assignments, topics) {
  const counts = countLedger(corpus, topics);
  if (!Array.isArray(assignments) || assignments.length !== corpus.documents.length) throw new RangeError('Checkpoint document mismatch');
  corpus.documents.forEach(({ symbols }, doc) => {
    if (!Array.isArray(assignments[doc]) || assignments[doc].length !== symbols.length) throw new RangeError('Checkpoint token mismatch');
    symbols.forEach((word, index) => {
      const topic = assignments[doc][index];
      if (!Number.isInteger(topic) || topic < 0 || topic >= topics) throw new RangeError('Invalid checkpoint assignment');
      updateCounts(counts, doc, word, topic, 1);
    });
  });
  return counts;
}
