export { createTopicChain } from './sampler/chain.js';
export { inferTopics } from './predict/infer.js';
export { documentCompletion } from './predict/completion.js';
export { leadingTerms } from './posterior/top-terms.js';
export { distinctTerms } from './posterior/distinctiveness.js';
export { topicEntropy } from './posterior/entropy.js';
export {
  createFederatedRun,
  restoreFederatedRun,
  repartitionRun,
  decideCategorical,
  possibleOutcomes,
  ambiguityEvidence,
  boundaryMargins,
  validateEvidence,
  weightEvidence,
  weightEvidenceFromCounts,
  sharedLexicon,
  localTermFrequencies,
  mergeTermFrequencies,
  encodeLocal,
} from './federated/index.js';
