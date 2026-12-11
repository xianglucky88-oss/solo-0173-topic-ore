import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  localFrequencyReport, federateVocabulary, encodeLocally,
  createFederatedChain, createReferenceChain, exactPolicy, tokenAssignments,
} from '../src/federated/index.js';
import { compileCorpus } from '../src/text/corpus.js';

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

function buildVocabulary() {
  return federateVocabulary([localFrequencyReport(siteA), localFrequencyReport(siteB)], options.minOccurrences);
}

function buildSites(vocab) {
  return [
    { site: 'A', encoded: encodeLocally(siteA, vocab) },
    { site: 'B', encoded: encodeLocally(siteB, vocab) },
  ];
}

test('联邦词表与整批集中训练的词表和编号逐字段一致', () => {
  const vocab = buildVocabulary();
  const central = compileCorpus(all, options.minOccurrences);
  assert.deepEqual([...vocab.tokens], [...central.tokens]);
  assert.equal(vocab.tokens.length, central.tokens.length);
  for (const [term, id] of vocab.index) assert.equal(central.index.get(term), id);
});

test('单站点稀缺、合并后达阈值的词进入统一词表', () => {
  const sparse = [{ id: 'x', text: 'fern fern fern' }];
  const dense = [{ id: 'y', text: 'fern moss moss' }];
  const vocab = federateVocabulary([localFrequencyReport(sparse), localFrequencyReport(dense)], 3);
  assert.ok(vocab.tokens.includes('fern'));
  assert.equal(vocab.globalFrequency.get('fern'), 4);
});

test('原文与未登录词序列留在站点，本地编码只产出词号', () => {
  const vocab = buildVocabulary();
  const encoded = encodeLocally([{ id: 'z', text: 'oak unknownword leaf' }], vocab);
  assert.equal(encoded[0].omitted, 1);
  assert.deepEqual(encoded[0].symbols, [vocab.index.get('oak'), vocab.index.get('leaf')]);
});

test('精确策略下联邦链初始化与集中参考链逐词元一致', () => {
  const vocab = buildVocabulary();
  const fed = createFederatedChain({ sites: buildSites(vocab), vocabulary: vocab, options, seed: 19 });
  const ref = createReferenceChain(all, options, 19);
  fed.advance(exactPolicy);
  assert.deepEqual(tokenAssignments(fed.internals), ref.state.assignments.flat());
});

test('精确策略多轮 sweep 的赋值、计数与随机状态逐字段一致', () => {
  const vocab = buildVocabulary();
  const fed = createFederatedChain({ sites: buildSites(vocab), vocabulary: vocab, options, seed: 19 });
  const ref = createReferenceChain(all, options, 19);
  fed.advance(exactPolicy);
  for (let round = 0; round < 5; round++) {
    fed.advance(exactPolicy);
    ref.sweep(1);
    assert.deepEqual(tokenAssignments(fed.internals), ref.state.assignments.flat());
    assert.deepEqual(fed.internals.counts.totals, ref.state.totals);
    assert.deepEqual(
      fed.internals.counts.byDoc.map((row) => [...row].sort()),
      ref.state.byDoc.map((row) => [...row].sort()),
    );
    assert.deepEqual(
      fed.internals.counts.byWord.map((row) => [...row].sort()),
      ref.state.byWord.map((row) => [...row].sort()),
    );
  }
  assert.equal(fed.internals.randomState, ref.state.randomState);
});

test('联邦精确链与现有浮点集中链（src/sampler）逐词元一致', async () => {
  const { createTopicChain } = await import('../src/index.js');
  const vocab = buildVocabulary();
  const fed = createFederatedChain({ sites: buildSites(vocab), vocabulary: vocab, options, seed: 19 });
  const central = createTopicChain(all, options, { seed: 19 });
  fed.advance(exactPolicy);
  assert.deepEqual(tokenAssignments(fed.internals), central.checkpoint().assignments.flat());
  for (let round = 0; round < 3; round++) {
    fed.advance(exactPolicy);
    central.sweep(1);
    assert.deepEqual(tokenAssignments(fed.internals), central.checkpoint().assignments.flat());
  }
});

test('换站点切分但文档顺序、配置与种子相同时结果一致', () => {
  const vocab = buildVocabulary();
  const sitesOne = [{ site: 'all', encoded: encodeLocally(all, vocab) }];
  const sitesTwo = buildSites(vocab);
  const one = createFederatedChain({ sites: sitesOne, vocabulary: vocab, options, seed: 19 });
  const two = createFederatedChain({ sites: sitesTwo, vocabulary: vocab, options, seed: 19 });
  one.advance(exactPolicy);
  two.advance(exactPolicy);
  for (let round = 0; round < 3; round++) {
    one.advance(exactPolicy);
    two.advance(exactPolicy);
  }
  assert.deepEqual(tokenAssignments(one.internals), tokenAssignments(two.internals));
});
