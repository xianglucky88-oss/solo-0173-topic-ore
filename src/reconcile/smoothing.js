import { ReconciliationError } from './util.js';

/**
 * The Topic Ore topic-word posterior is
 *   P(word | topic) = (count(topic, word) + beta) / (topicTotal + V * beta).
 * `alpha` controls document-topic smoothing and does not enter this table.
 * Each training may carry its own beta because the requirement says to keep
 * that training's already-defined smoothing rule.
 */
export function trainingBeta(training) {
  const smoothing = training?.smoothing ?? {};
  const beta = training?.beta ?? smoothing.beta ?? training?.priorBeta ?? 0.05;
  if (typeof beta !== 'number' || !Number.isFinite(beta) || beta < 1e-12 || beta > 1e8) {
    throw new ReconciliationError('INVALID_SMOOTHING', `Training ${training?.id ?? '?'} has an invalid topic-word beta`, { beta });
  }
  return beta;
}

export function posteriorRow(countsRow, topicTotal, beta, vocabularySize) {
  const denominator = topicTotal + vocabularySize * beta;
  if (!(denominator > 0)) throw new ReconciliationError('INVALID_SMOOTHING_DENOMINATOR', 'Posterior denominator must be positive');
  return countsRow.map((count) => (count + beta) / denominator);
}

export function posteriorTable(counts, topicTotals, beta, vocabularySize) {
  return counts.map((row, topic) => posteriorRow(row, topicTotals[topic], beta, vocabularySize));
}

export function probabilityBounds(countMin, countMax, topicTotal, beta, vocabularySize) {
  const denominator = topicTotal + vocabularySize * beta;
  return Object.freeze({
    min: (countMin + beta) / denominator,
    max: (countMax + beta) / denominator,
  });
}

/** Compare a solved unique table with the project's original model table. */
export function assertTableMatchesOriginal(solvedTable, originalTable, tolerance = { atol: 1e-12, rtol: 1e-12 }) {
  if (!Array.isArray(originalTable) || solvedTable.length !== originalTable.length) {
    throw new ReconciliationError('ORIGINAL_TABLE_SHAPE', 'Original table has a different topic shape');
  }
  const mismatches = [];
  for (let topic = 0; topic < solvedTable.length; topic += 1) {
    if (!Array.isArray(originalTable[topic]) || solvedTable[topic].length !== originalTable[topic].length) {
      throw new ReconciliationError('ORIGINAL_TABLE_SHAPE', `Original table row ${topic} has a different word shape`);
    }
    for (let word = 0; word < solvedTable[topic].length; word += 1) {
      const actual = solvedTable[topic][word];
      const expected = originalTable[topic][word];
      const allowed = tolerance.atol + tolerance.rtol * Math.abs(expected);
      if (Math.abs(actual - expected) > allowed) {
        mismatches.push({ topic, word, actual, expected, difference: actual - expected, allowed });
      }
    }
  }
  if (mismatches.length > 0) {
    throw new ReconciliationError('CONVERGENCE_MISMATCH', 'Unique evidence table did not reproduce the original complete table within tolerance', {
      tolerance,
      firstMismatches: mismatches.slice(0, 10),
      mismatchCount: mismatches.length,
    });
  }
  return { matched: true, cells: solvedTable.length * solvedTable[0].length, tolerance };
}
