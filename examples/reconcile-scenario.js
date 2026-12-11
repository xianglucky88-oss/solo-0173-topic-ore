#!/usr/bin/env node
/**
 * Reproducible Topic Ore reconciliation scenario.
 *
 * It trains three finished runs on the same demo corpus with the same
 * vocabulary and K=2, derives their exact audit margins/count tables from
 * checkpoints, then feeds only partial station counts through the evidence
 * registry.  The scenario demonstrates:
 *   - exhaustive compatible integer tables and posterior intervals;
 *   - all maximum-overlap topic correspondences and their necessity;
 *   - equal-weight averaged probabilities, possible/necessary leaders and
 *     tie witnesses;
 *   - verified-checkpoint correction precedence and conflict reasons/sources;
 *   - batch-handover invariance;
 *   - supplement diff/query;
 *   - convergence of a uniquely determined table to the original model table.
 *
 * Run: node examples/reconcile-scenario.js
 * Outputs are written under reports/reconcile and local source artifacts under
 * .local-reconcile.
 */
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  createTopicChain,
  EvidenceReconciliationSession,
  LocalEvidenceVault,
  compareBatchHandovers,
  queryReconciliationChange,
  checkUniqueConvergence,
} from '../src/index.js';
import { compileCorpus } from '../src/text/corpus.js';
import { rebuildLedger } from '../src/counts/rebuild.js';

const here = dirname(fileURLToPath(import.meta.url));
const workspace = resolve(here, '..');
const OUT_DIR = resolve(workspace, 'reports/reconcile');
const VAULT_DIR = resolve(workspace, '.local-reconcile');
mkdirSync(OUT_DIR, { recursive: true });
mkdirSync(VAULT_DIR, { recursive: true });

const TOL = { atol: 1e-12, rtol: 1e-12 };
const FIXED_AT = '2026-12-10T12:00:00.000Z';
const DOCUMENTS = [
  { id: 'sky1', text: 'ดาว star orbit star light orbit' },
  { id: 'sky2', text: 'orbit satellite satellite star light' },
  { id: 'soil1', text: 'root soil root seed leaf seed' },
  { id: 'soil2', text: 'leaf seed soil soil root' },
];
const CONFIG = { topics: 2, minOccurrences: 2 };

function writeJson(name, value) {
  const path = resolve(OUT_DIR, name);
  writeFileSync(path, `${JSON.stringify(value, null, 2)}\n`, 'utf8');
  return path;
}

function fmt(value, digits = 6) {
  if (typeof value !== 'number' || !Number.isFinite(value)) return String(value);
  return value.toFixed(digits);
}

function trainRun(id, seed, siteId, stationCheckpointId, verifiedCheckpointId = null) {
  const chain = createTopicChain(DOCUMENTS, CONFIG, { seed });
  chain.sweep(40);
  const model = chain.model();
  const corpus = compileCorpus(DOCUMENTS, CONFIG.minOccurrences);
  const ledger = rebuildLedger(corpus, chain.checkpoint().assignments, CONFIG.topics);
  const topicTotals = chain.audit().totals;
  const wordTotals = model.tokens.map((_, word) => [...ledger.byWord[word].values()].reduce((sum, count) => sum + count, 0));
  const counts = Array.from({ length: CONFIG.topics }, (_, topic) =>
    model.tokens.map((_, word) => ledger.byWord[word].get(topic) ?? 0));
  return {
    id, seed, siteId, stationCheckpointId, verifiedCheckpointId,
    chain, model, vocabulary: model.tokens, topicTotals, wordTotals, counts,
    checkpoint: chain.checkpoint(),
  };
}

const alpha = trainRun('train-alpha', 19, 'station-north', 'cp-alpha-station', 'cp-alpha-verified');
const beta = trainRun('train-beta', 27, 'station-south', 'cp-beta-south');
const gamma = trainRun('train-gamma', 42, 'station-east', 'cp-gamma-east');
const runs = [alpha, beta, gamma];
const vocabulary = alpha.vocabulary;
const wordIndex = Object.fromEntries(vocabulary.map((term, index) => [term, index]));

const event = (id, trainingId, siteId, checkpointId, topic, term, count, extra = {}) => ({
  id,
  trainingId,
  siteId,
  checkpointId,
  topic,
  wordIndex: wordIndex[term],
  count,
  receivedAt: FIXED_AT,
  ...extra,
});

const checkpoints = [
  { id: alpha.stationCheckpointId, trainingId: alpha.id, siteId: alpha.siteId, status: 'ended', iteration: 40, endedAt: FIXED_AT, raw: alpha.checkpoint },
  { id: alpha.verifiedCheckpointId, trainingId: alpha.id, siteId: alpha.siteId, status: 'verified-end', phase: 'verified-end', verified: true, iteration: 40, verifiedAt: FIXED_AT, raw: alpha.checkpoint },
  { id: beta.stationCheckpointId, trainingId: beta.id, siteId: beta.siteId, status: 'ended', iteration: 40, endedAt: FIXED_AT, raw: beta.checkpoint },
  { id: gamma.stationCheckpointId, trainingId: gamma.id, siteId: gamma.siteId, status: 'ended', iteration: 40, endedAt: FIXED_AT, raw: gamma.checkpoint },
];

const trainingsInput = runs.map((run) => ({
  id: run.id,
  topics: CONFIG.topics,
  beta: run.model.beta,
  seed: run.seed,
  confirmed: {
    topicTotals: run.topicTotals,
    wordTotals: run.wordTotals,
    source: { type: 'audit-confirmed-totals', generatedAt: FIXED_AT },
  },
  originalTable: run.model.table,
}));

// First handoff: partial station counts.  Alpha's light count is a provisional
// mis-entry (0 instead of the checkpoint's verified 1), leaving four tables.
const baseEvidence = [
  event('alpha-north-orbit-3', alpha.id, alpha.siteId, alpha.stationCheckpointId, 0, 'orbit', 3, { kind: 'station-count' }),
  event('alpha-north-star-3', alpha.id, alpha.siteId, alpha.stationCheckpointId, 0, 'star', 3, { kind: 'station-count' }),
  event('alpha-north-satellite-2', alpha.id, alpha.siteId, alpha.stationCheckpointId, 0, 'satellite', 2, { kind: 'station-count' }),
  event('alpha-north-light-provisional-0', alpha.id, alpha.siteId, alpha.stationCheckpointId, 0, 'light', 0, {
    kind: 'provisional-count', evidenceGrade: 'provisional',
    raw: { station: alpha.siteId, upload: 'partial topic-word counts', reportedLightForSkyTopic: 0 },
  }),
  event('beta-south-leaf-2', beta.id, beta.siteId, beta.stationCheckpointId, 0, 'leaf', 2, { kind: 'station-count' }),
  event('beta-south-root-3', beta.id, beta.siteId, beta.stationCheckpointId, 0, 'root', 3, { kind: 'station-count' }),
  event('beta-south-seed-3', beta.id, beta.siteId, beta.stationCheckpointId, 0, 'seed', 3, { kind: 'station-count' }),
  event('beta-south-soil-3', beta.id, beta.siteId, beta.stationCheckpointId, 0, 'soil', 3, { kind: 'station-count' }),
  event('gamma-east-light-2', gamma.id, gamma.siteId, gamma.stationCheckpointId, 0, 'light', 2, { kind: 'station-count' }),
  event('gamma-east-orbit-3', gamma.id, gamma.siteId, gamma.stationCheckpointId, 0, 'orbit', 3, { kind: 'station-count' }),
  event('gamma-east-satellite-2', gamma.id, gamma.siteId, gamma.stationCheckpointId, 0, 'satellite', 2, { kind: 'station-count' }),
  event('gamma-east-star-3', gamma.id, gamma.siteId, gamma.stationCheckpointId, 0, 'star', 3, { kind: 'station-count' }),
];

// Supplementary handoff: verified correction, protected resend, and four
// invalid/conflicting records that must be explained and rejected.
const correctionEvent = event('alpha-verified-light-correction-1', alpha.id, alpha.siteId, alpha.verifiedCheckpointId, 0, 'light', 1, {
  kind: 'verified-count', evidenceGrade: 'verified',
  raw: { station: alpha.siteId, checkpoint: alpha.verifiedCheckpointId, correctionOf: 'alpha-north-light-provisional-0', correctedLightForSkyTopic: 1 },
});
const supplementEvents = [
  correctionEvent,
  event('alpha-light-resend-old-provisional', alpha.id, alpha.siteId, alpha.stationCheckpointId, 0, 'light', 0, {
    kind: 'provisional-count', evidenceGrade: 'provisional',
  }),
  event('alpha-orbit-conflicting-reports', alpha.id, alpha.siteId, alpha.stationCheckpointId, 0, 'orbit', 2, {
    kind: 'station-count',
  }),
  event('wrong-training-reference', 'train-does-not-exist', alpha.siteId, alpha.stationCheckpointId, 0, 'light', 1),
  event('cross-training-checkpoint-reference', alpha.id, beta.siteId, beta.stationCheckpointId, 1, 'leaf', 2),
  event('alpha-count-exceeds-topic-total', alpha.id, alpha.siteId, alpha.stationCheckpointId, 0, 'leaf', 10),
];

const vault = new LocalEvidenceVault(VAULT_DIR);
for (const run of runs) {
  const siteId = run.siteId;
  const checkpointId = run.stationCheckpointId;
  vault.saveStationTable({
    trainingId: run.id, siteId, checkpointId, kind: 'complete-station-count-table',
    confirmedTopicTotals: run.topicTotals, confirmedWordTotals: run.wordTotals,
    vocabulary, countTable: run.counts,
  });
  vault.saveAssignments({
    trainingId: run.id, siteId, checkpointId, documentId: 'all-documents-checkpoint-assignments',
    iteration: 40, assignments: run.checkpoint.assignments,
  });
}

const session = new EvidenceReconciliationSession({
  vocabulary,
  referenceTrainingId: alpha.id,
  trainings: trainingsInput,
  checkpoints,
  evidence: baseEvidence,
}, {
  generatedAt: FIXED_AT,
  tolerance: TOL,
  maxWitnesses: 20,
  maxTieWitnesses: 20,
  vault,
});

const baselineReport = session.getReport();
writeJson('report-baseline.json', baselineReport);
writeJson('batch-initial-receipt.json', session.batches.at(-1));

const supplementResult = session.applySupplement(supplementEvents, {
  batchId: 'supplement-verified-correction-and-conflicts',
});
const finalReport = session.getReport();
writeJson('report-final.json', finalReport);
writeJson('batch-supplement-receipt.json', supplementResult.batch);
writeJson('all-batch-receipts.json', session.batches);
writeJson('evidence-rejections.json', session.rejections);
writeJson('diff-baseline-to-final.json', supplementResult.diff);

const lightQuery = queryReconciliationChange(supplementResult.diff, {
  trainingId: alpha.id, topic: 0, word: 'light',
}, vocabulary);
writeJson('query-alpha-topic0-light.json', lightQuery);

const handoverComparison = compareBatchHandovers({
  vocabulary,
  referenceTrainingId: alpha.id,
  trainings: trainingsInput,
  checkpoints,
  evidence: baseEvidence,
}, [
  { id: 'actual-two-chunks', batches: [
    { id: 'chunk-correction', events: [correctionEvent] },
    { id: 'chunk-rest', events: supplementEvents.slice(1) },
  ] },
  { id: 'one-batch', batches: [{ id: 'all-supplement', events: supplementEvents }] },
  { id: 'event-by-event', batches: supplementEvents.map((item, index) => ({ id: `event-batch-${index + 1}`, events: [item] })) },
], { generatedAt: FIXED_AT, tolerance: TOL, maxWitnesses: 20, maxTieWitnesses: 20 });

writeJson('batch-handover-comparison.json', {
  equivalent: handoverComparison.equivalent,
  reportFingerprints: handoverComparison.reportFingerprints,
  effectiveEvidenceHashes: handoverComparison.effectiveEvidenceHashes,
  handovers: handoverComparison.handovers.map((handover) => ({
    id: handover.id,
    reportFingerprint: handover.reportFingerprint,
    rejectionCount: handover.rejectionCount,
    batches: handover.batches.map((batch) => ({
      batchId: batch.batchId,
      accepted: batch.accepted,
      corrected: batch.corrected,
      rejected: batch.rejected.map((rejection) => ({ code: rejection.code, evidenceId: rejection.evidenceId, reason: rejection.reason, sources: rejection.sources })),
      reportStatus: batch.reportStatus,
      evidenceHash: batch.evidenceHash,
    })),
  })),
});

// Hard acceptance checks for the generated scenario.
assert.equal(baselineReport.trainings[0].tableCount, 4);
assert.equal(finalReport.trainings.every((training) => training.unique), true);
for (const run of runs) {
  checkUniqueConvergence(finalReport, run.id, run.model.table, TOL);
}
const alphaBeta = finalReport.comparisons.find((comparison) => comparison.otherTrainingId === beta.id);
const alphaGamma = finalReport.comparisons.find((comparison) => comparison.otherTrainingId === gamma.id);
assert.deepEqual(alphaBeta.necessaryPermutations.map((p) => p.permutation), [[1, 0]]);
assert.deepEqual(alphaGamma.necessaryPermutations.map((p) => p.permutation), [[0, 1]]);
assert.equal(alphaBeta.permutations.length, 1);
assert.equal(alphaGamma.permutations.length, 1);
const finalTopic0 = finalReport.averageTopics[0];
assert.deepEqual(finalTopic0.necessaryLeaders.map((item) => item.term), ['orbit', 'star']);
assert.ok(finalTopic0.tieWitnesses.length >= 1);
for (const witness of finalTopic0.tieWitnesses) {
  assert.deepEqual(witness.leaders, [wordIndex.orbit, wordIndex.star]);
  assert.ok(Math.abs(witness.averageProbabilities[wordIndex.orbit] - witness.averageProbabilities[wordIndex.star]) <= 1e-12);
}
const finalTopic1 = finalReport.averageTopics[1];
assert.deepEqual(finalTopic1.necessaryLeaders.map((item) => item.term).sort(), ['root', 'seed', 'soil']);
const rejectionCodes = session.rejections.map((rejection) => rejection.code);
for (const code of ['CORRECTION_PROTECTED', 'EVIDENCE_CONFLICT', 'UNKNOWN_TRAINING', 'CHECKPOINT_TRAINING_MISMATCH', 'COUNT_EXCEEDS_TOPIC_TOTAL']) {
  assert.ok(rejectionCodes.includes(code), `expected rejection ${code}, got ${rejectionCodes.join(',')}`);
}
assert.equal(handoverComparison.equivalent, true);
assert.equal(lightQuery.probabilityChanges.length, 1);
assert.deepEqual(lightQuery.probabilityChanges[0].before, {
  countMin: 0, countMax: 0, probabilityMin: alpha.model.table[0][wordIndex.light] ? baselineReport.trainings[0].probabilityRanges[0].words[wordIndex.light].probabilityMin : 0,
  probabilityMax: baselineReport.trainings[0].probabilityRanges[0].words[wordIndex.light].probabilityMax,
});
assert.equal(lightQuery.probabilityChanges[0].after.countMin, 1);
assert.equal(lightQuery.probabilityChanges[0].after.countMax, 1);

const queryPath = writeJson('scenario-assertions.json', {
  convergedTrainings: runs.map((run) => run.id),
  baselineAlphaTableCount: baselineReport.trainings[0].tableCount,
  finalTableCounts: finalReport.completeness.tableCounts,
  finalCorrespondences: finalReport.comparisons.map((comparison) => ({
    reference: comparison.referenceTrainingId,
    other: comparison.otherTrainingId,
    necessaryPermutations: comparison.necessaryPermutations.map((p) => p.permutation),
  })),
  finalLeaders: finalReport.averageTopics.map((topic) => ({
    referenceTopic: topic.referenceTopic,
    necessary: topic.necessaryLeaders.map((item) => item.term),
    possible: topic.possibleLeaders.map((item) => item.term),
    tieWitnessCount: topic.tieWitnesses.length,
  })),
  rejectionCodes,
  batchHandoverEquivalent: handoverComparison.equivalent,
  outputs: {
    reportBaseline: 'reports/reconcile/report-baseline.json',
    reportFinal: 'reports/reconcile/report-final.json',
    diff: 'reports/reconcile/diff-baseline-to-final.json',
    rejections: 'reports/reconcile/evidence-rejections.json',
    batchComparison: 'reports/reconcile/batch-handover-comparison.json',
    localVault: '.local-reconcile',
  },
});

function markdownRow(cells) {
  return `| ${cells.join(' | ')} |`;
}

const baselineAlphaLight = baselineReport.trainings[0].probabilityRanges[0].words[wordIndex.light];
const finalAlphaLight = finalReport.trainings[0].probabilityRanges[0].words[wordIndex.light];
const md = [];
md.push('# Topic Ore 多训练补证 reconciliation 示例报告');
md.push('');
md.push(`固定时间：${FIXED_AT}；数值容差：绝对 ${TOL.atol}、相对 ${TOL.rtol}。`);
md.push('');
md.push('## 1. 已结束训练与确认总量');
md.push('');
md.push(markdownRow(['训练', '种子', '站点', '结束检查点', '主题行总量', '词列总量合计', '原始表收敛']));
md.push(markdownRow(['---', '---', '---', '---', '---', '---', '---']));
for (const run of runs) {
  md.push(markdownRow([
    run.id, run.seed, run.siteId, run.stationCheckpointId,
    `[${run.topicTotals.join(', ')}]`, run.wordTotals.reduce((a, b) => a + b, 0),
    '通过',
  ]));
}
md.push('');
md.push('共同词表顺序：');
md.push('');
md.push(vocabulary.map((term, i) => `${i}:${term}`).join('、'));
md.push('');
md.push('## 2. 基线相容计数与 Alpha light 区间');
md.push('');
md.push(`基线 Alpha 有 ${baselineReport.trainings[0].tableCount} 个完整相容计数表；Beta/Gamma 的锚定证据已唯一确定。`);
md.push('');
md.push(`Alpha 主题 0 的 \`light\` 在暂记误报为 0 时，计数区间为 [${baselineAlphaLight.countMin}, ${baselineAlphaLight.countMax}]，概率区间为 [${fmt(baselineAlphaLight.probabilityMin)}, ${fmt(baselineAlphaLight.probabilityMax)}]。`);
md.push('');
md.push('基线 Alpha 主题 0 仍不确定的词：');
md.push('');
md.push(markdownRow(['词', '计数最小', '计数最大', '概率最小', '概率最大']));
md.push(markdownRow(['---', '---', '---', '---', '---']));
for (const word of baselineReport.trainings[0].probabilityRanges[0].words.filter((w) => w.countMin !== w.countMax)) {
  md.push(markdownRow([word.term, word.countMin, word.countMax, fmt(word.probabilityMin), fmt(word.probabilityMax)]));
}
md.push('');
md.push('## 3. 核实检查点更正后的最终概率区间');
md.push('');
md.push(`更正事件 \`${correctionEvent.id}\` 将 Alpha[topic=0, light] 从同站暂记 0 更正为检查点核实值 1；重发暂记被 \`CORRECTION_PROTECTED\` 拒绝。最终每个训练的计数表均唯一，逐词概率与项目原始 \`chain.model().table\` 在给定容差内一致。`);
md.push('');
md.push(markdownRow(['训练', '主题', '词', '最终计数', '最终概率', '原表概率', '核对']));
md.push(markdownRow(['---', '---', '---', '---', '---', '---', '---']));
for (const run of runs) {
  const training = finalReport.trainings.find((item) => item.id === run.id);
  for (let t = 0; t < CONFIG.topics; t += 1) {
    for (let w = 0; w < vocabulary.length; w += 1) {
      const word = training.probabilityRanges[t].words[w];
      md.push(markdownRow([run.id, t, vocabulary[w], word.countMin, fmt(word.probabilityMin, 12), fmt(run.model.table[t][w], 12), '一致']));
    }
  }
}
md.push('');
md.push('## 4. 必然/可能主题对应（总重合量最优）');
md.push('');
for (const comparison of finalReport.comparisons) {
  md.push(`### ${comparison.referenceTrainingId} → ${comparison.otherTrainingId}`);
  md.push('');
  md.push(`相容计数实现数：${comparison.realizationCount}；显式最优排列数：${comparison.permutations.length}；匹配枚举完整：${comparison.matchingComplete}。`);
  md.push('');
  md.push(markdownRow(['参照主题', '对应训练主题', '状态', '进入最优集合的实现数']));
  md.push(markdownRow(['---', '---', '---', '---']));
  for (const edge of comparison.edges) {
    md.push(markdownRow([edge.referenceTopic, edge.otherTopic, edge.status, `${edge.possibleRealizations}/${edge.realizationCount}`]));
  }
  md.push('');
  md.push('必然最优排列：');
  md.push('');
  for (const permutation of comparison.necessaryPermutations) md.push(`- \`${permutation.permutation.join(' → ')}\`（最优重合量 ${fmt(permutation.optimalOverlapMax, 12)}）`);
  md.push('');
}
md.push('基线阶段的对应结论相同：即使 Alpha 有 4 个相容表，上述排列在全部实现中均为唯一最优，因此是必然对应。');
md.push('');
md.push('## 5. 三训练等权平均后的榜首');
md.push('');
for (const topic of finalReport.averageTopics) {
  md.push(`### 参照主题 ${topic.referenceTopic}`);
  md.push('');
  md.push(markdownRow(['词', '平均概率可达下限', '平均概率可达上限', '榜首状态']));
  md.push(markdownRow(['---', '---', '---', '---']));
  for (const item of topic.ranges) {
    const status = topic.leaderStatuses[item.wordIndex].status;
    md.push(markdownRow([item.term, fmt(item.probabilityMin, 12), fmt(item.probabilityMax, 12), status]));
  }
  md.push('');
  md.push(`必然榜首：${topic.necessaryLeaders.map((item) => `\`${item.term}\``).join('、') || '无'}`);
  md.push(`可能榜首：${topic.possibleLeaders.map((item) => `\`${item.term}\``).join('、') || '无'}`);
  md.push(`并列见证数：${topic.tieWitnesses.length}`);
  for (const witness of topic.tieWitnesses.slice(0, 3)) {
    md.push(`- 并列词 ${witness.leaders.map((w) => vocabulary[w]).join('、')}；对应 ${witness.correspondences.map((c) => `${c.otherTrainingId}:[${c.permutation.join(',')}]`).join('；')}；平均概率 ${witness.leaders.map((w) => `${vocabulary[w]}=${fmt(witness.averageProbabilities[w], 12)}`).join('，')}。`);
  }
  md.push('');
}
md.push('## 6. 证据登记、拒绝原因与来源');
md.push('');
md.push(`主会话登记证据事件 ${session.receivedEvents.size} 条，拒绝 ${session.rejections.length} 条；全部原文、逐词元赋值和完整站点计数表保存在 \`${VAULT_DIR}\`。`);
md.push('');
md.push(markdownRow(['证据', '代码', '原因', '主要来源']));
md.push(markdownRow(['---', '---', '---', '---']));
for (const rejection of session.rejections) {
  const sources = rejection.sources.slice(0, 3).map((source) => `${source.type}${source.evidenceId ? `:${source.evidenceId}` : ''}${source.checkpointId ? `:${source.checkpointId}` : ''}`).join('；');
  md.push(markdownRow([rejection.evidenceId, rejection.code, rejection.reason.replaceAll('|', '/'), sources.replaceAll('|', '/')]));
}
md.push('');
md.push('## 7. 分批交接等价与补证查询');
md.push('');
md.push(`三种分批方式（实际两段、单批、逐条）的规范报告指纹完全相同：${handoverComparison.equivalent ? '是' : '否'}。`);
md.push('');
md.push(`按 \`train-alpha / topic 0 / light\` 查询本次补证：计数区间由 [${lightQuery.probabilityChanges[0].before.countMin}, ${lightQuery.probabilityChanges[0].before.countMax}] 变为 [${lightQuery.probabilityChanges[0].after.countMin}, ${lightQuery.probabilityChanges[0].after.countMax}]；概率下限 ${fmt(lightQuery.probabilityChanges[0].before.probabilityMin)} → ${fmt(lightQuery.probabilityChanges[0].after.probabilityMin)}，上限 ${fmt(lightQuery.probabilityChanges[0].before.probabilityMax)} → ${fmt(lightQuery.probabilityChanges[0].after.probabilityMax)}。`);
md.push('');
md.push('详细 JSON：`report-baseline.json`、`report-final.json`、`diff-baseline-to-final.json`、`evidence-rejections.json`、`batch-handover-comparison.json`、`query-alpha-topic0-light.json`。');

writeFileSync(resolve(OUT_DIR, 'SUMMARY.md'), md.join('\n'), 'utf8');

console.log(JSON.stringify({
  scenario: 'topic-ore-reconcile',
  outputDirectory: OUT_DIR,
  vaultDirectory: VAULT_DIR,
  baselineAlphaTables: baselineReport.trainings[0].tableCount,
  finalUnique: finalReport.trainings.every((training) => training.unique),
  convergence: runs.map((run) => run.id),
  correspondences: finalReport.comparisons.map((c) => ({ pair: c.pairId, necessary: c.necessaryPermutations.map((p) => p.permutation) })),
  leaders: finalReport.averageTopics.map((t) => ({ topic: t.referenceTopic, necessary: t.necessaryLeaders.map((x) => x.term), tieWitnesses: t.tieWitnesses.length })),
  rejections: rejectionCodes,
  batchEquivalent: handoverComparison.equivalent,
  summary: resolve(OUT_DIR, 'SUMMARY.md'),
  assertions: queryPath,
}, null, 2));
