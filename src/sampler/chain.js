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
import { sourceDocuments } from '../corpus/source.js';
import { updateCorpus } from '../corpus/update.js';
import { storageReport } from '../counts/storage.js';

export function createTopicChain(documents, options, { seed = 1, checkpoint } = {}) {
  const config = samplerConfig(options);
  const corpus = compileCorpus(documents, config.minOccurrences);
  const source = sourceDocuments(documents);
  const signature = corpusSignature(corpus, config);
  const random = checkpoint === undefined ? topicRandom(seed) : null;
  const initial = checkpoint === undefined
    ? { iteration: 0, random, ...initializeAssignments(corpus, config, random) }
    : restoreCheckpoint(corpus, config, signature, checkpoint, source);
  const chain = { source, corpus, config, signature, ...initial };
  return Object.freeze({ sweep: (steps) => runSweeps(chain, steps), sweepSparse: (steps) => runSweeps(chain, steps, true),
    updateCorpus: (edits) => updateCorpus(chain, edits), sourceDocuments: () => sourceDocuments(chain.source),
    storage: () => storageReport(chain.counts), checkpoint: () => makeCheckpoint(chain),
    audit: () => countAudit(chain), model: () => topicSnapshot(chain), documents: () => documentMixtures(chain) });
}
