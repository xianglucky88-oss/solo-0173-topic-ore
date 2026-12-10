import { rebuildLedger } from '../counts/rebuild.js';

export function initializeAssignments(corpus, config, random) {
  const assignments = corpus.documents.map(({ symbols }) => symbols.map(() => Math.floor(random.take() * config.topics)));
  return { assignments, counts: rebuildLedger(corpus, assignments, config.topics) };
}
