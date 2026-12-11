import { add, div, fromNumber, mul, rat } from './rational.js';

// 后验量全部以精确分数给出，联邦端与集中参考链可逐单元比较：
// 文档主题分布 theta_dk = (n_dk + alpha) / (N_d + K*alpha)
// 全局主题词概率 phi_wk = (n_wk + beta) / (N_k + V*beta)
export function documentTopicDistribution(chainState) {
  const { config, counts, tokens } = chainState;
  const alpha = fromNumber(config.alpha);
  const documentSizes = new Map();
  for (const token of tokens) documentSizes.set(token.globalDoc, (documentSizes.get(token.globalDoc) ?? 0) + 1);
  return [...documentSizes.keys()].sort((a, b) => a - b).map((doc) => {
    const size = rat(documentSizes.get(doc));
    const normalizer = add(size, mul(rat(config.topics), alpha));
    return Object.freeze({
      doc,
      topics: Object.freeze(Array.from({ length: config.topics }, (_, topic) =>
        div(add(rat(counts.byDoc[doc].get(topic) ?? 0), alpha), normalizer))),
    });
  });
}

export function topicWordDistribution(chainState) {
  const { config, counts, width } = chainState;
  const beta = fromNumber(config.beta);
  return Array.from({ length: config.topics }, (_, topic) => {
    const normalizer = add(rat(counts.totals[topic]), mul(rat(width), beta));
    return Object.freeze(Array.from({ length: width }, (_, symbol) =>
      div(add(rat(counts.byWord[symbol].get(topic) ?? 0), beta), normalizer)));
  });
}

export function tokenAssignments(chainState) {
  return chainState.tokens.map((_, tokenSeq) => chainState.assignments.get(tokenSeq));
}
