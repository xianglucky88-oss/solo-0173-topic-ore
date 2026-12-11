import { ReconciliationError, assertNonNegativeInteger } from './util.js';

/**
 * Build the bounded transportation problem behind one training.
 *
 * `fixedMatrix[t][w]` is either null (unknown) or an admitted exact count.
 * The confirmed row sums are topic token totals and the confirmed column sums
 * are word occurrence totals.  All arithmetic is integral until probabilities
 * are formed with the training's own Dirichlet beta.
 */
export function normalizeCountProblem({ topics, vocabularySize, topicTotals, wordTotals, fixedMatrix = null }) {
  if (!Number.isInteger(topics) || topics < 1 || topics > 1024) {
    throw new ReconciliationError('INVALID_TOPICS', 'topics must be an integer between 1 and 1024', { topics });
  }
  if (!Number.isInteger(vocabularySize) || vocabularySize < 1 || vocabularySize > 100000) {
    throw new ReconciliationError('INVALID_VOCABULARY', 'vocabularySize must be a positive integer', { vocabularySize });
  }
  if (!Array.isArray(topicTotals) || topicTotals.length !== topics) {
    throw new ReconciliationError('INVALID_TOPIC_TOTALS', `topicTotals must have length ${topics}`, { topicTotals });
  }
  if (!Array.isArray(wordTotals) || wordTotals.length !== vocabularySize) {
    throw new ReconciliationError('INVALID_WORD_TOTALS', `wordTotals must have length ${vocabularySize}`, { wordTotals });
  }
  topicTotals.forEach((value, topic) => assertNonNegativeInteger(value, `topicTotals[${topic}]`));
  wordTotals.forEach((value, word) => assertNonNegativeInteger(value, `wordTotals[${word}]`));

  const rowTotalSum = topicTotals.reduce((a, b) => a + b, 0);
  const columnTotalSum = wordTotals.reduce((a, b) => a + b, 0);
  if (rowTotalSum !== columnTotalSum) {
    throw new ReconciliationError('CONFIRMED_TOTAL_MISMATCH',
      'Confirmed topic token totals and word occurrence totals do not sum to the same corpus total',
      { rowTotalSum, columnTotalSum });
  }

  const fixedInput = fixedMatrix ?? null;
  const fixed = Array.from({ length: topics }, (_, topic) => {
    if (fixedInput === null) return new Array(vocabularySize).fill(null);
    if (!Array.isArray(fixedInput[topic]) || fixedInput[topic].length !== vocabularySize) {
      throw new ReconciliationError('INVALID_FIXED_MATRIX', 'fixedMatrix must be a K x V matrix');
    }
    return fixedInput[topic].map((value, word) => {
      if (value === null || value === undefined) return null;
      assertNonNegativeInteger(value, `fixedMatrix[${topic}][${word}]`);
      return value;
    });
  });

  const fixedRowSum = new Array(topics).fill(0);
  const fixedColumnSum = new Array(vocabularySize).fill(0);
  for (let topic = 0; topic < topics; topic += 1) {
    for (let word = 0; word < vocabularySize; word += 1) {
      const value = fixed[topic][word];
      if (value === null) continue;
      if (value > topicTotals[topic]) {
        throw new ReconciliationError('COUNT_EXCEEDS_TOPIC_TOTAL',
          `Fixed count at topic ${topic}, word ${word} (${value}) exceeds confirmed topic total ${topicTotals[topic]}`,
          { topic, word, count: value, topicTotal: topicTotals[topic] });
      }
      if (value > wordTotals[word]) {
        throw new ReconciliationError('COUNT_EXCEEDS_WORD_TOTAL',
          `Fixed count at topic ${topic}, word ${word} (${value}) exceeds confirmed word total ${wordTotals[word]}`,
          { topic, word, count: value, wordTotal: wordTotals[word] });
      }
      fixedRowSum[topic] += value;
      fixedColumnSum[word] += value;
      if (fixedRowSum[topic] > topicTotals[topic]) {
        throw new ReconciliationError('FIXED_ROW_CONFLICT',
          `Admitted counts in topic ${topic} sum to ${fixedRowSum[topic]} > confirmed total ${topicTotals[topic]}`,
          { topic, fixedRowSum: fixedRowSum[topic], topicTotal: topicTotals[topic] });
      }
      if (fixedColumnSum[word] > wordTotals[word]) {
        throw new ReconciliationError('FIXED_COLUMN_CONFLICT',
          `Admitted counts for word ${word} sum to ${fixedColumnSum[word]} > confirmed total ${wordTotals[word]}`,
          { word, fixedColumnSum: fixedColumnSum[word], wordTotal: wordTotals[word] });
      }
    }
  }

  const residualRow = topicTotals.map((total, topic) => total - fixedRowSum[topic]);
  const residualColumn = wordTotals.map((total, word) => total - fixedColumnSum[word]);
  if (residualRow.reduce((a, b) => a + b, 0) !== residualColumn.reduce((a, b) => a + b, 0)) {
    throw new ReconciliationError('RESIDUAL_TOTAL_MISMATCH', 'Residual transportation margins differ');
  }

  return Object.freeze({
    topics,
    vocabularySize,
    topicTotals: [...topicTotals],
    wordTotals: [...wordTotals],
    fixed,
    residualRow,
    residualColumn,
    total: rowTotalSum,
  });
}

/**
 * Exhaustively enumerate every integral matrix compatible with the margins
 * and exact cells.  `onTable(table)` may return false to stop early.  The
 * returned `truncated` flag is always reported honestly by callers.
 */
export function enumerateTables(problem, { limit = Number.MAX_SAFE_INTEGER, onTable = null } = {}) {
  const { topics: K, vocabularySize: V, fixed, residualRow, residualColumn } = problem;
  const freeWords = Array.from({ length: K }, (_, topic) =>
    Array.from({ length: V }, (_, word) => (fixed[topic][word] === null ? word : -1)).filter((word) => word >= 0));

  const columnRemaining = [...residualColumn];
  const table = fixed.map((row) => row.map((value) => value ?? 0));
  let count = 0;
  let stoppedByCallback = false;
  let reachedLimit = false;

  const emitLeaf = () => {
    const copy = table.map((row) => [...row]);
    count += 1;
    if (onTable && onTable(copy, count) === false) {
      stoppedByCallback = true;
      return false;
    }
    if (count >= limit) {
      reachedLimit = true;
      return false;
    }
    return true;
  };

  const assignRowPosition = (topic, words, position, rowRemaining) => {
    if (stoppedByCallback || reachedLimit) return;
    if (position === words.length) {
      if (rowRemaining !== 0) return;
      enumerateRow(topic + 1);
      return;
    }

    const word = words[position];
    const laterCapacity = words.slice(position + 1).reduce((sum, w) => sum + columnRemaining[w], 0);
    const capacityIncludingCurrent = columnRemaining[word] + laterCapacity;
    if (rowRemaining > capacityIncludingCurrent) return;

    const minimumChoice = Math.max(0, rowRemaining - laterCapacity);
    const maximumChoice = Math.min(rowRemaining, columnRemaining[word]);
    if (minimumChoice > maximumChoice) return;

    const lastPosition = position === words.length - 1;
    const first = lastPosition ? Math.max(minimumChoice, rowRemaining) : minimumChoice;
    const last = lastPosition ? rowRemaining : maximumChoice;

    for (let value = first; value <= last; value += 1) {
      table[topic][word] = value;
      columnRemaining[word] -= value;
      assignRowPosition(topic, words, position + 1, rowRemaining - value);
      columnRemaining[word] += value;
      table[topic][word] = 0;
      if (stoppedByCallback || reachedLimit) return;
    }
  };

  const enumerateRow = (topic) => {
    if (stoppedByCallback || reachedLimit) return;
    if (topic === K) {
      if (columnRemaining.every((value) => value === 0)) emitLeaf();
      return;
    }
    const words = freeWords[topic];
    if (residualRow[topic] > words.reduce((sum, w) => sum + residualColumn[w], 0)) return;
    assignRowPosition(topic, words, 0, residualRow[topic]);
  };

  enumerateRow(0);
  return { count, truncated: reachedLimit || stoppedByCallback, stoppedByCallback, tables: null };
}

export function findFirstTable(problem) {
  let first = null;
  enumerateTables(problem, { limit: 1, onTable: (table) => { first = table; return false; } });
  return first;
}

export function isFeasible(problem) {
  return findFirstTable(problem) !== null;
}

/** Exact integer cell extrema obtained while enumerating the complete set. */
export function collectCellBounds(problem, { limit = Number.MAX_SAFE_INTEGER } = {}) {
  const { topics: K, vocabularySize: V } = problem;
  const minCount = Array.from({ length: K }, () => new Array(V).fill(Number.MAX_SAFE_INTEGER));
  const maxCount = Array.from({ length: K }, () => new Array(V).fill(-1));
  let tableCount = 0;
  const result = enumerateTables(problem, {
    limit,
    onTable: (table) => {
      tableCount += 1;
      for (let t = 0; t < K; t += 1) {
        for (let w = 0; w < V; w += 1) {
          const value = table[t][w];
          if (value < minCount[t][w]) minCount[t][w] = value;
          if (value > maxCount[t][w]) maxCount[t][w] = value;
        }
      }
      return true;
    },
  });
  if (tableCount === 0) {
    throw new ReconciliationError('NO_FEASIBLE_COUNTS', 'Confirmed totals and admitted evidence have no compatible integer table');
  }
  return { minCount, maxCount, tableCount: result.count, truncated: result.truncated };
}
