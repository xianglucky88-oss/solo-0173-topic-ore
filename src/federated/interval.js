import { add, compare, div, eq, gt, gte, isRational, lt, lte, mul, rat, sub, RAT_ZERO } from './rational.js';

// 交接权重/累积质量以闭区间表示，区间端点是精确分数，且保证包含真实值。
// 逐主题权重严格为正；累积质量的下界在加性误差下可能为零，因此只要求非负。
export function weightInterval(low, high) {
  const lo = isRational(low) ? low : rat(low);
  const hi = isRational(high) ? high : rat(high);
  if (compare(lo, RAT_ZERO) < 0 || compare(hi, lo) < 0) throw new RangeError('Interval must satisfy 0 <= low <= high');
  return Object.freeze({ low: lo, high: hi });
}

export function contains(interval, value) {
  return gte(value, interval.low) && lte(value, interval.high);
}

// 同一份权重的两次送达取交集；真实值同时落在两个区间内，交集仍包含真值。
export function intersect(left, right) {
  const low = compare(left.low, right.low) >= 0 ? left.low : right.low;
  const high = compare(left.high, right.high) <= 0 ? left.high : right.high;
  if (compare(low, high) > 0) throw new RangeError('Weight intervals do not overlap and cannot describe the same draw');
  return Object.freeze({ low, high });
}

export function intervalMidpoint(interval) {
  return div(add(interval.low, interval.high), rat(2n));
}

function sum(weights) {
  return weights.reduce((total, weight) => add(total, weight), RAT_ZERO);
}

// 集中采样器的逆 CDF：remaining = mass * u 后逐项扣减，remaining < 0 选中。
export function inverseCdf(weights, draw) {
  const mass = sum(weights);
  let remaining = mul(mass, draw);
  for (let k = 0; k < weights.length; k++) {
    remaining = sub(remaining, weights[k]);
    if (compare(remaining, RAT_ZERO) < 0) return k;
  }
  for (let k = weights.length - 1; k >= 0; k--) if (gt(weights[k], RAT_ZERO)) return k;
  throw new RangeError('Invalid categorical mass');
}

// 由各主题权重区间构造累积和区间。注意：独立逐权重区间在权重跨数量级时
// 会过度保守，因此交接消息允许直接提供围绕真实累积和的累积区间（见 cumulative 字段）。
export function cumulativeFromWeightIntervals(intervals) {
  const result = [];
  let low = RAT_ZERO;
  let high = RAT_ZERO;
  for (const interval of intervals) {
    low = add(low, interval.low);
    high = add(high, interval.high);
    result.push(Object.freeze({ low, high }));
  }
  return Object.freeze(result);
}

// 逆 CDF 落点 k 满足 S_{k-1} < target <= S_k，target = u * W_true。
// 消息直接给出每个累积和的区间 [L_j, H_j]，且真实 S_j 落在其中。
// 主题 k 可行，当且仅当以下两条对区间内某些累积值可同时成立：
//   S_{k-1} < target：只要下界 L_{k-1} < target（k=0 时 S_{-1}=0 自动成立）；
//   target <= S_k：只要上界 H_k >= target。
// 真实落点的 S_{k-1} < target <= S_k 与 L/S/H 的包含关系同时满足这两条，
// 因此候选集严格包含真实主题，绝不会把真值误判为不可行。
export function feasibleFromCumulative(draw, totalMass, cumulative) {
  const u = isRational(draw) ? draw : rat(draw);
  if (compare(u, RAT_ZERO) < 0 || gt(u, rat(1n))) throw new RangeError('Uniform draw must lie in [0, 1]');
  if (eq(u, RAT_ZERO)) return Object.freeze([0]);
  const target = mul(u, totalMass);
  const candidates = [];
  for (let k = 0; k < cumulative.length; k++) {
    const upperReachable = k === 0 || lt(cumulative[k - 1].low, target);
    const lowerReachable = gte(cumulative[k].high, target);
    if (upperReachable && lowerReachable) candidates.push(k);
  }
  if (candidates.length === 0) throw new RangeError('Cumulative intervals cannot contain the reported true draw');
  return Object.freeze(candidates);
}

// 完整交接解析。
// 消息携带：draw（均匀随机数）、totalMass（精确聚合的总质量锚点）、
// cumulative（直接围绕真实累积和的区间）、approximation（各主题近似权重）。
// 规则（纯函数，跨站点一致）：
//   - 点区间：逆 CDF 唯一确定，直接确认真实主题；
//   - 安全集恰好一个主题：区间已足以唯一确定归属，确认该主题（近似仅作展示）；
//   - 安全集有多个主题：信息不足以区分，词元待定，候选集即安全集。
// 安全集由包含真实累积值的区间构造，严格包含真实主题，因此：
// 唯一确认时绝不会认错主题；待定时真实主题一定出现在候选列表中。
export function resolveDraw({ draw, cumulative, approximation, totalMass, intervals = null }) {
  const source = cumulative ?? cumulativeFromWeightIntervals(intervals);
  for (const entry of source) {
    if (compare(entry.low, RAT_ZERO) < 0 || compare(entry.high, entry.low) < 0) {
      throw new RangeError('Cumulative interval must satisfy 0 <= low <= high');
    }
  }
  const pointwise = source.every((entry) => eq(entry.low, entry.high));
  if (pointwise) {
    const topic = inverseCdf(approximation, draw);
    return Object.freeze({ status: 'confirmed', topic, candidates: Object.freeze([topic]) });
  }
  if (!isRational(totalMass)) throw new RangeError('Interval handoff requires an exact total-mass anchor');
  const safe = [...feasibleFromCumulative(draw, totalMass, source)];
  if (safe.length === 1) {
    return Object.freeze({ status: 'confirmed', topic: safe[0], candidates: Object.freeze(safe) });
  }
  return Object.freeze({ status: 'pending', topic: null, candidates: Object.freeze(safe) });
}

// 仅用区间中点的近似逆 CDF，用于展示，不参与确认/待定判定。
export function approximateChoice(cumulative, draw, approximation = null) {
  const weights = approximation ?? cumulative.map(intervalMidpoint);
  return inverseCdf(weights, draw);
}
