import { chooseTopic } from '../sampler/categorical.js';

export function localSweep(symbols, state, model, random) {
  symbols.forEach((word, index) => {
    state.counts[state.assignment[index]]--;
    const weights = model.table.map((row, k) => row[word] * (state.counts[k] + model.alpha));
    const topic = chooseTopic(weights, random);
    state.assignment[index] = topic;
    state.counts[topic]++;
  });
}
