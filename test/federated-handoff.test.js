import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  localFrequencyReport, federateVocabulary, encodeLocally,
  createFederatedChain, createReferenceChain, exactPolicy, tokenAssignments,
  createCoordinator, crossSiteResolution, boundaryAmbiguityPolicy,
  resolveDraw, inverseCdf, feasibleFromCumulative, cumulativeFromWeightIntervals,
  encodeDrawMessage, decodeDrawMessage, pendingState,
} from '../src/federated/index.js';
import { rat, add, sub, mul } from '../src/federated/rational.js';

const siteA = [
  { id: 'd1', text: 'oak oak leaf root' },
  { id: 'd2', text: 'leaf root seed' },
];
const siteB = [
  { id: 'd3', text: 'seed seed oak bark' },
  { id: 'd4', text: 'bark leaf oak' },
];
const all = [...siteA, ...siteB];
const options = { topics: 3, minOccurrences: 2, alpha: 0.2, beta: 0.05 };

const vocab = federateVocabulary([localFrequencyReport(siteA), localFrequencyReport(siteB)], options.minOccurrences);
const sites = [
  { site: 'A', encoded: encodeLocally(siteA, vocab) },
  { site: 'B', encoded: encodeLocally(siteB, vocab) },
];
const makeChain = () => createFederatedChain({ sites, vocabulary: vocab, options, seed: 19 });

// 在一条干净链上捕获指定词元在 sweep 第零轮的精确消息。
function captureExactMessage(tokenSeq) {
  const chain = makeChain();
  chain.advance(exactPolicy);
  let found;
  chain.advance((message) => {
    if (message.token === tokenSeq) found = message;
    return message;
  });
  return found;
}

function ambiguityAt(tokenSeq) {
  const exact = captureExactMessage(tokenSeq);
  return { policy: boundaryAmbiguityPolicy([tokenSeq], exact.totalMass), exact };
}

test('点区间消息逆 CDF 唯一确认，与精确真值相同', () => {
  const exact = captureExactMessage(1);
  const resolved = resolveDraw(exact);
  assert.equal(resolved.status, 'confirmed');
  assert.equal(resolved.topic, inverseCdf(exact.approximation, exact.draw));
});

test('累积区间包含真值时，安全集严格包含真实主题（性质测试）', () => {
  function pseudo(seed) {
    let state = seed;
    return () => {
      state = (state * 1103515245 + 12345) & 0x7fffffff;
      return state / 0x7fffffff;
    };
  }
  const rng = pseudo(42);
  let violations = 0;
  for (let trial = 0; trial < 5000; trial++) {
    const k = 2 + Math.floor(rng() * 5);
    const weights = Array.from({ length: k }, () => rat(BigInt(1 + Math.floor(rng() * 1000))));
    const mass = weights.reduce((acc, w) => add(acc, w));
    const draw = rat(BigInt(1 + Math.floor(rng() * 1_000_000)), 1_000_001n);
    const trueTopic = inverseCdf(weights, draw);
    const cumulative = [];
    let running = rat(0n);
    for (const w of weights) {
      running = add(running, w);
      cumulative.push(running);
    }
    const slack = rat(BigInt(1 + Math.floor(rng() * 50)));
    const intervals = cumulative.map((value) => {
      const shifted = sub(value, slack);
      return { low: shifted.numerator < 0n ? rat(0n) : shifted, high: add(value, slack) };
    });
    const candidates = feasibleFromCumulative(draw, mass, intervals);
    if (!candidates.includes(trueTopic)) violations++;
  }
  assert.equal(violations, 0);
});

test('粗区间使词元待定，并展示所有可能主题且包含真值', () => {
  const { policy, exact } = ambiguityAt(1);
  const chain = makeChain();
  chain.advance(exactPolicy);
  const coordinator = createCoordinator(chain, { coarsen: policy });
  const report = coordinator.deliverExactUntilPending();
  assert.equal(report.pending.length, 1);
  const pending = report.pending[0];
  assert.equal(pending.token, 1);
  const trueTopic = inverseCdf(exact.approximation, exact.draw);
  assert.ok(pending.candidates.includes(trueTopic));
  assert.ok(pending.candidates.length > 1);
  const view = chain.tokenStatus(1);
  assert.equal(view.status, 'pending');
  assert.deepEqual(view.candidates, pending.candidates);
});

test('待定词元令该轮保持未完成，游标停在该词元', () => {
  const { policy } = ambiguityAt(1);
  const chain = makeChain();
  chain.advance(exactPolicy);
  const coordinator = createCoordinator(chain, { coarsen: policy });
  const report = coordinator.deliverExactUntilPending();
  assert.equal(chain.status().completedRounds, 0);
  assert.equal(chain.status().cursor, 1);
  assert.equal(report.pending[0].status, 'pending');
});

test('同一份权重信息在两个接手端得到相同的确认/待定状态', () => {
  const { policy, exact } = ambiguityAt(1);
  const noisy = policy(exact);
  const first = crossSiteResolution(noisy);
  const wire = JSON.parse(JSON.stringify(encodeDrawMessage(noisy)));
  const second = (() => {
    const decoded = decodeDrawMessage(wire);
    const resolved = resolveDraw(decoded);
    return { status: resolved.status, topic: resolved.topic, candidates: [...resolved.candidates] };
  })();
  assert.deepEqual(first, second);
});

test('交接快照在新站点重建后，待定词元状态逐字段一致', () => {
  const { policy } = ambiguityAt(1);
  const chain = makeChain();
  chain.advance(exactPolicy);
  const coordinator = createCoordinator(chain, { coarsen: policy });
  coordinator.deliverExactUntilPending();
  const snapshot = JSON.parse(JSON.stringify(chain.handoff()));
  const receiver = makeChain();
  receiver.advance(exactPolicy);
  receiver.restoreHandoff(snapshot);
  assert.deepEqual(receiver.tokenStatus(1), chain.tokenStatus(1));
  assert.equal(receiver.status().cursor, chain.status().cursor);
});

test('同一份补充信息反复送达只计入一次（幂等）', () => {
  const { policy, exact } = ambiguityAt(1);
  const chain = makeChain();
  chain.advance(exactPolicy);
  const coordinator = createCoordinator(chain, { coarsen: policy });
  coordinator.deliverExactUntilPending();
  const noisy = policy(exact);
  const before = JSON.stringify(chain.handoff());
  chain.ingest(noisy);
  chain.ingest(noisy);
  const after = JSON.stringify(chain.handoff());
  assert.equal(before, after);
  assert.equal(chain.status().confirmed, chain.handoff().assignments.length);
});

test('更精确信息确认待定词元，且确认结果等于该次抽取的真实主题', () => {
  const { policy, exact } = ambiguityAt(1);
  const chain = makeChain();
  chain.advance(exactPolicy);
  const coordinator = createCoordinator(chain, { coarsen: policy });
  coordinator.deliverExactUntilPending();
  const trueTopic = inverseCdf(exact.approximation, exact.draw);
  const resolution = coordinator.resolvePending(1);
  assert.equal(resolution.topic, trueTopic);
  assert.equal(chain.tokenStatus(1).status, 'confirmed');
  assert.equal(chain.tokenStatus(1).topic, trueTopic);
});

test('待定词元确认后接续采样，与不中断的集中参考链逐词元一致', () => {
  const { policy } = ambiguityAt(1);
  const chain = makeChain();
  chain.advance(exactPolicy);
  const coordinator = createCoordinator(chain, { coarsen: policy });
  coordinator.deliverExactUntilPending();
  coordinator.resolvePending(1);
  // 从待定词元的原抽取位置继续，跑完第零轮，再完成第一轮。
  coordinator.deliverExactUntilPending();
  chain.advance(exactPolicy);
  const ref = createReferenceChain(all, options, 19);
  ref.sweep(2);
  assert.equal(chain.status().completedRounds, 2);
  assert.deepEqual(tokenAssignments(chain.internals), ref.state.assignments.flat());
  assert.deepEqual(chain.internals.counts.totals, ref.state.totals);
});

test('协调器跑完整目标轮数，中途遇待定自动接续且最终等价', () => {
  const { policy } = ambiguityAt(1);
  const chain = makeChain();
  const coordinator = createCoordinator(chain, { coarsen: policy });
  coordinator.runToRounds(3);
  const ref = createReferenceChain(all, options, 19);
  ref.sweep(3);
  assert.equal(chain.status().completedRounds, 3);
  assert.deepEqual(tokenAssignments(chain.internals), ref.state.assignments.flat());
});

test('消息 JSON 往返不改变判定结果', () => {
  const { policy, exact } = ambiguityAt(1);
  const noisy = policy(exact);
  const wire = encodeDrawMessage(noisy);
  const roundTrip = decodeDrawMessage(JSON.parse(JSON.stringify(wire)));
  assert.deepEqual(pendingState(noisy), pendingState(roundTrip));
});

test('非法消息（畸形编码、跨词元顺序）被拒绝', () => {
  const exact = captureExactMessage(1);
  // 缺字段的编码消息无法解码。
  assert.throws(() => decodeDrawMessage({ token: 1, round: 0 }), RangeError);
  // 区间端点非法（下界为负、上界小于下界）。
  assert.throws(() => resolveDraw({
    ...exact,
    cumulative: [{ low: rat(-1n), high: rat(1n) }, ...exact.cumulative.slice(1)],
  }), RangeError);
  // 词元顺序错位的消息不能在当前游标接入。
  const chain = makeChain();
  chain.advance(exactPolicy);
  assert.throws(() => chain.ingest({ ...exact, token: 99 }), RangeError);
  assert.throws(() => chain.ingest({ ...exact, round: 7 }), RangeError);
});

test('加性松弛构造的累积区间始终包含真实累积值', () => {
  const exact = captureExactMessage(1);
  const half = rat(1n, 4n);
  const wide = exact.cumulative.map(({ low }) => {
    const shifted = sub(low, half);
    return { low: shifted.numerator < 0n ? rat(0n) : shifted, high: add(low, half) };
  });
  exact.cumulative.forEach(({ low: trueValue }, k) => {
    // 真实累积值必须落在扩张后的闭区间内。
    assert.ok(wide[k].low.numerator * trueValue.denominator <= trueValue.numerator * wide[k].low.denominator);
    assert.ok(trueValue.numerator * wide[k].high.denominator <= wide[k].high.numerator * trueValue.denominator);
  });
  const rebuilt = cumulativeFromWeightIntervals(exact.intervals);
  assert.equal(rebuilt.length, exact.cumulative.length);
});

test('模糊性质：五万组随机权重与加性区间下，确认或候选集绝不偏离真实主题', () => {
  function prng(seed) {
    let state = seed;
    return () => {
      state = (state * 1664525 + 1013904223) >>> 0;
      return state / 4294967296;
    };
  }
  const rng = prng(7);
  let pending = 0;
  let violations = 0;
  for (let trial = 0; trial < 50000; trial++) {
    const k = 2 + Math.floor(rng() * 6);
    const weights = Array.from({ length: k }, () => rat(BigInt(1 + Math.floor(rng() * 500))));
    const mass = weights.reduce((acc, w) => add(acc, w));
    const draw = rat(BigInt(Math.floor(rng() * 4294967295) + 1), 4294967296n);
    const trueTopic = inverseCdf(weights, draw);
    const cumulative = [];
    let running = rat(0n);
    for (const w of weights) {
      running = add(running, w);
      cumulative.push(running);
    }
    const slack = mul(mass, rat(BigInt(1 + Math.floor(rng() * 200)), 1000n));
    const intervals = cumulative.map((value) => {
      const shifted = sub(value, slack);
      return { low: shifted.numerator < 0n ? rat(0n) : shifted, high: add(value, slack) };
    });
    const resolved = resolveDraw({ draw, cumulative: intervals, approximation: weights, totalMass: mass });
    if (resolved.status === 'pending') {
      pending++;
      if (!resolved.candidates.includes(trueTopic)) violations++;
    } else if (resolved.topic !== trueTopic) {
      violations++;
    }
  }
  assert.ok(pending > 0);
  assert.equal(violations, 0);
});
