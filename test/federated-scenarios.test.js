import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  localFrequencyReport, federateVocabulary, encodeLocally,
  createFederatedChain, createReferenceChain, exactPolicy, tokenAssignments,
  createCoordinator, boundaryAmbiguityPolicy,
  documentTopicDistribution, topicWordDistribution,
} from '../src/federated/index.js';
import { add, eq, rat } from '../src/federated/rational.js';

const docs = [
  { id: 'a', text: 'apple berry cherry apple berry' },
  { id: 'b', text: 'cherry date apple date' },
  { id: 'c', text: 'elder fig berry grape elder' },
  { id: 'd', text: 'grape haw apple fig cherry' },
  { id: 'e', text: 'berry date haw grape fig' },
  { id: 'f', text: 'apple elder cherry haw berry' },
];
const options = { topics: 4, minOccurrences: 2, alpha: 0.3, beta: 0.1 };

function split(take) {
  const left = docs.slice(0, take);
  const right = docs.slice(take);
  const vocabulary = federateVocabulary([localFrequencyReport(left), localFrequencyReport(right)], options.minOccurrences);
  return {
    vocabulary,
    sites: [{ encoded: encodeLocally(left, vocabulary) }, { encoded: encodeLocally(right, vocabulary) }],
  };
}

test('多个词元同时待定时各自保留候选集，全部确认后与集中链一致', () => {
  const { vocabulary, sites } = split(3);
  const make = () => createFederatedChain({ sites, vocabulary, options, seed: 23 });
  // 取两个词元的总质量锚点。
  const anchors = new Map();
  const probe = make();
  probe.advance(exactPolicy);
  probe.advance((message) => {
    if (message.token === 1 || message.token === 4) anchors.set(message.token, message.totalMass);
    return message;
  });
  const policy = boundaryAmbiguityPolicy([1, 4], rat(1n));
  const chain = make();
  chain.advance(exactPolicy);
  const coordinator = createCoordinator(chain, { coarsen: policy });
  const report = coordinator.deliverExactUntilPending();
  // 第一个待定词元会让该轮停下来，先解析它，再推进到第二个。
  assert.equal(report.pending[0].token, 1);
  coordinator.resolvePending(1);
  const second = coordinator.deliverExactUntilPending();
  assert.equal(second.pending[0].token, 4);
  coordinator.resolvePending(4);
  coordinator.runToRounds(2);
  const reference = createReferenceChain(docs, options, 23);
  reference.sweep(2);
  assert.deepEqual(tokenAssignments(chain.internals), reference.state.assignments.flat());
});

test('文档主题分布与主题词概率均为精确分数且归一', () => {
  const { vocabulary, sites } = split(2);
  const chain = createFederatedChain({ sites, vocabulary, options, seed: 23 });
  chain.advance(exactPolicy);
  chain.advance(exactPolicy);
  const theta = documentTopicDistribution(chain.internals);
  for (const row of theta) {
    const total = row.topics.reduce((acc, value) => add(acc, value));
    assert.ok(eq(total, rat(1n)));
  }
  const phi = topicWordDistribution(chain.internals);
  for (const row of phi) {
    const total = row.reduce((acc, value) => add(acc, value));
    assert.ok(eq(total, rat(1n)));
  }
});

test('不同站点切分边界、相同全局文档顺序下训练结果一致', () => {
  const runs = [split(1), split(2), split(4)].map(({ vocabulary, sites }) => {
    const chain = createFederatedChain({ sites, vocabulary, options, seed: 23 });
    chain.advance(exactPolicy);
    chain.advance(exactPolicy);
    chain.advance(exactPolicy);
    return tokenAssignments(chain.internals);
  });
  for (let i = 1; i < runs.length; i++) assert.deepEqual(runs[i], runs[0]);
});

test('协调器在多轮中反复遇待定仍能完整恢复且不丢计数', () => {
  const { vocabulary, sites } = split(3);
  const make = () => createFederatedChain({ sites, vocabulary, options, seed: 23 });
  const anchors = new Map();
  const probe = make();
  probe.advance(exactPolicy);
  probe.advance((message) => {
    if ([0, 3, 6].includes(message.token)) anchors.set(message.token, message.totalMass);
    return message;
  });
  const chain = make();
  const coordinator = createCoordinator(chain, { coarsen: boundaryAmbiguityPolicy([0, 3, 6], rat(1n)) });
  coordinator.runToRounds(3);
  const reference = createReferenceChain(docs, options, 23);
  reference.sweep(3);
  assert.deepEqual(tokenAssignments(chain.internals), reference.state.assignments.flat());
  // 全局计数守恒：每个词元恰好一个主题。
  const assigned = tokenAssignments(chain.internals).filter((topic) => topic !== undefined).length;
  const totalCount = chain.internals.counts.totals.reduce((sum, n) => sum + n, 0);
  assert.equal(assigned, totalCount);
});
