import { federatedRandom } from './random.js';
import { add, compare, fromNumber, mul, rat, sub, RAT_ZERO } from './rational.js';
import { exactWeights } from './weights.js';
import { terms } from '../text/terms.js';
import { lexicon } from '../text/lexicon.js';
import { termIndex, encodeTerms } from '../text/encode.js';

// 集中参考实现：把整批文档放在一处，用与 src/sampler 相同的
// xorshift32 随机流、相同文档/词元顺序和相同条件分布重放，
// 但全程使用精确分数，作为联邦训练“逐字段一致”的对照基准。
export function compileExactCorpus(documents, minimum) {
  const tokenized = documents.map((document) => ({ id: document.id, words: terms(document.text) }));
  const tokens = lexicon(tokenized, minimum);
  const index = termIndex(tokens);
  const encoded = tokenized.map((doc) => ({ id: doc.id, ...encodeTerms(doc.words, index) }));
  return { tokens, index, documents: encoded };
}

// 与 src/sampler/categorical.js 同一过程：remaining = mass * u 后逐项扣减，
// remaining < 0 时选中；全部非正则回退到最后一个正权重主题。
function chooseExact(weights, draw) {
  const mass = weights.reduce((sum, weight) => add(sum, weight), RAT_ZERO);
  let remaining = mul(mass, draw);
  for (let k = 0; k < weights.length; k++) {
    remaining = sub(remaining, weights[k]);
    if (compare(remaining, RAT_ZERO) < 0) return k;
  }
  for (let k = weights.length - 1; k >= 0; k--) if (compare(weights[k], RAT_ZERO) > 0) return k;
  throw new RangeError('Invalid categorical mass');
}

export function createReferenceChain(documents, options, seed = 1) {
  const config = {
    topics: options.topics,
    alpha: fromNumber(options.alpha ?? 0.2),
    beta: fromNumber(options.beta ?? 0.05),
  };
  const corpus = compileExactCorpus(documents, options.minOccurrences ?? 1);
  const width = corpus.tokens.length;
  const random = federatedRandom(seed);
  const totals = new Array(config.topics).fill(0);
  const byDoc = corpus.documents.map(() => new Map());
  const byWord = corpus.tokens.map(() => new Map());
  const assignments = corpus.documents.map((doc) => doc.symbols.map(() => -1));
  const counts = { byDoc, byWord, totals };

  function bump(doc, symbol, topic, delta) {
    const docValue = (byDoc[doc].get(topic) ?? 0) + delta;
    if (docValue === 0) byDoc[doc].delete(topic);
    else byDoc[doc].set(topic, docValue);
    const wordValue = (byWord[symbol].get(topic) ?? 0) + delta;
    if (wordValue === 0) byWord[symbol].delete(topic);
    else byWord[symbol].set(topic, wordValue);
    totals[topic] += delta;
  }

  // 初始化与 src/sampler/initialize.js 对齐：每个位置消耗一个随机数，
  // floor(u * K) 等概率选主题。分数下 floor(u*K) 与浮点实现给出同一整数。
  function initialize() {
    corpus.documents.forEach((doc, d) => {
      doc.symbols.forEach((symbol, offset) => {
        const draw = random.take();
        const topic = Math.floor(Number(draw.numerator * BigInt(config.topics) / draw.denominator));
        assignments[d][offset] = topic;
        bump(d, symbol, topic, 1);
      });
    });
  }

  function sweep() {
    corpus.documents.forEach((doc, d) => {
      doc.symbols.forEach((symbol, offset) => {
        const old = assignments[d][offset];
        bump(d, symbol, old, -1);
        const weights = exactWeights(counts, d, symbol, width, config);
        const draw = random.take();
        const replacement = chooseExact(weights, draw);
        bump(d, symbol, replacement, 1);
        assignments[d][offset] = replacement;
      });
    });
  }

  initialize();
  return {
    sweep(count) {
      for (let i = 0; i < count; i++) sweep();
      return this;
    },
    get state() {
      return {
        assignments: assignments.map((row) => [...row]),
        totals: [...totals],
        byDoc: byDoc.map((row) => new Map(row)),
        byWord: byWord.map((row) => new Map(row)),
        randomState: random.state(),
        tokens: corpus.tokens,
        documents: corpus.documents,
      };
    },
  };
}
