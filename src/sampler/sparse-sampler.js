import { massTree } from './mass-tree.js';
import { sparseMasses, sumMass, selectMass } from './sparse-masses.js';

// (n_dk + alpha)(n_wk + beta) / denominator decomposes into
// a dense smoothing component, an active-document component and an active-word component.
export function sparseSampler(chain) {
  const { counts, config } = chain;
  const width = chain.corpus.tokens.length;
  const base = (topic) => config.alpha * config.beta / (counts.totals[topic] + width * config.beta);
  const tree = massTree(Array.from(counts.totals, (_, topic) => base(topic)));
  return {
    refresh(topic) { tree.replace(topic, base(topic)); },
    choose(doc, symbol) {
      const { documentMass, wordMass } = sparseMasses(counts, doc, symbol, width, config);
      const smoothing = tree.total();
      const document = sumMass(documentMass);
      const word = sumMass(wordMass);
      let target = (smoothing + document + word) * chain.random.take();
      if (target < smoothing) return tree.select(target);
      target -= smoothing;
      if (target < document || word === 0) return selectMass(documentMass, target) ?? tree.select(smoothing);
      return selectMass(wordMass, target - document);
    },
  };
}
