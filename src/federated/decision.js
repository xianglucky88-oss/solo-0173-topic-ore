import { chooseTopic } from '../sampler/categorical.js';

// Interval categorical decision.
//
// A handoff carries, for every topic k, an approximate weight approx[k] and a
// closed interval [lo[k], hi[k]] that is guaranteed to contain the true
// centralized weight. The centralized draw (see sampler/categorical.js) takes
// u in (0, 1) and returns the first topic k whose cumulative mass reaches u*M,
// i.e. prefix(k - 1) < u*M <= prefix(k) with M = sum of the weights.
//
// A draw is CONFIRMED only when every compatible non-negative weight vector
// (w_k in [lo_k, hi_k], sum w > 0) yields the same topic under this random u.
// When more than one topic remains possible the token is left PENDING, and we
// report which weights carry evidence capable of removing the ambiguity.

const EPS = Number.EPSILON;

export function validateEvidence(evidence) {
  if (!Array.isArray(evidence) || evidence.length < 1) throw new RangeError('Weight evidence must be a non-empty array');
  let positiveMass = false;
  for (let k = 0; k < evidence.length; k++) {
    const item = evidence[k];
    if (!item || typeof item !== 'object' || !Number.isFinite(item.lo) || !Number.isFinite(item.hi) ||
        !Number.isFinite(item.approx) || item.lo < 0 || item.hi < item.lo || item.approx < 0) {
      throw new RangeError(`Invalid weight interval at topic ${k}`);
    }
    if (item.hi > 0) positiveMass = true;
  }
  if (!positiveMass) throw new RangeError('Compatible weights must have positive total mass');
  return evidence;
}

function isExact(evidence) {
  return evidence.every(({ lo, hi }) => lo === hi);
}

// Feasibility of the two half-open linear inequalities defining bucket k over
// the box [lo, hi], with u*M = u*sum(w). With p = sum_{j<k} w_j in
// [prefixLo, prefixHi], b = w_k in [bLo, bHi], c = sum_{j>k} w_j in
// [suffixLo, suffixHi] (disjoint variable sets), a fixed (b, c) requires
//   lower(b, c) = u c/(1-u) - b   <=  p  <  u(b+c)/(1-u) = upper(b, c).
// Both endpoints are monotone in b and c: upper increases with either; lower
// increases in c and decreases in b. Across the (b, c) rectangle the union of
// feasible p bands is therefore the single interval
//   [ min lower (at c.lo, b.hi),  max upper (at b.hi, c.hi) )
// so bucket k is feasible exactly when that interval intersects the prefix box.
function bucketFeasible(evidence, u, k) {
  let prefixLo = 0;
  let prefixHi = 0;
  let suffixLo = 0;
  let suffixHi = 0;
  for (let j = 0; j < k; j++) {
    prefixLo += evidence[j].lo;
    prefixHi += evidence[j].hi;
  }
  const bLo = evidence[k].lo;
  const bHi = evidence[k].hi;
  if (!(bHi > 0)) return false;
  for (let j = k + 1; j < evidence.length; j++) {
    suffixLo += evidence[j].lo;
    suffixHi += evidence[j].hi;
  }
  const tol = EPS * Math.max(1, prefixHi + bHi + suffixHi) * 32;
  const inv = 1 - u;

  // Widest reachable band over all compatible (b, c).
  const bandLower = u * suffixLo / inv - bHi;   // inclusive, minimized
  const bandUpper = u * (bHi + suffixHi) / inv; // exclusive, maximized

  return prefixHi + tol >= bandLower && prefixLo < bandUpper + tol;
}

// All topics that could be returned for some compatible weight vector.
export function possibleOutcomes(evidence, u) {
  validateEvidence(evidence);
  if (!Number.isFinite(u) || u <= 0 || u >= 1) throw new RangeError('Draw must use a random value in (0, 1)');
  const possible = [];
  for (let k = 0; k < evidence.length; k++) if (bucketFeasible(evidence, u, k)) possible.push(k);
  if (possible.length < 1) throw new RangeError('No compatible draw outcome; evidence intervals are inconsistent');
  return possible;
}

// Tightening one non-degenerate interval toward its true value can change the
// decision. Report every weight whose interval, pinned to either endpoint in
// turn, removes at least one currently possible outcome. Those are the exact
// weights whose evidence would help exclude an ambiguity.
export function ambiguityEvidence(evidence, u) {
  const baseline = possibleOutcomes(evidence, u);
  const helpful = [];
  for (let k = 0; k < evidence.length; k++) {
    const { lo, hi } = evidence[k];
    if (hi === lo) continue;
    let shrinks = false;
    for (const pinned of [lo, hi]) {
      const probe = evidence.map((item, j) => j === k
        ? { ...item, lo: pinned, hi: pinned }
        : item);
      const outcomes = possibleOutcomes(probe, u);
      if (outcomes.length < baseline.length || outcomes.some((topic) => !baseline.includes(topic))) {
        shrinks = true;
        break;
      }
    }
    if (shrinks) helpful.push(k);
  }
  return helpful;
}

// Pure decision for one token. randomLike.take() mirrors the centralized RNG
// position so the same u is used regardless of how documents are partitioned.
export function decideCategorical(evidence, u) {
  validateEvidence(evidence);
  if (isExact(evidence)) {
    // Exact weights: boundary handling is exactly the centralized entry.
    const weights = evidence.map(({ approx }) => approx);
    const randomLike = { take: () => u };
    const topic = chooseTopic(weights, randomLike);
    return {
      status: 'confirmed',
      topic,
      possible: [topic],
      pending: false,
      evidenceTopics: [],
      exact: true,
    };
  }
  const possible = possibleOutcomes(evidence, u);
  if (possible.length === 1) {
    return { status: 'confirmed', topic: possible[0], possible, pending: false, evidenceTopics: [], exact: false };
  }
  return {
    status: 'pending',
    topic: null,
    possible,
    pending: true,
    evidenceTopics: ambiguityEvidence(evidence, u),
    exact: false,
  };
}

// Distance of the nominal draw point from every bucket boundary, used to show
// how much tighter each interval must become to force a unique outcome.
export function boundaryMargins(evidence, u) {
  validateEvidence(evidence);
  const mass = evidence.reduce((sum, { hi }) => sum + hi, 0);
  const point = u * mass;
  let prefix = 0;
  return evidence.map(({ lo, hi }, k) => {
    const low = prefix + lo;
    const high = prefix + hi;
    prefix += hi;
    return {
      topic: k,
      // Width of the uncertainty straddle around the draw point for this edge.
      straddle: point >= low && point <= high ? high - low : 0,
      gapBelow: Math.max(0, point - low),
      gapAbove: Math.max(0, high - point),
    };
  });
}

export { EPS };
