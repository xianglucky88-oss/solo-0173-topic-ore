import assert from 'node:assert/strict';
import { weightEvidenceFromCounts, weightEvidence } from '/workspace/src/federated/evidence.js';
import { decideCategorical } from '/workspace/src/federated/decision.js';

// Weight from exact counts must always lie inside the interval built from the
// count-radius box, across random configurations.
function mulberry32(seed){return function(){seed|=0;seed=(seed+0x6D2B79F5)|0;let t=Math.imul(seed^(seed>>>15),1|seed);t=(t+Math.imul(t^(t>>>7),61|t))^t;return((t^(t>>>14))>>>0)/4294967296;};}
const rng = mulberry32(2024);
const cfg = { alpha: 0.2, beta: 0.05 };
for (let t = 0; t < 2000; t++) {
  const K = 2 + Math.floor(rng() * 6);
  const width = 5 + Math.floor(rng() * 50);
  const radius = Math.floor(rng() * 3);
  const doc = Array.from({ length: K }, () => Math.floor(rng() * 10));
  const word = Array.from({ length: K }, () => Math.floor(rng() * 10));
  const total = Array.from({ length: K }, () => Math.floor(rng() * 40) + 1);
  const ev = weightEvidenceFromCounts(
    doc.map((v) => ({ lo: Math.max(0, v - radius), hi: v + radius })),
    word.map((v) => ({ lo: Math.max(0, v - radius), hi: v + radius })),
    total.map((v) => ({ lo: Math.max(0, v - radius), hi: v + radius })),
    width, cfg, 0);
  for (let k = 0; k < K; k++) {
    const trueWeight = (doc[k] + cfg.alpha) * (word[k] + cfg.beta) / (total[k] + width * cfg.beta);
    assert.ok(ev[k].lo <= trueWeight + 1e-15, `lower bound exceeds true weight at ${t}/${k}`);
    assert.ok(ev[k].hi >= trueWeight - 1e-15, `upper bound below true weight at ${t}/${k}`);
  }
}
console.log('count-interval evidence always encloses the true weight: OK');

// Exact counts collapse to point intervals that reproduce the exact weight.
{
  const ev = weightEvidenceFromCounts([1, 2], [3, 0], [4, 5], 10, cfg, 0);
  ev.forEach((e) => assert.equal(e.lo, e.hi));
  const w0 = (1 + cfg.alpha) * (3 + cfg.beta) / (4 + 10 * cfg.beta);
  assert.ok(Math.abs(ev[0].approx - w0) < 1e-15);
}
console.log('exact count evidence collapses to points: OK');

// Direct weight handoff validation.
assert.throws(() => weightEvidence([{ approx: -1, lo: 0, hi: 1 }]), RangeError);
assert.throws(() => weightEvidence([{ approx: 1, lo: 0.5, hi: 0.4 }]), RangeError);
assert.throws(() => weightEvidence([{ approx: 0, lo: 0, hi: 0 }]), RangeError);
const ok = weightEvidence([{ approx: 1, lo: 0.9, hi: 1.1 }, { approx: 2, lo: 2, hi: 2 }]);
assert.equal(ok.length, 2);
console.log('weight handoff validation: OK');

// Smoothing priors keep mass positive even with zero counts, so this is valid.
const smoothed = weightEvidenceFromCounts([0], [0], [0], 3, cfg, 0);
assert.ok(smoothed[0].hi > 0);
// A genuinely impossible evidence set (all zero hi) is still rejected.
assert.throws(() => weightEvidence([{ approx: 0, lo: 0, hi: 0 }]), RangeError);
console.log('positive mass requirement: OK');
console.log('ALL EVIDENCE CHECKS PASSED');
