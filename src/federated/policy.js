import { add, compare, isRational, mul, rat, sub } from './rational.js';

// 策略决定一次抽取以什么精度的消息送达训练端。
// exactPolicy：完整权重与累积和（等价各站点全连通），所有词元立即确认。
export function exactPolicy(message) {
  return message;
}

function asRational(value) {
  return isRational(value) ? value : rat(value);
}

// 累积质量的不确定性来自站点计数误差，表现为加性绝对松弛量 delta，
// 区间 [max(0, S_k - delta), S_k + delta] 保证包含真实累积和。
function absoluteCumulative(message, delta) {
  return message.cumulative.map(({ low }) => {
    const bound = sub(low, delta);
    return Object.freeze({ low: bound.numerator > 0n ? bound : rat(0n), high: add(low, delta) });
  });
}

// 逐主题权重保留相对误差区间，仅用于分量展示与校验。
function relativeWeights(message, epsilon) {
  return message.intervals.map(({ low }) => Object.freeze({
    low: sub(low, mul(low, epsilon)),
    high: add(low, mul(low, epsilon)),
  }));
}

// 按统一加性松弛扩张累积区间。delta 为累积质量的绝对误差上界。
export function absoluteIntervalPolicy(delta, options = {}) {
  const slack = asRational(delta);
  const weightFraction = asRational(options.weightFraction ?? rat(1n, 2n));
  const pendingLimit = options.pendingLimit ?? Number.POSITIVE_INFINITY;
  let pendingCount = 0;
  return (message) => {
    if (pendingCount >= pendingLimit) return message;
    pendingCount++;
    return {
      ...message,
      cumulative: absoluteCumulative(message, slack),
      intervals: relativeWeights(message, weightFraction),
      approximation: [...message.approximation],
    };
  };
}

// 在指定词元序号上制造歧义，其余词元给精确信息，便于演示单个待定词元的接续。
export function stallAtPolicy(stallTokens, delta = rat(1n, 10n), weightFraction = rat(1n, 2n)) {
  const stalls = new Set(stallTokens);
  const slack = asRational(delta);
  const epsilon = asRational(weightFraction);
  return (message) => {
    if (!stalls.has(message.token)) return message;
    return {
      ...message,
      cumulative: absoluteCumulative(message, slack),
      intervals: relativeWeights(message, epsilon),
      approximation: [...message.approximation],
    };
  };
}

// 补充信息：用更小的加性松弛收紧累积区间，并给出更准确的近似权重。
// delta 为零时累积区间退化为点，主题被唯一确认。
export function refinedMessage(message, delta, approximation = message.approximation) {
  const slack = asRational(delta);
  return {
    ...message,
    approximation,
    cumulative: absoluteCumulative(message, slack),
    intervals: relativeWeights(message, rat(1n, 1000n)),
  };
}

// 构造真正会触发待定的交接：累积区间保证包含真值，但近似权重按确定性扰动偏移，
// 使近似逆 CDF 的结论可能落到累积安全集之外，训练端据此保持该词元待定。
export function noisyHandoverPolicy(selectTokens, delta, weightFraction, perturb) {
  const targets = new Set(selectTokens);
  const slack = asRational(delta);
  const epsilon = asRational(weightFraction);
  return (message) => {
    if (!targets.has(message.token)) return message;
    return {
      ...message,
      cumulative: absoluteCumulative(message, slack),
      intervals: relativeWeights(message, epsilon),
      approximation: message.approximation.map((weight, topic) => perturb(weight, topic, message.token)),
    };
  };
}

// 确定性扰动：把指定主题的近似质量按倍数抬高、其余压低，模拟跨站点的近似计数偏差。
export function tiltApproximation(boostTopic, boost = rat(3n, 2n), suppress = rat(3n, 4n)) {
  const up = asRational(boost);
  const down = asRational(suppress);
  return (weight, topic) => mul(weight, topic === boostTopic ? up : down);
}

// 构造性歧义：当 target 落在某条累积边界附近时，对称扩张该累积区间使其跨过 target，
// 从而让相邻两个主题都在安全集内；同时通过 perturb 给出有偏近似权重，使近似逆 CDF
// 的结论无法被安全集背书，训练端据此保持待定。区间始终包含真实累积值，
// 因此真实主题一定出现在候选集中。
export function boundaryAmbiguityPolicy(selectTokens, spread, perturb = null) {
  const targets = new Set(selectTokens);
  const half = asRational(spread);
  return (message) => {
    if (!targets.has(message.token)) return message;
    const target = mul(message.draw, message.totalMass);
    const cumulative = message.cumulative.map(({ low: trueCumulative }) => {
      const shifted = sub(trueCumulative, half);
      const low = shifted.numerator < 0n ? rat(0n) : shifted;
      return Object.freeze({ low, high: add(trueCumulative, half) });
    });
    const approximation = perturb
      ? message.approximation.map((weight, topic) => perturb(weight, topic, message.token))
      : [...message.approximation];
    return {
      ...message,
      cumulative,
      intervals: message.intervals,
      approximation,
      ambiguousBoundaries: cumulative
        .map((interval, k) => ({ k, crosses: compare(interval.low, target) < 0 && compare(target, interval.high) <= 0 }))
        .filter((entry) => entry.crosses)
        .map((entry) => entry.k),
    };
  };
}
