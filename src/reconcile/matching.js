import { resolveTolerance } from './util.js';

/** Sum of per-word minima: the topic overlap defined by the task. */
export function topicOverlap(referenceRow, otherRow) {
  let total = 0;
  for (let w = 0; w < referenceRow.length; w += 1) {
    total += Math.min(referenceRow[w], otherRow[w]);
  }
  return total;
}

export function overlapWeightMatrix(referenceTable, otherTable) {
  const K = referenceTable.length;
  if (otherTable.length !== K) throw new RangeError('Matching requires the same topic count');
  return referenceTable.map((row) => otherTable.map((otherRow) => topicOverlap(row, otherRow)));
}

/** Hungarian algorithm for a maximum-weight square assignment. */
export function hungarianMaximum(weights) {
  const n = weights.length;
  if (n === 0) return { assignment: [], value: 0 };
  const cost = weights.map((row) => row.map((value) => -value));
  const u = new Array(n + 1).fill(0);
  const v = new Array(n + 1).fill(0);
  const p = new Array(n + 1).fill(0);
  const way = new Array(n + 1).fill(0);

  for (let i = 1; i <= n; i += 1) {
    p[0] = i;
    let j0 = 0;
    const minv = new Array(n + 1).fill(Infinity);
    const used = new Array(n + 1).fill(false);
    do {
      used[j0] = true;
      const i0 = p[j0];
      let delta = Infinity;
      let j1 = 0;
      for (let j = 1; j <= n; j += 1) {
        if (!used[j]) {
          const current = cost[i0 - 1][j - 1] - u[i0] - v[j];
          if (current < minv[j]) {
            minv[j] = current;
            way[j] = j0;
          }
          if (minv[j] < delta) {
            delta = minv[j];
            j1 = j;
          }
        }
      }
      for (let j = 0; j <= n; j += 1) {
        if (used[j]) {
          u[p[j]] += delta;
          v[j] -= delta;
        } else {
          minv[j] -= delta;
        }
      }
      j0 = j1;
    } while (p[j0] !== 0);

    do {
      const j1 = way[j0];
      p[j0] = p[j1];
      j0 = j1;
    } while (j0 !== 0);
  }

  const assignment = new Array(n);
  let value = 0;
  for (let j = 1; j <= n; j += 1) {
    const row = p[j] - 1;
    assignment[row] = j - 1;
    value += weights[row][j - 1];
  }
  return { assignment, value };
}

export function* permutations(values) {
  if (values.length <= 1) {
    yield [...values];
    return;
  }
  for (let i = 0; i < values.length; i += 1) {
    const rest = [...values.slice(0, i), ...values.slice(i + 1)];
    for (const tail of permutations(rest)) yield [values[i], ...tail];
  }
}

function edgeRelations(optimal) {
  const K = optimal[0]?.permutation.length ?? 0;
  const union = Array.from({ length: K }, () => new Set());
  const occurrence = Array.from({ length: K }, () => new Array(K).fill(0));
  for (const candidate of optimal) {
    candidate.permutation.forEach((otherTopic, referenceTopic) => {
      union[referenceTopic].add(otherTopic);
      occurrence[referenceTopic][otherTopic] += 1;
    });
  }
  const intersection = Array.from({ length: K }, (_, referenceTopic) =>
    new Set(Array.from({ length: K }, (_, q) => q).filter((q) => occurrence[referenceTopic][q] === optimal.length)));
  return { union, intersection, occurrence };
}

/**
 * Return every permutation attaining the maximum total overlap for one pair
 * of realized probability tables.  The default exhaustive path is exact for
 * audit-scale topic counts; the branch-and-bound path protects larger K and
 * reports whether the explicit candidate set was capped.
 */
export function optimalCorrespondences(referenceTable, otherTable, options = {}) {
  const tolerance = resolveTolerance(options);
  const K = referenceTable.length;
  if (otherTable.length !== K) throw new RangeError('Matching requires the same topic count');
  const weights = overlapWeightMatrix(referenceTable, otherTable);
  const { value: hungarianValue } = hungarianMaximum(weights);
  const matchTolerance = options.matchTolerance ?? tolerance.atol + tolerance.rtol * Math.max(1, Math.abs(hungarianValue));
  const bruteLimit = options.exhaustivePermutationLimit ?? 8;
  const maxPermutations = options.maxOptimalPermutations ?? 5000;

  let candidates = [];
  let complete = true;

  const consider = (permutation, overlap) => {
    candidates.push({ permutation: [...permutation], overlap });
  };

  if (K <= bruteLimit) {
    for (const permutation of permutations(Array.from({ length: K }, (_, i) => i))) {
      const overlap = permutation.reduce((sum, otherTopic, referenceTopic) =>
        sum + topicOverlap(referenceTable[referenceTopic], otherTable[otherTopic]), 0);
      if (Math.abs(overlap - hungarianValue) <= matchTolerance || overlap >= hungarianValue - matchTolerance) {
        consider(permutation, overlap);
      }
    }
    // Numeric ordering can make the Hungarian value a hair below an evaluated
    // maximum; retain only candidates at the observed maximum within tolerance.
    const observedBest = Math.max(...candidates.map((candidate) => candidate.overlap), hungarianValue);
    candidates = candidates.filter((candidate) => candidate.overlap >= observedBest - matchTolerance);
  } else {
    const used = new Array(K).fill(false);
    const permutation = new Array(K);
    let best = hungarianValue;
    let stopped = false;

    const upperBound = (row, current) => {
      let bound = current;
      for (let t = row; t < K; t += 1) {
        let bestEdge = -Infinity;
        for (let q = 0; q < K; q += 1) {
          if (!used[q] && weights[t][q] > bestEdge) bestEdge = weights[t][q];
        }
        bound += bestEdge;
      }
      return bound + matchTolerance;
    };

    const dfs = (row, current) => {
      if (stopped) return;
      if (row === K) {
        if (current > best + matchTolerance) best = current;
        if (current >= best - matchTolerance) {
          consider(permutation, current);
          if (candidates.length >= maxPermutations) {
            complete = false;
            stopped = true;
          }
        }
        return;
      }
      if (upperBound(row, current) < best - matchTolerance) return;
      const choices = Array.from({ length: K }, (_, q) => q)
        .filter((q) => !used[q])
        .sort((a, b) => weights[row][b] - weights[row][a] || a - b);
      for (const q of choices) {
        used[q] = true;
        permutation[row] = q;
        dfs(row + 1, current + weights[row][q]);
        used[q] = false;
        if (stopped) return;
      }
    };
    dfs(0, 0);
    const observedBest = Math.max(best, ...candidates.map((candidate) => candidate.overlap));
    candidates = candidates.filter((candidate) => candidate.overlap >= observedBest - matchTolerance);
  }

  candidates.sort((a, b) => b.overlap - a.overlap ||
    a.permutation.reduce((sum, value, i) => sum * (K + 1) + value, 0) -
    b.permutation.reduce((sum, value, i) => sum * (K + 1) + value, 0));

  const relations = edgeRelations(candidates);
  return Object.freeze({
    topicCount: K,
    optimalValue: candidates[0]?.overlap ?? hungarianValue,
    hungarianValue,
    tolerance: matchTolerance,
    permutations: Object.freeze(candidates.map((candidate) => Object.freeze(candidate))),
    optimalEdges: Object.freeze(relations.union.map((set) => Object.freeze([...set].sort((a, b) => a - b)))),
    forcedEdges: Object.freeze(relations.intersection.map((set) => Object.freeze([...set].sort((a, b) => a - b)))),
    edgeOccurrences: Object.freeze(relations.occurrence.map((row) => Object.freeze(row))),
    complete,
    permutationCount: candidates.length,
  });
}

export function permutationKey(permutation) {
  return `[${permutation.join(',')}]`;
}
