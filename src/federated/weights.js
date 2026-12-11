import { add, div, fromNumber, mul, rat } from './rational.js';
import { contains } from './interval.js';

// 与 src/sampler/conditional.js 同一条件分布：
// w_k = (n_dk + alpha) * (n_wk + beta) / (N_k + V * beta)
// 全部用分数保留，集中链与联邦链逐主题比较时无浮点偏差。
export function exactWeights(counts, doc, symbol, vocabularyWidth, config) {
  const alpha = fromNumber(config.alpha);
  const beta = fromNumber(config.beta);
  const width = rat(vocabularyWidth);
  const document = counts.byDoc[doc];
  const word = counts.byWord[symbol];
  return Array.from({ length: config.topics }, (_, topic) => {
    const denominator = add(rat(counts.totals[topic]), mul(width, beta));
    const wordLikelihood = div(add(rat(word.get(topic) ?? 0), beta), denominator);
    return mul(add(rat(document.get(topic) ?? 0), alpha), wordLikelihood);
  });
}

// 交接方只掌握各分量的近似值与包含真值的区间时，按单调运算传播到整权重。
export function weightBounds(components, vocabularyWidth, config) {
  const alpha = fromNumber(config.alpha);
  const beta = fromNumber(config.beta);
  const width = rat(vocabularyWidth);
  if (!Array.isArray(components) || components.length !== config.topics) throw new RangeError('Component count must match topics');
  return components.map((component) => {
    const docLow = add(rat(component.doc.low), alpha);
    const docHigh = add(rat(component.doc.high), alpha);
    const wordLow = add(rat(component.word.low), beta);
    const wordHigh = add(rat(component.word.high), beta);
    const denomLow = add(rat(component.total.low), mul(width, beta));
    const denomHigh = add(rat(component.total.high), mul(width, beta));
    return Object.freeze({
      low: mul(docLow, div(wordLow, denomHigh)),
      high: mul(docHigh, div(wordHigh, denomLow)),
    });
  });
}

// 校验交接消息确实包含由精确计数算出的真实权重，模拟不可信链路的防御检查。
export function assertCoversExact(intervals, exact) {
  exact.forEach((weight, topic) => {
    if (!contains(intervals[topic], weight)) throw new RangeError(`Handoff interval for topic ${topic} does not contain the exact weight`);
  });
}
