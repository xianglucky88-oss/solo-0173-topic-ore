import { ReconciliationError, hashCanonical } from './util.js';

function trainingMap(report) {
  return new Map((report?.trainings ?? []).map((training) => [training.id, training]));
}

function probabilityIndex(report) {
  const index = new Map();
  for (const training of report?.trainings ?? []) {
    for (const item of training.flatProbabilityRanges ?? []) {
      index.set(`${training.id}\u0000${item.topic}\u0000${item.wordIndex}`, item);
    }
  }
  return index;
}

function pairIndex(report) {
  return new Map((report?.comparisons ?? []).map((pair) => [pair.pairId, pair]));
}

function averageIndex(report) {
  return new Map((report?.averageTopics ?? []).map((topic) => [topic.referenceTopic, topic]));
}

function sameNumber(a, b, tolerance = 1e-12) {
  return Math.abs(a - b) <= tolerance + 1e-12 * Math.max(1, Math.abs(a), Math.abs(b));
}

/**
 * Compare two published reports.  The previous report should be the report
 * before a supplementary batch and the current report after admitting it.
 * The returned structure is intentionally flat enough for CLI/API queries.
 */
export function diffReports(before, after) {
  if (!before || !after) throw new ReconciliationError('MISSING_REPORT_FOR_DIFF', 'Both previous and current reports are required');
  const beforeProbabilities = probabilityIndex(before);
  const afterProbabilities = probabilityIndex(after);
  const probabilityChanges = [];
  const keys = new Set([...beforeProbabilities.keys(), ...afterProbabilities.keys()]);

  for (const key of keys) {
    const b = beforeProbabilities.get(key);
    const a = afterProbabilities.get(key);
    if (!b || !a) {
      probabilityChanges.push({
        key,
        status: a ? 'added-cell' : 'removed-cell',
        before: b ? rangeSnapshot(b) : null,
        after: a ? rangeSnapshot(a) : null,
      });
      continue;
    }
    const countChanged = b.countMin !== a.countMin || b.countMax !== a.countMax;
    const probabilityChanged = !sameNumber(b.probabilityMin, a.probabilityMin) || !sameNumber(b.probabilityMax, a.probabilityMax);
    if (countChanged || probabilityChanged) {
      probabilityChanges.push({
        key,
        trainingId: a.trainingId,
        topic: a.topic,
        wordIndex: a.wordIndex,
        term: a.term,
        before: rangeSnapshot(b),
        after: rangeSnapshot(a),
        probabilityMinDelta: a.probabilityMin - b.probabilityMin,
        probabilityMaxDelta: a.probabilityMax - b.probabilityMax,
        countMinDelta: a.countMin - b.countMin,
        countMaxDelta: a.countMax - b.countMax,
        rangeWidthBefore: b.probabilityMax - b.probabilityMin,
        rangeWidthAfter: a.probabilityMax - a.probabilityMin,
      });
    }
  }

  const beforePairs = pairIndex(before);
  const afterPairs = pairIndex(after);
  const correspondenceChanges = [];
  for (const pairId of new Set([...beforePairs.keys(), ...afterPairs.keys()])) {
    const bPair = beforePairs.get(pairId);
    const aPair = afterPairs.get(pairId);
    if (!bPair || !aPair) {
      correspondenceChanges.push({ pairId, status: aPair ? 'added-comparison' : 'removed-comparison' });
      continue;
    }

    const edgeBefore = new Map(bPair.edges.map((edge) => [`${edge.referenceTopic}:${edge.otherTopic}`, edge]));
    const edgeAfter = new Map(aPair.edges.map((edge) => [`${edge.referenceTopic}:${edge.otherTopic}`, edge]));
    const edgeChanges = [];
    for (const edgeKey of new Set([...edgeBefore.keys(), ...edgeAfter.keys()])) {
      const bEdge = edgeBefore.get(edgeKey);
      const aEdge = edgeAfter.get(edgeKey);
      if (!bEdge || !aEdge || bEdge.status !== aEdge.status) {
        edgeChanges.push({
          referenceTopic: aEdge?.referenceTopic ?? bEdge?.referenceTopic,
          otherTopic: aEdge?.otherTopic ?? bEdge?.otherTopic,
          beforeStatus: bEdge?.status ?? null,
          afterStatus: aEdge?.status ?? null,
        });
      }
    }

    const permBefore = new Map(bPair.permutations.map((p) => [permutationKey(p.permutation), p]));
    const permAfter = new Map(aPair.permutations.map((p) => [permutationKey(p.permutation), p]));
    const permutationChanges = [];
    for (const key of new Set([...permBefore.keys(), ...permAfter.keys()])) {
      const bPerm = permBefore.get(key);
      const aPerm = permAfter.get(key);
      if (!bPerm) permutationChanges.push({ permutation: aPerm.permutation, change: 'added-possible', afterStatus: aPerm.status });
      else if (!aPerm) permutationChanges.push({ permutation: bPerm.permutation, change: 'removed', beforeStatus: bPerm.status });
      else if (bPerm.status !== aPerm.status) {
        permutationChanges.push({ permutation: aPerm.permutation, change: 'status-changed', beforeStatus: bPerm.status, afterStatus: aPerm.status });
      } else if (bPerm.occurrenceRealizations !== aPerm.occurrenceRealizations) {
        permutationChanges.push({ permutation: aPerm.permutation, change: 'realization-count-changed', beforeOccurrences: bPerm.occurrenceRealizations, afterOccurrences: aPerm.occurrenceRealizations });
      }
    }

    if (edgeChanges.length || permutationChanges.length ||
        bPair.overlapRange.min !== aPair.overlapRange.min || bPair.overlapRange.max !== aPair.overlapRange.max) {
      correspondenceChanges.push({
        pairId,
        referenceTrainingId: aPair.referenceTrainingId,
        otherTrainingId: aPair.otherTrainingId,
        overlapRangeBefore: bPair.overlapRange,
        overlapRangeAfter: aPair.overlapRange,
        edgeChanges,
        permutationChanges,
        beforeNecessaryPermutations: bPair.necessaryPermutations.map((p) => p.permutation),
        afterNecessaryPermutations: aPair.necessaryPermutations.map((p) => p.permutation),
      });
    }
  }

  const beforeAverages = averageIndex(before);
  const afterAverages = averageIndex(after);
  const leaderChanges = [];
  for (const topic of new Set([...beforeAverages.keys(), ...afterAverages.keys()])) {
    const bAvg = beforeAverages.get(topic);
    const aAvg = afterAverages.get(topic);
    if (!bAvg || !aAvg) continue;
    const bStatus = new Map(bAvg.leaderStatuses.map((item) => [item.wordIndex, item.status]));
    const aStatus = new Map(aAvg.leaderStatuses.map((item) => [item.wordIndex, item.status]));
    const statusChanges = [];
    for (const [wordIndex, afterStatus] of aStatus) {
      const beforeStatus = bStatus.get(wordIndex) ?? 'impossible';
      if (beforeStatus !== afterStatus) {
        statusChanges.push({ wordIndex, term: aAvg.leaderStatuses[wordIndex]?.term, beforeStatus, afterStatus });
      }
    }
    const beforeNecessary = bAvg.necessaryLeaders.map((item) => item.wordIndex);
    const afterNecessary = aAvg.necessaryLeaders.map((item) => item.wordIndex);
    const beforePossible = bAvg.possibleLeaders.map((item) => item.wordIndex);
    const afterPossible = aAvg.possibleLeaders.map((item) => item.wordIndex);
    const beforeTieKeys = new Set(bAvg.tieWitnesses.map((witness) => hashCanonical(witness)));
    const afterTieKeys = new Set(aAvg.tieWitnesses.map((witness) => hashCanonical(witness)));
    const addedTieWitnesses = aAvg.tieWitnesses.filter((witness) => !beforeTieKeys.has(hashCanonical(witness)));
    const removedTieWitnesses = bAvg.tieWitnesses.filter((witness) => !afterTieKeys.has(hashCanonical(witness)));
    if (statusChanges.length || setDifference(beforeNecessary, afterNecessary).length || setDifference(afterNecessary, beforeNecessary).length ||
        setDifference(beforePossible, afterPossible).length || setDifference(afterPossible, beforePossible).length ||
        bAvg.tieWitnesses.length !== aAvg.tieWitnesses.length || addedTieWitnesses.length || removedTieWitnesses.length) {
      leaderChanges.push({
        referenceTopic: topic,
        statusChanges,
        necessaryLeadersBefore: beforeNecessary.map((w) => ({ wordIndex: w, term: before.vocabulary[w] })),
        necessaryLeadersAfter: afterNecessary.map((w) => ({ wordIndex: w, term: after.vocabulary[w] })),
        possibleLeadersBefore: beforePossible.map((w) => ({ wordIndex: w, term: before.vocabulary[w] })),
        possibleLeadersAfter: afterPossible.map((w) => ({ wordIndex: w, term: after.vocabulary[w] })),
        tieWitnessCountBefore: bAvg.tieWitnesses.length,
        tieWitnessCountAfter: aAvg.tieWitnesses.length,
        addedTieWitnesses,
        removedTieWitnesses,
      });
    }
  }

  return Object.freeze({
    schema: 'topic-ore-reconciliation-diff/v1',
    referenceTrainingId: before.referenceTrainingId ?? after.referenceTrainingId ?? null,
    beforeEvidenceHash: before.evidenceFingerprint ?? null,
    afterEvidenceHash: after.evidenceFingerprint ?? null,
    probabilityChanges: Object.freeze(probabilityChanges),
    correspondenceChanges: Object.freeze(correspondenceChanges),
    leaderChanges: Object.freeze(leaderChanges),
  });
}

function rangeSnapshot(item) {
  return {
    countMin: item.countMin,
    countMax: item.countMax,
    probabilityMin: item.probabilityMin,
    probabilityMax: item.probabilityMax,
  };
}

function permutationKey(permutation) {
  return `[${permutation.join(',')}]`;
}

function setDifference(a, b) {
  const bSet = new Set(b);
  return a.filter((value) => !bSet.has(value));
}

/**
 * Query the change record by training, reference topic and shared word.
 * Probability changes are filtered to the exact coordinate.  Correspondence and
 * leader changes are topic-level reports (matching/averaging is not a single
 * word coordinate), while `wordLeaderChange` isolates the queried word's
 * leader-status transition.
 */
export function queryReconciliationChange(diff, query = {}, vocabulary = null) {
  if (!diff) throw new ReconciliationError('MISSING_DIFF', 'A report diff is required');
  let wordIndex = query.wordIndex;
  if (!Number.isInteger(wordIndex) && query.word !== undefined) {
    const terms = vocabulary ?? [];
    wordIndex = terms.indexOf(query.word);
    if (wordIndex < 0) throw new ReconciliationError('UNKNOWN_WORD', `Word ${query.word} is not in vocabulary`);
  }
  const hasTopic = Number.isInteger(query.topic);
  const hasTraining = query.trainingId !== undefined && query.trainingId !== null;

  const probabilityChanges = diff.probabilityChanges.filter((change) => {
    if (hasTraining && change.trainingId !== query.trainingId) return false;
    if (hasTopic && change.topic !== query.topic) return false;
    if (Number.isInteger(wordIndex) && change.wordIndex !== wordIndex) return false;
    return true;
  });

  const correspondenceChanges = diff.correspondenceChanges.filter((change) => {
    if (hasTraining && change.referenceTrainingId !== query.trainingId && change.otherTrainingId !== query.trainingId) return false;
    if (!hasTopic) return true;
    const edgeTouchesTopic = change.edgeChanges?.some((edge) => edge.referenceTopic === query.topic);
    const permutationLevelChange = (change.permutationChanges?.length ?? 0) > 0;
    const overlapChanged = change.overlapRangeBefore?.min !== change.overlapRangeAfter?.min ||
      change.overlapRangeBefore?.max !== change.overlapRangeAfter?.max;
    return edgeTouchesTopic || permutationLevelChange || overlapChanged;
  });

  const topicLeaderChanges = diff.leaderChanges.filter((change) => {
    if (hasTopic && change.referenceTopic !== query.topic) return false;
    if (hasTraining && diff.referenceTrainingId && diff.referenceTrainingId !== query.trainingId) return false;
    return true;
  });

  const wordLeaderChange = Number.isInteger(wordIndex)
    ? topicLeaderChanges.map((change) => ({
        referenceTopic: change.referenceTopic,
        wordIndex,
        term: vocabulary?.[wordIndex] ?? change.statusChanges?.find((item) => item.wordIndex === wordIndex)?.term ?? null,
        statusChange: change.statusChanges?.find((item) => item.wordIndex === wordIndex) ?? null,
        beforeStatus: change.necessaryLeadersBefore?.some((item) => item.wordIndex === wordIndex)
          ? 'necessary'
          : change.possibleLeadersBefore?.some((item) => item.wordIndex === wordIndex)
            ? 'possible'
            : 'impossible',
        afterStatus: change.necessaryLeadersAfter?.some((item) => item.wordIndex === wordIndex)
          ? 'necessary'
          : change.possibleLeadersAfter?.some((item) => item.wordIndex === wordIndex)
            ? 'possible'
            : 'impossible',
      }))
    : [];

  return Object.freeze({
    query: { ...query, wordIndex: Number.isInteger(wordIndex) ? wordIndex : null },
    probabilityChanges: Object.freeze(probabilityChanges),
    correspondenceChanges: Object.freeze(correspondenceChanges),
    leaderChanges: Object.freeze(topicLeaderChanges),
    wordLeaderChange: Object.freeze(wordLeaderChange),
  });
}
