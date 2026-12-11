import { eq, parseRational, toText } from './rational.js';
import { intersect, resolveDraw, weightInterval } from './interval.js';

// 一份交接消息描述某一次抽取：
//   draw         均匀随机数 u
//   totalMass    各站点可精确聚合的总质量锚点 W（确定分数）
//   cumulative   直接围绕真实累积和 S_k 的闭区间（逆 CDF 实际比较的量）
//   approximation 各主题近似权重，用于在安全集内给出候选结论
//   intervals    可选的逐主题权重区间，供展示与分量校验
// 消息可 JSON 序列化跨站点传递；分数以 "n/d" 字符串保存，避免浮点往返损失。
export function encodeDrawMessage(message) {
  return {
    token: message.token,
    round: message.round,
    draw: toText(message.draw),
    totalMass: toText(message.totalMass),
    approximation: message.approximation.map(toText),
    cumulative: message.cumulative.map((interval) => ({ low: toText(interval.low), high: toText(interval.high) })),
    intervals: message.intervals.map((interval) => ({ low: toText(interval.low), high: toText(interval.high) })),
  };
}

export function decodeDrawMessage(encoded) {
  if (!encoded || typeof encoded.token !== 'number' || typeof encoded.round !== 'number' ||
      !Array.isArray(encoded.cumulative) || typeof encoded.draw !== 'string' ||
      typeof encoded.totalMass !== 'string') {
    throw new RangeError('Malformed handoff message');
  }
  return {
    token: encoded.token,
    round: encoded.round,
    draw: parseRational(encoded.draw),
    totalMass: parseRational(encoded.totalMass),
    approximation: (encoded.approximation ?? []).map(parseRational),
    cumulative: encoded.cumulative.map((entry) => weightInterval(parseRational(entry.low), parseRational(entry.high))),
    intervals: (encoded.intervals ?? encoded.cumulative).map((entry) =>
      weightInterval(parseRational(entry.low), parseRational(entry.high))),
  };
}

// 纯函数判定：同一条消息在任何站点、任何时刻得到相同的确认/待定结论。
export function pendingState(message) {
  const resolved = resolveDraw(message);
  return Object.freeze({
    token: message.token,
    round: message.round,
    draw: message.draw,
    totalMass: message.totalMass,
    cumulative: message.cumulative,
    intervals: message.intervals,
    approximation: Object.freeze([...message.approximation]),
    candidates: resolved.candidates,
    status: resolved.status,
    topic: resolved.topic,
  });
}

// 同一抽取的补充信息：累积区间取交后重新判定。幂等键为 (round, token)。
export function refinePending(state, message) {
  if (state.token !== message.token || state.round !== message.round) {
    throw new RangeError('Refinement describes a different draw');
  }
  if (!eq(state.draw, message.draw)) throw new RangeError('Refinement changed the uniform draw of an existing token');
  const cumulative = state.cumulative.map((current, topic) => intersect(current, message.cumulative[topic]));
  const intervals = state.intervals.map((current, topic) => intersect(current, message.intervals[topic]));
  return pendingState({
    ...message,
    cumulative,
    intervals,
    draw: state.draw,
    totalMass: state.totalMass,
    approximation: state.approximation,
  });
}
