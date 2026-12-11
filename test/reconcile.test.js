import test from 'node:test';
import assert from 'node:assert/strict';

import {
  reconcileTrainings,
  EvidenceReconciliationSession,
  compareBatchHandovers,
  queryReconciliationChange,
  checkUniqueConvergence,
  createTopicChain,
} from '../src/index.js';
import { compileCorpus } from '../src/text/corpus.js';
import { rebuildLedger } from '../src/counts/rebuild.js';

const TOL = { atol: 1e-12, rtol: 1e-12 };

function cell(id, trainingId, topic, wordIndex, count, extra = {}) {
  return {
    id,
    trainingId,
    siteId: extra.siteId ?? 'site-1',
    checkpointId: extra.checkpointId ?? `cp-${trainingId}`,
    topic,
    wordIndex,
    count,
    ...extra,
  };
}

function symmetricTwoTrainingInput(evidence = [], options = {}) {
  return {
    vocabulary: ['a', 'b'],
    referenceTrainingId: 'A',
    trainings: [
      { id: 'A', topics: 2, beta: 1, confirmed: { topicTotals: [2, 2], wordTotals: [2, 2] } },
      { id: 'B', topics: 2, beta: 1, confirmed: { topicTotals: [2, 2], wordTotals: [2, 2] } },
    ],
    evidence,
    ...options,
  };
}

test('enumerates all compatible tables and computes exact probability ranges', () => {
  const report = reconcileTrainings(symmetricTwoTrainingInput(), { generatedAt: 'fixed', tolerance: TOL });
  assert.equal(report.trainings[0].tableCount, 3);
  assert.equal(report.completeness.globalCountRealizations, 9); // 3 A tables x 3 B tables
  const row0 = report.trainings[0].probabilityRanges[0].words;
  assert.deepEqual(row0[0], {
    wordIndex: 0, term: 'a', countMin: 0, countMax: 2, probabilityMin: 0.25, probabilityMax: 0.75,
  });
  assert.deepEqual(row0[1], {
    wordIndex: 1, term: 'b', countMin: 0, countMax: 2, probabilityMin: 0.25, probabilityMax: 0.75,
  });
});

test('unique complete evidence converges to the supplied original table', () => {
  const evidence = [];
  for (const trainingId of ['A', 'B']) {
    for (let t = 0; t < 2; t += 1) for (let w = 0; w < 2; w += 1) {
      evidence.push(cell(`e-${trainingId}-${t}-${w}`, trainingId, t, w, 1));
    }
  }
  const original = [[0.5, 0.5], [0.5, 0.5]];
  const report = reconcileTrainings(symmetricTwoTrainingInput(evidence, {
    trainings: symmetricTwoTrainingInput().trainings.map((t) => ({ ...t, originalTable: original })),
  }), { generatedAt: 'fixed', tolerance: TOL });
  assert.equal(report.trainings[0].unique, true);
  checkUniqueConvergence(report, 'A', original, TOL);
  assert.equal(report.trainings[0].convergence.matched, true);
});

test('reports all optimal correspondences, averaged reachable ranges and tie witnesses', () => {
  // A is uncertain k=0,1,2. B is uniquely uniform. Every A realization has
  // both permutations optimal because B's two rows are identical.
  const evidence = [
    ...[0, 1].flatMap((t) => [0, 1].map((w) => cell(`b-${t}-${w}`, 'B', t, w, 1))),
  ];
  const report = reconcileTrainings(symmetricTwoTrainingInput(evidence), { generatedAt: 'fixed', tolerance: TOL });
  const comparison = report.comparisons[0];
  assert.equal(comparison.realizationCount, 3);
  assert.equal(comparison.permutations.length, 2);
  assert.ok(comparison.necessaryPermutations.length === 2);
  assert.deepEqual(comparison.edges.map((e) => e.status), ['possible', 'possible', 'possible', 'possible']);

  const avg0 = report.averageTopics[0];
  assert.ok(Math.abs(avg0.ranges[0].probabilityMin - 0.375) < 1e-12);
  assert.ok(Math.abs(avg0.ranges[0].probabilityMax - 0.625) < 1e-12);
  assert.ok(Math.abs(avg0.ranges[1].probabilityMin - 0.375) < 1e-12);
  assert.ok(Math.abs(avg0.ranges[1].probabilityMax - 0.625) < 1e-12);
  assert.deepEqual(avg0.necessaryLeaders.map((x) => x.wordIndex), []);
  assert.deepEqual(avg0.possibleLeaders.map((x) => x.wordIndex), [0, 1]);
  assert.equal(avg0.tieWitnesses.length, 2);
  const witness = avg0.tieWitnesses[0];
  assert.deepEqual(witness.leaders, [0, 1]);
  assert.equal(witness.countsByTraining.length, 2);
  assert.equal(witness.correspondences.length, 1);
  assert.deepEqual(witness.averageProbabilities.map((p) => Number(p.toFixed(12))), [0.5, 0.5]);
  const tiedWordsAcrossWitnesses = new Set(avg0.tieWitnesses.map((w) => w.correspondences[0].permutation.join(',')));
  assert.deepEqual([...tiedWordsAcrossWitnesses].sort(), ['0,1', '1,0']);
});

test('registry validates references and conflicts and protects verified corrections', () => {
  const input = symmetricTwoTrainingInput([], {
    checkpoints: [
      { id: 'cp-A1', trainingId: 'A', siteId: 'site-1', status: 'ended', iteration: 10 },
      { id: 'cp-A-verified', trainingId: 'A', siteId: 'site-1', status: 'verified-end', iteration: 20 },
      { id: 'cp-B1', trainingId: 'B', siteId: 'site-east', status: 'ended', iteration: 10 },
    ],
  });
  const session = new EvidenceReconciliationSession(input, { generatedAt: 'fixed', tolerance: TOL });

  const first = session.ingest([
    cell('p1', 'A', 0, 0, 0, { checkpointId: 'cp-A1', kind: 'provisional-count', evidenceGrade: 'provisional' }),
  ], { batchId: 'b1' });
  assert.equal(first.batch.rejected.length, 0);
  assert.equal(session.getReport().trainings[0].probabilityRanges[0].words[0].countMin, 0);

  const correction = session.ingest([
    cell('c1', 'A', 0, 0, 2, { checkpointId: 'cp-A-verified', kind: 'verified-count', evidenceGrade: 'verified' }),
  ], { batchId: 'b2' });
  assert.equal(correction.batch.corrected.length, 1);
  assert.equal(correction.batch.rejected.length, 0);
  assert.equal(session.effective.get('A\u00000\u00000').count, 2);
  assert.equal(session.receivedEvents.get('p1').status, 'superseded-by-verified-checkpoint');

  const badBatch = session.ingest([
    cell('resend1', 'A', 0, 0, 0, { checkpointId: 'cp-A1', kind: 'provisional-count', evidenceGrade: 'provisional' }),
    cell('wrong-training', 'X', 0, 0, 1, { checkpointId: 'cp-A1' }),
    cell('wrong-checkpoint', 'A', 0, 1, 1, { checkpointId: 'cp-B1', siteId: 'site-east' }),
    cell('too-large', 'A', 1, 0, 9, { checkpointId: 'cp-A1' }),
    cell('row-conflict', 'A', 0, 1, 1, { checkpointId: 'cp-A1' }),
  ], { batchId: 'b3' });

  const codes = badBatch.batch.rejected.map((r) => r.code);
  assert.ok(codes.includes('CORRECTION_PROTECTED'), codes.join(','));
  assert.ok(codes.includes('UNKNOWN_TRAINING'), codes.join(','));
  assert.ok(codes.includes('CHECKPOINT_TRAINING_MISMATCH'), codes.join(','));
  assert.ok(codes.includes('COUNT_EXCEEDS_TOPIC_TOTAL'), codes.join(','));
  assert.ok(codes.includes('FIXED_ROW_CONFLICT') || codes.includes('INFEASIBLE_EVIDENCE'), codes.join(','));
  for (const rejection of badBatch.batch.rejected) {
    assert.ok(rejection.reason.length > 0);
    assert.ok(Array.isArray(rejection.sources) && rejection.sources.length > 0);
  }
  // The invalid batch does not replace the corrected effective evidence.
  assert.equal(session.effective.get('A\u00000\u00000').count, 2);
  assert.equal(session.lastReport.evidenceFingerprint, correction.report.evidenceFingerprint);
  assert.equal(badBatch.batch.reportStatus, 'published');
});

test('different batch partitions of the same evidence produce equivalent reports', () => {
  const events = [
    cell('p1', 'A', 0, 0, 0, { checkpointId: 'cp-A1', kind: 'provisional-count', evidenceGrade: 'provisional' }),
    cell('c1', 'A', 0, 0, 2, { checkpointId: 'cp-A-verified', kind: 'verified-count', evidenceGrade: 'verified' }),
    cell('resend1', 'A', 0, 0, 0, { checkpointId: 'cp-A1', kind: 'provisional-count', evidenceGrade: 'provisional' }),
    cell('p-b', 'B', 0, 0, 1, { checkpointId: 'cp-B1', siteId: 'site-east', kind: 'provisional-count', evidenceGrade: 'provisional' }),
  ];
  const baseInput = symmetricTwoTrainingInput([], {
    checkpoints: [
      { id: 'cp-A1', trainingId: 'A', siteId: 'site-1', status: 'ended' },
      { id: 'cp-A-verified', trainingId: 'A', siteId: 'site-1', status: 'verified-end' },
      { id: 'cp-B1', trainingId: 'B', siteId: 'site-east', status: 'ended' },
    ],
  });
  const comparison = compareBatchHandovers(baseInput, [
    { id: 'chunked-2-2', batches: [{ id: 'x1', events: events.slice(0, 2) }, { id: 'x2', events: events.slice(2) }] },
    { id: 'one-batch', batches: [{ id: 'all', events }] },
    { id: 'one-by-one', batches: events.map((event, i) => ({ id: `e${i}`, events: [event] })) },
  ], { generatedAt: 'fixed', tolerance: TOL });
  assert.equal(comparison.equivalent, true, JSON.stringify(comparison.reportFingerprints));
  assert.deepEqual(comparison.effectiveEvidenceHashes[0], comparison.effectiveEvidenceHashes[1]);
  assert.deepEqual(comparison.effectiveEvidenceHashes[1], comparison.effectiveEvidenceHashes[2]);
  assert.equal(comparison.handovers[0].rejectionCount, 1); // protected resend
});

test('supplement diff is queryable by training, topic and word', () => {
  const input = symmetricTwoTrainingInput([], {
    checkpoints: [{ id: 'cp-A1', trainingId: 'A', siteId: 'site-1', status: 'ended' }],
  });
  const session = new EvidenceReconciliationSession(input, { generatedAt: 'fixed', tolerance: TOL });
  const before = session.getReport();
  const supplement = session.applySupplement([
    cell('add-a00', 'A', 0, 0, 1, { checkpointId: 'cp-A1', kind: 'station-count' }),
  ], { batchId: 'supplement' });
  assert.equal(supplement.batch.rejected.length, 0);
  const change = session.queryChange({ trainingId: 'A', topic: 0, wordIndex: 0 });
  assert.equal(change.probabilityChanges.length, 1);
  assert.equal(change.probabilityChanges[0].trainingId, 'A');
  assert.deepEqual(change.probabilityChanges[0].before, {
    countMin: 0, countMax: 2, probabilityMin: 0.25, probabilityMax: 0.75,
  });
  assert.deepEqual(change.probabilityChanges[0].after, {
    countMin: 1, countMax: 1, probabilityMin: 0.5, probabilityMax: 0.5,
  });
  const wordQuery = queryReconciliationChange(supplement.diff, { trainingId: 'A', topic: 0, word: 'a' }, input.vocabulary);
  assert.equal(wordQuery.probabilityChanges.length, 1);
  assert.ok(before && session.lastReport);
});

test('unique reconciliation reproduces a real Topic Ore trained table', () => {
  const documents = [
    { id: 'sky1', text: 'ดาว star orbit star light orbit' },
    { id: 'sky2', text: 'orbit satellite satellite star light' },
    { id: 'soil1', text: 'root soil root seed leaf seed' },
    { id: 'soil2', text: 'leaf seed soil soil root' },
  ];
  const options = { topics: 2, minOccurrences: 2 };
  const chain = createTopicChain(documents, options, { seed: 19 });
  chain.sweep(20);
  const model = chain.model();
  const corpus = compileCorpus(documents, options.minOccurrences);
  const ledger = rebuildLedger(corpus, chain.checkpoint().assignments, options.topics);
  const topicTotals = chain.audit().totals;
  const wordTotals = model.tokens.map((_, w) => [...ledger.byWord[w].values()].reduce((sum, count) => sum + count, 0));
  const countsByTopic = Array.from({ length: options.topics }, (_, t) =>
    model.tokens.map((_, w) => ledger.byWord[w].get(t) ?? 0));

  const evidence = [];
  for (let t = 0; t < options.topics; t += 1) {
    for (let w = 0; w < model.tokens.length; w += 1) {
      evidence.push(cell(`real-A-${t}-${w}`, 'real-A', t, w, countsByTopic[t][w], {
        siteId: 'local-audit', checkpointId: 'cp-real-A',
      }));
      evidence.push(cell(`real-B-${t}-${w}`, 'real-B', t, w, countsByTopic[t][w], {
        siteId: 'local-audit', checkpointId: 'cp-real-B',
      }));
    }
  }
  const report = reconcileTrainings({
    vocabulary: model.tokens,
    referenceTrainingId: 'real-A',
    trainings: [
      { id: 'real-A', topics: 2, beta: model.beta, confirmed: { topicTotals, wordTotals }, originalTable: model.table },
      { id: 'real-B', topics: 2, beta: model.beta, confirmed: { topicTotals, wordTotals } },
    ],
    evidence,
  }, { tolerance: TOL, generatedAt: 'fixed' });
  assert.equal(report.trainings[0].unique, true);
  checkUniqueConvergence(report, 'real-A', model.table, TOL);
});
