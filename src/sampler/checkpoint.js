import { topicRandom } from './random.js';
import { rebuildLedger } from '../counts/rebuild.js';

export function makeCheckpoint(chain) {
  return { version: 1, signature: chain.signature, iteration: chain.iteration, randomState: chain.random.state(), assignments: chain.assignments.map((row) => [...row]) };
}

export function restoreCheckpoint(corpus, config, signature, saved) {
  if (saved?.version !== 1 || saved.signature !== signature || !Number.isSafeInteger(saved.iteration) || saved.iteration < 0) {
    throw new RangeError('Checkpoint does not match this corpus and sampler configuration');
  }
  const counts = rebuildLedger(corpus, saved.assignments, config.topics);
  return { counts, assignments: saved.assignments.map((row) => [...row]), random: topicRandom(saved.randomState), iteration: saved.iteration };
}
