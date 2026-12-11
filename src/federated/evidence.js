import { validateEvidence } from './decision.js';

// Build the centralized conditional weight
//   w_k = (n_dk + alpha) * (n_wk + beta) / (N_k + V * beta)
// for every topic from count views, or wrap an interval around it. The
// numerator is monotone increasing in n_dk and n_wk; the denominator is
// monotone increasing in N_k, so endpoint counts map directly to endpoint
// weights and the resulting closed interval provably contains the true value.

function weightAt(docCount, wordCount, total, alpha, beta, width) {
  return (docCount + alpha) * (wordCount + beta) / (total + width * beta);
}

function asRange(value) {
  if (typeof value === 'number') return { lo: value, hi: value };
  if (!value || !Number.isFinite(value.lo) || !Number.isFinite(value.hi) || value.lo < 0 || value.hi < value.lo) {
    throw new RangeError('Invalid count interval');
  }
  return { lo: value.lo, hi: value.hi };
}

// docView[k] / wordView[k] are numbers or {lo, hi}; totalView[k] likewise.
export function weightEvidenceFromCounts(docView, wordView, totalView, width, { alpha, beta }, pad = 0) {
  if (!Number.isInteger(width) || width < 1 || !(pad >= 0) || !(pad < 1)) throw new RangeError('Invalid evidence parameters');
  const topics = totalView.length;
  if (docView.length !== topics || wordView.length !== topics) throw new RangeError('Count view width mismatch');
  const evidence = [];
  for (let k = 0; k < topics; k++) {
    const doc = asRange(docView[k]);
    const word = asRange(wordView[k]);
    const total = asRange(totalView[k]);
    const approx = weightAt(
      typeof docView[k] === 'number' ? docView[k] : (docView[k].lo + docView[k].hi) / 2,
      typeof wordView[k] === 'number' ? wordView[k] : (wordView[k].lo + wordView[k].hi) / 2,
      typeof totalView[k] === 'number' ? totalView[k] : (totalView[k].lo + totalView[k].hi) / 2,
      alpha, beta, width);
    let lo = weightAt(doc.lo, word.lo, total.hi, alpha, beta, width);
    let hi = weightAt(doc.hi, word.hi, total.lo, alpha, beta, width);
    // Widen genuine intervals by a configurable fraction so floating-point
    // recomputation across endpoints cannot push a true value outside the
    // closed interval. Exact count points stay exact (no slack).
    if (hi > lo) {
      const slack = (hi - lo) * pad + hi * Number.EPSILON * 8;
      lo = Math.max(0, lo - slack);
      hi = hi + slack;
    }
    evidence.push({ approx, lo, hi });
  }
  return validateEvidence(evidence);
}

// Accept a handoff that already speaks in weights: each entry gives an
// approximate value and a guaranteed closed interval. Entries stay in topic
// index order so different stations interpret them identically.
export function weightEvidence(entries) {
  if (!Array.isArray(entries)) throw new RangeError('Weight evidence must be an array');
  const evidence = entries.map((entry, k) => {
    if (!entry || !Number.isFinite(entry.approx) || !Number.isFinite(entry.lo) ||
        !Number.isFinite(entry.hi) || entry.lo < 0 || entry.hi < entry.lo || entry.approx < 0) {
      throw new RangeError(`Invalid weight interval at topic ${k}`);
    }
    return { approx: entry.approx, lo: entry.lo, hi: entry.hi };
  });
  return validateEvidence(evidence);
}
