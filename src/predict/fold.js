import { localTopics } from './local-state.js';
import { localSweep } from './local-sweep.js';
import { topicMixture } from '../posterior/doc-mixture.js';
import { topicRandom } from '../sampler/random.js';

export function foldTopics(model, symbols, { burn = 12, draws = 24, seed = 1 } = {}) {
  if (!Number.isInteger(burn) || burn < 0 || burn > 1000 || !Number.isInteger(draws) || draws < 1 || draws > 1000) {
    throw new RangeError('Invalid inference sweep schedule');
  }
  const random = topicRandom(seed);
  const state = localTopics(symbols, model.table.length, random);
  const total = Array(model.table.length).fill(0);
  for (let pass = 0; pass < burn + draws; pass++) {
    localSweep(symbols, state, model, random);
    if (pass < burn) continue;
    topicMixture(state.counts, model.alpha, symbols.length).forEach((probability, i) => { total[i] += probability; });
  }
  return total.map((mass) => mass / draws);
}
