import { compileCorpus } from '../text/corpus.js';
import { corpusSignature } from '../text/signature.js';
import { rebuildLedger } from '../counts/rebuild.js';
import { topicRandom } from '../sampler/random.js';
import { patchDocuments } from './patch.js';
import { migrateAssignments } from './migrate.js';

export function updateCorpus(chain, edits) {
  const source = patchDocuments(chain.source, edits);
  const corpus = compileCorpus(source, chain.config.minOccurrences);
  const signature = corpusSignature(corpus, chain.config);
  const random = topicRandom(chain.random.state());
  const { assignments, preserved, initialized, discarded } = migrateAssignments(chain.corpus, chain.assignments, corpus, chain.config.topics, random);
  const counts = rebuildLedger(corpus, assignments, chain.config.topics);
  // Commit only after validation, migration and ledger reconstruction succeed.
  Object.assign(chain, { source, corpus, signature, random, assignments, counts });
  return { preserved, initialized, discarded, tokens: corpus.count, vocabulary: corpus.tokens.length, iteration: chain.iteration };
}
