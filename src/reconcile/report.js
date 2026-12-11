import { normalizeCountProblem, enumerateTables } from './transport.js';
import { posteriorTable, trainingBeta, probabilityBounds, assertTableMatchesOriginal } from './smoothing.js';
import {
  optimalCorrespondences,
  permutationKey,
} from './matching.js';
import { ReconciliationError, resolveTolerance, withinTolerance, hashCanonical, deepFreeze } from './util.js';

export const REPORT_SCHEMA = 'topic-ore-reconciliation/v1';

export function normalizeVocabulary(vocabulary) {
  if (!Array.isArray(vocabulary) || vocabulary.length < 1) {
    throw new ReconciliationError('INVALID_VOCABULARY', 'A shared non-empty vocabulary is required');
  }
  const terms = vocabulary.map((term) => {
    if (typeof term !== 'string' || term.length === 0) {
      throw new ReconciliationError('INVALID_VOCABULARY', 'Vocabulary terms must be non-empty strings');
    }
    return term;
  });
  if (new Set(terms).size !== terms.length) {
    throw new ReconciliationError('DUPLICATE_VOCABULARY', 'Shared vocabulary contains duplicate terms');
  }
  return terms;
}

export function normalizeTraining(raw, index, vocabularySize, sharedTopics = null) {
  if (!raw || typeof raw.id !== 'string' || !raw.id) {
    throw new ReconciliationError('INVALID_TRAINING', `Training at index ${index} needs a string id`);
  }
  const topics = raw.topics ?? sharedTopics;
  if (!Number.isInteger(topics) || topics < 1) {
    throw new ReconciliationError('INVALID_TOPICS', `Training ${raw.id} has invalid topic count`);
  }
  const confirmed = raw.confirmed ?? raw.audit ?? {};
  if (!Array.isArray(confirmed.topicTotals) || !Array.isArray(confirmed.wordTotals)) {
    throw new ReconciliationError('MISSING_CONFIRMED_TOTALS', `Training ${raw.id} needs confirmed topicTotals and wordTotals`, { trainingId: raw.id });
  }
  if (confirmed.wordTotals.length !== vocabularySize) {
    throw new ReconciliationError('VOCABULARY_MISMATCH',
      `Training ${raw.id} word totals length ${confirmed.wordTotals.length} != shared vocabulary ${vocabularySize}`,
      { trainingId: raw.id });
  }
  const beta = trainingBeta(raw);
  return Object.freeze({
    id: raw.id,
    index,
    topics,
    beta,
    confirmed: Object.freeze({
      topicTotals: [...confirmed.topicTotals],
      wordTotals: [...confirmed.wordTotals],
      source: confirmed.source ?? raw.confirmedSource ?? null,
    }),
    checkpoints: Array.isArray(raw.checkpoints) ? raw.checkpoints.map((cp) => ({ ...cp })) : [],
    originalTable: raw.originalTable ?? raw.model?.table ?? null,
    metadata: raw.metadata ?? null,
  });
}

export function normalizeEvidenceCell(cell, vocabulary) {
  if (!cell || typeof cell !== 'object') throw new ReconciliationError('INVALID_EVIDENCE', 'Evidence cell must be an object');
  const trainingId = cell.trainingId;
  if (typeof trainingId !== 'string' || !trainingId) {
    throw new ReconciliationError('INVALID_EVIDENCE_TRAINING', 'Evidence requires trainingId', { evidenceId: cell.id });
  }
  let wordIndex = cell.wordIndex;
  if (!Number.isInteger(wordIndex)) {
    const term = cell.word ?? cell.term;
    wordIndex = vocabulary.indexOf(term);
    if (wordIndex < 0) {
      throw new ReconciliationError('UNKNOWN_WORD', `Evidence word ${String(term)} is not in the shared vocabulary`, { evidenceId: cell.id, word: term });
    }
  }
  if (!Number.isInteger(cell.topic) || cell.topic < 0) {
    throw new ReconciliationError('INVALID_EVIDENCE_TOPIC', 'Evidence topic must be a non-negative integer', { evidenceId: cell.id, topic: cell.topic });
  }
  if (!Number.isSafeInteger(cell.count) || cell.count < 0) {
    throw new ReconciliationError('INVALID_EVIDENCE_COUNT', 'Evidence count must be a non-negative safe integer', { evidenceId: cell.id, count: cell.count });
  }
  return Object.freeze({
    id: cell.id ?? null,
    trainingId,
    siteId: cell.siteId ?? null,
    checkpointId: cell.checkpointId ?? null,
    topic: cell.topic,
    wordIndex,
    count: cell.count,
    authority: cell.authority ?? cell.kind ?? 'reported-count',
    status: cell.status ?? null,
    batchId: cell.batchId ?? null,
    sequence: Number.isInteger(cell.sequence) ? cell.sequence : null,
    sources: Array.isArray(cell.sources) ? [...cell.sources] : (cell.source ? [cell.source] : []),
    receivedAt: cell.receivedAt ?? null,
  });
}

function fixedMatrixFromEvidence(training, cells, vocabularySize) {
  const matrix = Array.from({ length: training.topics }, () => new Array(vocabularySize).fill(null));
  for (const cell of cells) {
    if (cell.trainingId !== training.id) continue;
    if (cell.topic >= training.topics) {
      throw new ReconciliationError('EVIDENCE_TOPIC_OUT_OF_RANGE',
        `Evidence ${cell.id ?? ''} references topic ${cell.topic} in training ${training.id} with ${training.topics} topics`,
        { trainingId: training.id, topic: cell.topic });
    }
    const previous = matrix[cell.topic][cell.wordIndex];
    if (previous !== null && previous !== cell.count) {
      throw new ReconciliationError('CONFLICTING_EVIDENCE_CONSTRAINTS',
        `Multiple admitted constraints fix ${training.id}[${cell.topic},${cell.wordIndex}] to different counts`,
        { key: `${training.id}:${cell.topic}:${cell.wordIndex}`, previous, incoming: cell.count, evidenceIds: [cell.id] });
    }
    matrix[cell.topic][cell.wordIndex] = cell.count;
  }
  return matrix;
}

function firstWitnessForBounds(table, minCount, maxCount, minSeen, maxSeen) {
  // Called after a table is known to set a new bound; returns a compact witness.
  return { counts: table.map((row) => [...row]) };
}

export function analyzeTraining(training, evidenceCells, vocabulary, options = {}) {
  const V = vocabulary.length;
  const cells = (evidenceCells ?? []).map((cell) => normalizeEvidenceCell(cell, vocabulary));
  const fixedMatrix = fixedMatrixFromEvidence(training, cells, V);
  const problem = normalizeCountProblem({
    topics: training.topics,
    vocabularySize: V,
    topicTotals: training.confirmed.topicTotals,
    wordTotals: training.confirmed.wordTotals,
    fixedMatrix,
  });

  const maxTables = options.maxTablesPerTraining ?? Number.MAX_SAFE_INTEGER;
  const tables = [];
  const minCount = Array.from({ length: training.topics }, () => new Array(V).fill(Number.MAX_SAFE_INTEGER));
  const maxCount = Array.from({ length: training.topics }, () => new Array(V).fill(-1));
  const minWitness = Array.from({ length: training.topics }, () => new Array(V).fill(null));
  const maxWitness = Array.from({ length: training.topics }, () => new Array(V).fill(null));
  let enumeration = { count: 0, truncated: false };

  enumeration = enumerateTables(problem, {
    limit: maxTables,
    onTable: (counts) => {
      const probabilities = posteriorTable(counts, training.confirmed.topicTotals, training.beta, V);
      tables.push({ counts, probabilities });
      for (let t = 0; t < training.topics; t += 1) {
        for (let w = 0; w < V; w += 1) {
          const value = counts[t][w];
          if (value < minCount[t][w]) {
            minCount[t][w] = value;
            minWitness[t][w] = firstWitnessForBounds(counts);
          }
          if (value > maxCount[t][w]) {
            maxCount[t][w] = value;
            maxWitness[t][w] = firstWitnessForBounds(counts);
          }
        }
      }
      return true;
    },
  });

  if (tables.length === 0) {
    throw new ReconciliationError('NO_FEASIBLE_COUNTS', `Training ${training.id} has no compatible integer count table`);
  }

  const ranges = [];
  const topicRanges = [];
  for (let t = 0; t < training.topics; t += 1) {
    const words = [];
    for (let w = 0; w < V; w += 1) {
      const bounds = probabilityBounds(minCount[t][w], maxCount[t][w], training.confirmed.topicTotals[t], training.beta, V);
      const item = {
        trainingId: training.id,
        topic: t,
        topicLabel: `topic-${t}`,
        wordIndex: w,
        term: vocabulary[w],
        countMin: minCount[t][w],
        countMax: maxCount[t][w],
        probabilityMin: bounds.min,
        probabilityMax: bounds.max,
        minCountWitness: minWitness[t][w],
        maxCountWitness: maxWitness[t][w],
      };
      ranges.push(item);
      words.push({
        wordIndex: w,
        term: vocabulary[w],
        countMin: item.countMin,
        countMax: item.countMax,
        probabilityMin: item.probabilityMin,
        probabilityMax: item.probabilityMax,
      });
    }
    topicRanges.push({ topic: t, topicLabel: `topic-${t}`, topicTotal: training.confirmed.topicTotals[t], words });
  }

  let convergence = null;
  if (training.originalTable && options.checkConvergence !== false) {
    const uniqueTable = tables.length === 1 ? tables[0].probabilities : null;
    if (uniqueTable) {
      convergence = assertTableMatchesOriginal(uniqueTable, training.originalTable, resolveTolerance(options));
    }
  }

  return Object.freeze({
    id: training.id,
    topics: training.topics,
    beta: training.beta,
    vocabulary: [...vocabulary],
    confirmed: training.confirmed,
    evidence: cells.map((cell) => ({ ...cell })),
    problem,
    tables,
    tableCount: enumeration.count,
    exhaustive: !enumeration.truncated,
    truncated: enumeration.truncated,
    unique: tables.length === 1 && !enumeration.truncated,
    minCount,
    maxCount,
    ranges: Object.freeze(ranges),
    topicRanges: Object.freeze(topicRanges),
    convergence,
  });
}

function addWitness(list, witness, limit) {
  if (list.length >= limit) return;
  const key = hashCanonical(witness);
  if (list.some((item) => item._fingerprint === key)) return;
  list.push({ ...witness, _fingerprint: key });
}

function buildPairAnalysis(reference, other, options) {
  const tolerance = resolveTolerance(options);
  const maxWitnesses = options.maxWitnesses ?? 8;
  const grid = reference.tables.map((referenceTable, referenceTableIndex) =>
    other.tables.map((otherTable, otherTableIndex) =>
      optimalCorrespondences(referenceTable.probabilities, otherTable.probabilities, options)));

  const realizationCount = reference.tables.length * other.tables.length;
  const permutationInfo = new Map();
  const edgePossibleRealizations = Array.from({ length: reference.topics }, () => new Array(other.topics).fill(0));
  const edgeForcedRealizations = Array.from({ length: reference.topics }, () => new Array(other.topics).fill(0));
  let matchingComplete = reference.exhaustive && other.exhaustive;

  for (let ri = 0; ri < reference.tables.length; ri += 1) {
    for (let oi = 0; oi < other.tables.length; oi += 1) {
      const match = grid[ri][oi];
      if (!match.complete) matchingComplete = false;
      for (let r = 0; r < reference.topics; r += 1) {
        for (const q of match.optimalEdges[r]) edgePossibleRealizations[r][q] += 1;
        for (const q of match.forcedEdges[r]) edgeForcedRealizations[r][q] += 1;
      }
      for (const candidate of match.permutations) {
        const key = permutationKey(candidate.permutation);
        let info = permutationInfo.get(key);
        if (!info) {
          info = {
            permutation: [...candidate.permutation],
            occurrenceRealizations: 0,
            overlapMin: Infinity,
            overlapMax: -Infinity,
            witnesses: [],
          };
          permutationInfo.set(key, info);
        }
        info.occurrenceRealizations += 1;
        info.overlapMin = Math.min(info.overlapMin, match.optimalValue);
        info.overlapMax = Math.max(info.overlapMax, match.optimalValue);
        addWitness(info.witnesses, {
          referenceTrainingId: reference.id,
          otherTrainingId: other.id,
          referenceTableIndex: ri,
          otherTableIndex: oi,
          referenceCounts: reference.tables[ri].counts.map((row) => [...row]),
          otherCounts: other.tables[oi].counts.map((row) => [...row]),
          permutation: [...candidate.permutation],
          overlap: candidate.overlap,
        }, maxWitnesses);
      }
    }
  }

  const permutations = [...permutationInfo.values()].map((info) => ({
    permutation: info.permutation,
    status: info.occurrenceRealizations === realizationCount ? 'necessary' : 'possible',
    occurrenceRealizations: info.occurrenceRealizations,
    realizationCount,
    occurrenceFrequency: info.occurrenceRealizations / realizationCount,
    optimalOverlapMin: info.overlapMin,
    optimalOverlapMax: info.overlapMax,
    witnesses: info.witnesses.map(({ _fingerprint, ...witness }) => witness),
  })).sort((a, b) => {
    const statusRank = a.status === b.status ? 0 : a.status === 'necessary' ? -1 : 1;
    return statusRank || b.optimalOverlapMax - a.optimalOverlapMax || permutationKey(a.permutation).localeCompare(permutationKey(b.permutation));
  });

  const edges = [];
  for (let r = 0; r < reference.topics; r += 1) {
    for (let q = 0; q < other.topics; q += 1) {
      const forced = edgeForcedRealizations[r][q] === realizationCount;
      const possible = edgePossibleRealizations[r][q] > 0;
      edges.push({
        referenceTopic: r,
        otherTopic: q,
        status: forced ? 'necessary' : possible ? 'possible' : 'impossible',
        possibleRealizations: edgePossibleRealizations[r][q],
        forcedOptimalRealizations: edgeForcedRealizations[r][q],
        realizationCount,
      });
    }
  }

  const overlapValues = permutations.flatMap((p) => [p.optimalOverlapMin, p.optimalOverlapMax]);
  return Object.freeze({
    pairId: `${reference.id}::${other.id}`,
    referenceTrainingId: reference.id,
    otherTrainingId: other.id,
    topicCount: reference.topics,
    realizationCount,
    matchingComplete,
    grid,
    permutations: Object.freeze(permutations),
    necessaryPermutations: Object.freeze(permutations.filter((p) => p.status === 'necessary')),
    possiblePermutations: Object.freeze(permutations),
    edges: Object.freeze(edges),
    overlapRange: Object.freeze({
      min: overlapValues.length ? Math.min(...overlapValues) : null,
      max: overlapValues.length ? Math.max(...overlapValues) : null,
    }),
  });
}

function makeAverageWitness({ orderedAnalyzed, tableIndices, mapping, averageRow, referenceTopic, leaders, tieWords }) {
  return {
    referenceTopic,
    averageProbabilities: [...averageRow],
    leaders: [...leaders],
    tiedWords: tieWords ? [...tieWords] : undefined,
    countsByTraining: orderedAnalyzed.map((training, position) => ({
      trainingId: training.id,
      counts: training.tables[tableIndices[position]].counts.map((row) => [...row]),
    })),
    correspondences: mapping.map((candidate, pairIndex) => ({
      referenceTrainingId: orderedAnalyzed[0].id,
      otherTrainingId: orderedAnalyzed[pairIndex + 1].id,
      permutation: [...candidate.permutation],
      overlap: candidate.overlap,
    })),
  };
}

function analyzeAverageTopics(reportInput, orderedAnalyzed, pairAnalyses, options) {
  const tolerance = resolveTolerance(options);
  const maxTieWitnesses = options.maxTieWitnesses ?? 20;
  const maxLeaderWitnesses = options.maxWitnesses ?? 8;
  const K = orderedAnalyzed[0].topics;
  const V = reportInput.vocabulary.length;
  const M = orderedAnalyzed.length;

  const bounds = Array.from({ length: K }, () => Array.from({ length: V }, () => ({
    min: Infinity, max: -Infinity, minWitness: null, maxWitness: null,
  })));
  const leaderIntersection = new Array(K).fill(null);
  const possibleLeaders = Array.from({ length: K }, () => new Map());
  const tieWitnesses = Array.from({ length: K }, () => []);
  let globalCountRealizations = 0;
  let correspondenceTuples = 0;
  let averageComplete = orderedAnalyzed.every((a) => a.exhaustive) && pairAnalyses.every((p) => p.matchingComplete);

  const tableIndices = new Array(M).fill(0);

  const evaluateMapping = (mapping) => {
    correspondenceTuples += 1;
    const refTable = orderedAnalyzed[0].tables[tableIndices[0]];
    for (let r = 0; r < K; r += 1) {
      const averageRow = new Array(V).fill(0);
      for (let w = 0; w < V; w += 1) {
        averageRow[w] = refTable.probabilities[r][w];
        for (let m = 1; m < M; m += 1) {
          const otherTable = orderedAnalyzed[m].tables[tableIndices[m]];
          const permutation = mapping[m - 1].permutation;
          averageRow[w] += otherTable.probabilities[permutation[r]][w];
        }
        averageRow[w] /= M;
      }
      const maximum = Math.max(...averageRow);
      const leaders = [];
      for (let w = 0; w < V; w += 1) {
        if (withinTolerance(averageRow[w], maximum, tolerance)) leaders.push(w);
      }
      const tiedWords = leaders.length > 1 ? [...leaders] : null;

      for (let w = 0; w < V; w += 1) {
        const value = averageRow[w];
        const cell = bounds[r][w];
        if (value < cell.min) {
          cell.min = value;
          cell.minWitness = makeAverageWitness({
            orderedAnalyzed, tableIndices, mapping, averageRow, referenceTopic: r, leaders, tieWords: tiedWords,
          });
        }
        if (value > cell.max) {
          cell.max = value;
          cell.maxWitness = makeAverageWitness({
            orderedAnalyzed, tableIndices, mapping, averageRow, referenceTopic: r, leaders, tieWords: tiedWords,
          });
        }
      }

      if (leaderIntersection[r] === null) leaderIntersection[r] = new Set(leaders);
      else for (const w of [...leaderIntersection[r]]) if (!leaders.includes(w)) leaderIntersection[r].delete(w);

      for (const w of leaders) {
        if (!possibleLeaders[r].has(w) && possibleLeaders[r].size < V * maxLeaderWitnesses) {
          possibleLeaders[r].set(w, makeAverageWitness({
            orderedAnalyzed, tableIndices, mapping, averageRow, referenceTopic: r, leaders, tieWords: tiedWords,
          }));
        }
      }
      if (tiedWords && tieWitnesses[r].length < maxTieWitnesses) {
        const witness = makeAverageWitness({
          orderedAnalyzed, tableIndices, mapping, averageRow, referenceTopic: r, leaders, tieWords: tiedWords,
        });
        const key = hashCanonical({ tiedWords, counts: witness.countsByTraining, mappings: witness.correspondences });
        if (!tieWitnesses[r].some((item) => item._fingerprint === key)) {
          tieWitnesses[r].push({ ...witness, _fingerprint: key });
        }
      }
    }
  };

  const chooseMapping = (pairIndex, mapping, matchLists) => {
    if (pairIndex === pairAnalyses.length) {
      evaluateMapping(mapping);
      return;
    }
    for (const candidate of matchLists[pairIndex].permutations) {
      mapping.push(candidate);
      chooseMapping(pairIndex + 1, mapping, matchLists);
      mapping.pop();
    }
  };

  const chooseTables = (trainingPosition) => {
    if (trainingPosition === M) {
      globalCountRealizations += 1;
      const matchLists = pairAnalyses.map((pair, pairIndex) =>
        pair.grid[tableIndices[0]][tableIndices[pairIndex + 1]]);
      chooseMapping(0, [], matchLists);
      return;
    }
    const training = orderedAnalyzed[trainingPosition];
    for (let index = 0; index < training.tables.length; index += 1) {
      tableIndices[trainingPosition] = index;
      chooseTables(trainingPosition + 1);
    }
  };

  chooseTables(0);

  return Array.from({ length: K }, (_, r) => {
    const ranges = bounds[r].map((cell, w) => ({
      referenceTopic: r,
      wordIndex: w,
      term: reportInput.vocabulary[w],
      probabilityMin: cell.min,
      probabilityMax: cell.max,
      minWitness: cell.minWitness,
      maxWitness: cell.maxWitness,
    }));
    const necessarySet = leaderIntersection[r] ?? new Set();
    const leaderStatuses = reportInput.vocabulary.map((term, w) => ({
      wordIndex: w,
      term,
      status: necessarySet.has(w) ? 'necessary' : possibleLeaders[r].has(w) ? 'possible' : 'impossible',
    }));
    const possibleLeadersList = [...possibleLeaders[r].entries()]
      .sort((a, b) => a[0] - b[0])
      .map(([wordIndex, witness]) => ({ wordIndex, term: reportInput.vocabulary[wordIndex], witness }));
    const necessaryLeaders = [...necessarySet].sort((a, b) => a - b).map((wordIndex) => ({
      wordIndex,
      term: reportInput.vocabulary[wordIndex],
      witness: possibleLeaders[r].get(wordIndex) ?? null,
    }));
    return Object.freeze({
      referenceTopic: r,
      ranges: Object.freeze(ranges),
      leaderStatuses: Object.freeze(leaderStatuses),
      possibleLeaders: Object.freeze(possibleLeadersList),
      necessaryLeaders: Object.freeze(necessaryLeaders),
      tieWitnesses: Object.freeze(tieWitnesses[r].map(({ _fingerprint, ...witness }) => witness)),
    });
  });;
}

/**
 * Build the complete uncertainty report for an already-admitted evidence set.
 * Evidence registration, correction precedence and rejection receipts live in
 * EvidenceReconciliationSession; this function is the pure report core.
 */
export function reconcileTrainings(input, options = {}) {
  if (!input || typeof input !== 'object') throw new ReconciliationError('INVALID_INPUT', 'Reconciliation input must be an object');
  const vocabulary = normalizeVocabulary(input.vocabulary);
  if (!Array.isArray(input.trainings) || input.trainings.length < 2) {
    throw new ReconciliationError('NEED_AT_LEAST_TWO_TRAININGS', 'At least two finished trainings are required');
  }
  const sharedTopics = input.topics ?? null;
  const trainings = input.trainings.map((raw, index) => normalizeTraining(raw, index, vocabulary.length, sharedTopics));
  const ids = new Set(trainings.map((t) => t.id));
  if (ids.size !== trainings.length) throw new ReconciliationError('DUPLICATE_TRAINING', 'Training ids must be unique');
  const topicCounts = new Set(trainings.map((t) => t.topics));
  if (topicCounts.size !== 1) throw new ReconciliationError('TOPIC_COUNT_MISMATCH', 'All trainings must use the same topic count');
  const referenceId = input.referenceTrainingId ?? trainings[0].id;
  const referencePosition = trainings.findIndex((t) => t.id === referenceId);
  if (referencePosition < 0) throw new ReconciliationError('UNKNOWN_REFERENCE_TRAINING', `Reference training ${referenceId} is not registered`, { referenceTrainingId: referenceId });
  const reference = trainings[referencePosition];

  const evidence = input.evidence ?? [];
  const evidenceByTraining = new Map(trainings.map((t) => [t.id, []]));
  for (const cell of evidence) {
    const normalized = normalizeEvidenceCell(cell, vocabulary);
    if (!evidenceByTraining.has(normalized.trainingId)) {
      throw new ReconciliationError('UNKNOWN_EVIDENCE_TRAINING', `Evidence references unknown training ${normalized.trainingId}`, { evidenceId: normalized.id });
    }
    evidenceByTraining.get(normalized.trainingId).push(normalized);
  }

  const analyzedById = new Map();
  for (const training of trainings) {
    analyzedById.set(training.id, analyzeTraining(training, evidenceByTraining.get(training.id), vocabulary, options));
  }

  const otherPositions = trainings.map((_, index) => index).filter((index) => index !== referencePosition);
  const pairAnalyses = otherPositions.map((position) =>
    buildPairAnalysis(analyzedById.get(reference.id), analyzedById.get(trainings[position].id), options));

  const orderedPositions = [referencePosition, ...otherPositions];
  const orderedAnalyzed = orderedPositions.map((position) => analyzedById.get(trainings[position].id));
  const averageTopics = analyzeAverageTopics(
    { vocabulary, referenceTrainingId: reference.id },
    orderedAnalyzed,
    pairAnalyses,
    options,
  );

  const evidenceFingerprint = hashCanonical(evidence.map((cell) => normalizeEvidenceCell(cell, vocabulary)));
  const inputFingerprint = hashCanonical({
    vocabulary,
    referenceTrainingId: reference.id,
    trainings: trainings.map((t) => ({ id: t.id, topics: t.topics, beta: t.beta, confirmed: t.confirmed })),
    evidenceFingerprint,
    options: { tolerance: resolveTolerance(options), maxTablesPerTraining: options.maxTablesPerTraining ?? null },
  });

  const report = {
    schemaVersion: REPORT_SCHEMA,
    generatedAt: options.generatedAt ?? new Date().toISOString(),
    inputFingerprint,
    evidenceFingerprint,
    referenceTrainingId: reference.id,
    vocabulary,
    topicCount: reference.topics,
    tolerance: resolveTolerance(options),
    completeness: {
      exhaustiveCountEnumeration: orderedAnalyzed.every((a) => a.exhaustive),
      exhaustiveMatching: pairAnalyses.every((p) => p.matchingComplete),
      tableCounts: orderedAnalyzed.map((a) => ({ trainingId: a.id, tableCount: a.tableCount, unique: a.unique, exhaustive: a.exhaustive })),
      globalCountRealizations: orderedAnalyzed.reduce((product, a) => product * a.tables.length, 1),
    },
    trainings: trainings.map((training) => {
      const analyzed = analyzedById.get(training.id);
      return {
        id: training.id,
        topicCount: training.topics,
        beta: training.beta,
        confirmed: training.confirmed,
        evidence: analyzed.evidence,
        tableCount: analyzed.tableCount,
        unique: analyzed.unique,
        exhaustive: analyzed.exhaustive,
        convergence: analyzed.convergence,
        probabilityRanges: analyzed.topicRanges,
        flatProbabilityRanges: analyzed.ranges.map(({ minCountWitness, maxCountWitness, ...item }) => item),
      };
    }),
    comparisons: pairAnalyses.map(({ grid, ...summary }) => summary),
    averageTopics,
    query: null,
  };

  return deepFreeze(report);
}

/** Convenience checker used by callers that supply an original complete table. */
export function checkUniqueConvergence(report, trainingId, originalTable, tolerance) {
  const training = report.trainings.find((item) => item.id === trainingId);
  if (!training) throw new ReconciliationError('UNKNOWN_TRAINING', `Unknown training ${trainingId}`);
  if (!training.unique) {
    throw new ReconciliationError('TABLE_NOT_UNIQUE', `Training ${trainingId} is not uniquely determined by the evidence`, { tableCount: training.tableCount });
  }
  const solved = training.probabilityRanges.map((row) => row.words.map((word) => word.probabilityMin));
  return assertTableMatchesOriginal(solved, originalTable, tolerance ?? report.tolerance);
}
