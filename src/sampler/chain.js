import { compileCorpus } from '../text/corpus.js';
import { corpusSignature } from '../text/signature.js';
import { samplerConfig } from './config.js';
import { topicRandom } from './random.js';
import { initializeAssignments } from './initialize.js';
import { runSweeps } from './sweeps.js';
import { makeCheckpoint, restoreCheckpoint } from './checkpoint.js';
import { countAudit } from '../counts/audit.js';
import { topicSnapshot } from '../posterior/snapshot.js';
import { documentMixtures } from '../posterior/doc-mixture.js';

export function createTopicChain(documents, options, { seed = 1, checkpoint } = {}) {
  const config = samplerConfig(options);
  const corpus = compileCorpus(documents, config.minOccurrences);
  const signature = corpusSignature(corpus, config);
  const random = checkpoint === undefined ? topicRandom(seed) : null;
  const initial = checkpoint === undefined
    ? { iteration: 0, random, ...initializeAssignments(corpus, config, random) }
    : restoreCheckpoint(corpus, config, signature, checkpoint);
  const chain = { corpus, config, signature, ...initial };
  return Object.freeze({ sweep: (steps) => runSweeps(chain, steps), checkpoint: () => makeCheckpoint(chain),
    audit: () => countAudit(chain), model: () => topicSnapshot(chain), documents: () => documentMixtures(chain) });
}
