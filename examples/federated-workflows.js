import assert from 'node:assert/strict';
import { compileCorpus } from '../src/text/corpus.js';
import {
  localFrequencyReport, federateVocabulary, encodeLocally,
  createFederatedChain, createReferenceChain, exactPolicy, tokenAssignments,
  createCoordinator, crossSiteResolution, boundaryAmbiguityPolicy,
  documentTopicDistribution, topicWordDistribution, inverseCdf,
} from '../src/federated/index.js';
import { toText } from '../src/federated/rational.js';

// 语料分散在两个工作端，原文和完整逐词元序列永不离开站点。
const siteA = [
  { id: 'sky-1', text: 'star orbit star light orbit' },
  { id: 'sky-2', text: 'orbit satellite star light' },
];
const siteB = [
  { id: 'soil-1', text: 'root soil root seed leaf seed' },
  { id: 'soil-2', text: 'leaf seed soil soil root' },
];
const whole = [...siteA, ...siteB];
const options = { topics: 3, minOccurrences: 2, alpha: 0.2, beta: 0.05 };

const workflows = {
  // 各站点只上报词项频次摘要，合并后得到与集中训练相同的词表和编号。
  vocabulary() {
    const reports = [localFrequencyReport(siteA), localFrequencyReport(siteB)];
    const vocabulary = federateVocabulary(reports, options.minOccurrences);
    const central = [...compileCorpus(whole, options.minOccurrences).tokens];
    assert.deepEqual([...vocabulary.tokens], central);
    return { sites: reports.length, tokens: [...vocabulary.tokens], documentCount: vocabulary.documentCount };
  },

  // 全连通精确消息下，联邦训练逐词元复现集中逐词采样。
  equivalence() {
    const vocabulary = federateVocabulary([localFrequencyReport(siteA), localFrequencyReport(siteB)], options.minOccurrences);
    const sites = [{ encoded: encodeLocally(siteA, vocabulary) }, { encoded: encodeLocally(siteB, vocabulary) }];
    const federated = createFederatedChain({ sites, vocabulary, options, seed: 19 });
    const reference = createReferenceChain(whole, options, 19);
    federated.advance(exactPolicy);
    for (let round = 0; round < 4; round++) {
      federated.advance(exactPolicy);
      reference.sweep(1);
    }
    const sameAssignments = JSON.stringify(tokenAssignments(federated.internals)) ===
      JSON.stringify(reference.state.assignments.flat());
    assert.ok(sameAssignments);
    const theta = documentTopicDistribution(federated.internals);
    const phi = topicWordDistribution(federated.internals);
    return {
      rounds: federated.status().completedRounds,
      sameAssignments,
      documentRows: theta.length,
      topicWordCells: phi.length * phi[0].length,
      sampleTopicWord: toText(phi[0][0]),
    };
  },

  // 交接时只拿到近似权重和包含真值的累积区间：信息不足则词元待定并列出可能主题。
  handoff() {
    const vocabulary = federateVocabulary([localFrequencyReport(siteA), localFrequencyReport(siteB)], options.minOccurrences);
    const sites = [{ encoded: encodeLocally(siteA, vocabulary) }, { encoded: encodeLocally(siteB, vocabulary) }];
    const make = () => createFederatedChain({ sites, vocabulary, options, seed: 19 });
    const chain = make();
    chain.advance(exactPolicy);
    // 取第零轮第三个词元的总质量，构造跨边界的加性不确定区间。
    const probe = make();
    probe.advance(exactPolicy);
    let anchor;
    probe.advance((message) => { if (message.token === 2) anchor = message.totalMass; return message; });
    const policy = boundaryAmbiguityPolicy([2], anchor);
    const coordinator = createCoordinator(chain, { coarsen: policy });
    const stalled = coordinator.deliverExactUntilPending();
    const pending = stalled.pending[0];
    // 同一份信息在另一个接手端得到完全相同的结论。
    const elsewhere = crossSiteResolution(policy(coordinator.heldMessage(2)));
    assert.deepEqual(elsewhere.candidates, pending.candidates);
    // 快照迁移到新站点，待定状态逐字段保持。
    const receiver = make();
    receiver.advance(exactPolicy);
    receiver.restoreHandoff(JSON.parse(JSON.stringify(chain.handoff())));
    assert.deepEqual(receiver.tokenStatus(2), chain.tokenStatus(2));
    return {
      token: pending.token,
      status: pending.status,
      possibleTopics: [...pending.candidates],
      roundIncomplete: chain.status().completedRounds,
      crossSite: elsewhere.status,
    };
  },

  // 收到更精确信息后从原抽取位置接续，重复送达幂等，最终与不中断采样一致。
  resume() {
    const vocabulary = federateVocabulary([localFrequencyReport(siteA), localFrequencyReport(siteB)], options.minOccurrences);
    const sites = [{ encoded: encodeLocally(siteA, vocabulary) }, { encoded: encodeLocally(siteB, vocabulary) }];
    const make = () => createFederatedChain({ sites, vocabulary, options, seed: 19 });
    const chain = make();
    chain.advance(exactPolicy);
    const probe = make();
    probe.advance(exactPolicy);
    let anchor;
    probe.advance((message) => { if (message.token === 2) anchor = message.totalMass; return message; });
    const policy = boundaryAmbiguityPolicy([2], anchor);
    const coordinator = createCoordinator(chain, { coarsen: policy });
    coordinator.deliverExactUntilPending();
    const held = coordinator.heldMessage(2);
    const trueTopic = inverseCdf(held.approximation, held.draw);
    // 同一份粗消息反复送达，赋值不重复计入。
    const noisy = policy(held);
    const before = JSON.stringify(chain.handoff());
    chain.ingest(noisy);
    chain.ingest(noisy);
    assert.equal(JSON.stringify(chain.handoff()), before);
    // 收紧区间直到唯一确认，确认结果就是该次抽取的真实主题。
    const resolved = coordinator.resolvePending(2);
    assert.equal(resolved.topic, trueTopic);
    // 接续跑完三轮，与无中断的集中参考链逐词元一致。
    coordinator.runToRounds(3);
    const reference = createReferenceChain(whole, options, 19);
    reference.sweep(3);
    assert.deepEqual(tokenAssignments(chain.internals), reference.state.assignments.flat());
    return {
      resolvedTopic: resolved.topic,
      refinementSteps: resolved.trace.length,
      rounds: chain.status().completedRounds,
      matchesUninterrupted: true,
    };
  },
};

const selected = process.argv[2] ?? 'all';
const names = selected === 'all' ? Object.keys(workflows) : [selected];
for (const name of names) {
  if (!Object.hasOwn(workflows, name)) throw new Error(`Unknown federated workflow: ${name}`);
  const result = workflows[name]();
  console.log(JSON.stringify({ workflow: name, result }));
}
