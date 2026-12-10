import { rebuildLedger } from './rebuild.js';
import { equalRow } from './sparse-row.js';

export function countAudit(chain) {
  const rebuilt = rebuildLedger(chain.corpus, chain.assignments, chain.config.topics);
  const { counts } = chain;
  const same = rebuilt.totals.every((n, i) => n === counts.totals[i]) &&
    rebuilt.byDoc.every((row, i) => equalRow(row, counts.byDoc[i])) &&
    rebuilt.byWord.every((row, i) => equalRow(row, counts.byWord[i]));
  return { conserved: same, tokens: chain.corpus.count, totals: [...counts.totals] };
}
