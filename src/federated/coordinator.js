import { mul, rat } from './rational.js';
import { resolveDraw } from './interval.js';
import { encodeDrawMessage, decodeDrawMessage } from './handoff.js';
import { refinedMessage } from './policy.js';

// 协调器不接触任何站点原文：它只在站点上报的分量计数上生成权重区间消息，
// 并负责把更精确的补充信息投递给当前停在待定词元的训练端。
export function createCoordinator(chain, { coarsen, refineSteps = 8 } = {}) {
  const held = new Map();

  function deliverExactUntilPending() {
    return chain.advance((message) => {
      // 精确原件始终留存在协调器，用于后续生成更精确的补充信息；
      // 下发给训练端的是按策略放大后的区间消息，原文与完整词元序列仍在站点。
      held.set(message.token, message);
      return coarsen ? coarsen(message) : message;
    });
  }

  // 反复收紧待定词元的区间，直到唯一主题可确认；每轮收紧仍保留真值。
  function refineOnce(tokenSeq, fraction) {
    const exact = held.get(tokenSeq);
    if (!exact) throw new RangeError(`No held exact message for token ${tokenSeq}`);
    const refined = refinedMessage(exact, fraction);
    const result = chain.ingest(refined);
    if (result === null) return { duplicate: true };
    if (result.status === 'confirmed') held.delete(tokenSeq);
    return result;
  }

  // 以加性松弛序列收紧待定词元的累积区间：从初始松弛逐次缩小，
  // 最后一次送达点区间（delta=0），安全集必然收缩到唯一真实主题。
  function resolvePending(tokenSeq, { startSlack = rat(1n, 10n), factor = rat(1n, 100n), includeExact = true } = {}) {
    let slack = startSlack;
    const trace = [];
    for (let step = 0; step < refineSteps; step++) {
      const result = refineOnce(tokenSeq, slack);
      if (result.duplicate) return { trace, duplicate: true };
      trace.push({ status: result.status, candidates: [...result.candidates], slack: slack.toString() });
      if (result.status === 'confirmed') return { trace, topic: result.topic };
      slack = mul(slack, factor);
    }
    if (includeExact) {
      const exactResult = refineOnce(tokenSeq, rat(0n));
      trace.push({ status: exactResult.status, candidates: [...exactResult.candidates], slack: '0' });
      if (exactResult.status === 'confirmed') return { trace, topic: exactResult.topic };
    }
    const status = chain.tokenStatus(tokenSeq);
    if (status.status !== 'pending') return { trace, topic: status.topic };
    throw new RangeError('Refinement budget exhausted without confirming the token');
  }

  // 完整跑完指定轮数：遇到待定就收紧区间接续，确认后从原抽取位置继续。
  function runToRounds(targetRounds) {
    const report = [];
    let snapshot = deliverExactUntilPending();
    while (snapshot.completedRounds < targetRounds || snapshot.phase === 'initializing') {
      if (snapshot.pending.length === 0) {
        snapshot = deliverExactUntilPending();
        if (snapshot.pending.length === 0 && snapshot.completedRounds >= targetRounds && snapshot.phase === 'sweep') break;
      }
      for (const pending of snapshot.pending) resolvePending(pending.token);
      snapshot = deliverExactUntilPending();
      report.push(chain.status());
      if (report.length > 10000) throw new RangeError('Coordinator failed to make progress');
    }
    return chain.status();
  }

  return {
    deliverExactUntilPending,
    refineOnce,
    resolvePending,
    runToRounds,
    heldMessage: (tokenSeq) => held.get(tokenSeq),
    replayDuplicate(tokenSeq) {
      const exact = held.get(tokenSeq);
      if (!exact) return null;
      const before = chain.handoff();
      chain.ingest(exact);
      const after = chain.handoff();
      return { unchanged: JSON.stringify(before) === JSON.stringify(after) };
    },
  };
}

// 两个接手端收到同一条消息（含 JSON 往返）必须得到相同的确认/待定结论。
export function crossSiteResolution(message) {
  const wire = encodeDrawMessage(message);
  const decode = () => decodeDrawMessage(JSON.parse(JSON.stringify(wire)));
  const first = resolveDraw(decode());
  const second = resolveDraw(decode());
  if (first.status !== second.status || first.topic !== second.topic ||
      first.candidates.length !== second.candidates.length ||
      first.candidates.some((topic, i) => topic !== second.candidates[i])) {
    throw new RangeError('Cross-site resolution diverged on the same weight information');
  }
  return Object.freeze({ status: first.status, topic: first.topic, candidates: Object.freeze([...first.candidates]) });
}
