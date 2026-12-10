import { topicRandom } from './random.js';
import { rebuildLedger } from '../counts/rebuild.js';
import { sourceSignature } from '../corpus/source.js';

export function makeCheckpoint(chain) {
  return { version: 2, signature: chain.signature, sourceSignature: sourceSignature(chain.source), iteration: chain.iteration, randomState: chain.random.state(), assignments: chain.assignments.map((row) => [...row]) };
}

export function restoreCheckpoint(corpus, config, signature, saved, source) {
  if (![1, 2].includes(saved?.version) || saved.signature !== signature || (saved.version === 2 && saved.sourceSignature !== sourceSignature(source)) || !Number.isSafeInteger(saved.iteration) || saved.iteration < 0) {
    throw new RangeError('Checkpoint does not match this corpus and sampler configuration');
  }
  const counts = rebuildLedger(corpus, saved.assignments, config.topics);
  return { counts, assignments: saved.assignments.map((row) => [...row]), random: topicRandom(saved.randomState), iteration: saved.iteration };
}
