import { resampleOccurrence } from './resample.js';
import { sparseSampler } from './sparse-sampler.js';

export function runSweeps(chain, steps, sparse = false) {
  if (!Number.isInteger(steps) || steps < 0 || steps > 1000 || !Number.isSafeInteger(chain.iteration + steps)) {
    throw new RangeError('Invalid sweep count');
  }
  const changed = [];
  const sampler = sparse ? sparseSampler(chain) : null;
  for (let i = 0; i < steps; i++) {
    let transitions = 0;
    for (const [doc, document] of chain.corpus.documents.entries()) {
      for (let k = 0; k < document.symbols.length; k++) transitions += Number(resampleOccurrence(chain, doc, k, sampler));
    }
    chain.iteration++;
    changed.push(transitions);
  }
  return { iteration: chain.iteration, changed };
}
