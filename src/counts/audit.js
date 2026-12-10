import { rebuildLedger } from './rebuild.js';

export function countAudit(chain) {
  const rebuilt = rebuildLedger(chain.corpus, chain.assignments, chain.config.topics);
  const equal = (a, b) => a.every((n, i) => n === b[i]);
  const same = equal(rebuilt.totals, chain.counts.totals) && rebuilt.byDoc.every((row, i) => equal(row, chain.counts.byDoc[i])) &&
    rebuilt.byTopic.every((row, i) => equal(row, chain.counts.byTopic[i]));
  return { conserved: same, tokens: chain.corpus.count, totals: [...chain.counts.totals] };
}
