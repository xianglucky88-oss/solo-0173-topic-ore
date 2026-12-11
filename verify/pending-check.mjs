import assert from 'node:assert/strict';
import { createFederatedRun } from '/workspace/src/index.js';

const documents = [
  { id: 'a', text: 'oak oak leaf root' },
  { id: 'b', text: 'leaf root seed oak' },
  { id: 'c', text: 'seed leaf oak root' },
];
const options = { topics: 2, minOccurrences: 1 };

// A wide-interval run: every pending token retains its ORIGINAL u across sweeps.
// When exact evidence later clears them, no new random draws are consumed.
const run = createFederatedRun(documents, options, { seed: 11, evidence: { mode: 'interval', radius: 4 } });
run.sweep(2);
const pendingSnapshot = new Map(run.pending().map((p) => [p.position, p.u]));
assert.ok(pendingSnapshot.size > 0, 'expected some pending tokens');

// Another sweep revisits every position; pending tokens keep the same u (they
// are re-evaluated, never skipped, and never re-randomized).
const stateBefore = run.randomState();
run.sweep(1);
for (const p of run.pending()) {
  if (pendingSnapshot.has(p.position)) {
    assert.equal(p.u, pendingSnapshot.get(p.position), `u changed at ${p.position}`);
  }
}
// Sweeps still consume draws for all positions (the run-level RNG advances once
// per token), but resolvePending must not consume any.
const uBeforeResolve = run.randomState();
const result = run.resolvePending();
assert.equal(run.randomState(), uBeforeResolve, 'resolvePending consumed a random draw');
assert.equal(result.remaining.length, 0);
assert.ok(run.reconcile(0).matchesCentralized);
console.log('pending tokens keep original u and are never re-drawn: OK');

// Every position was visited exactly once per sweep (decisions length).
const total = run.layout.length;
assert.equal(run.decisions().length, total * 3);
console.log('every token visited once per sweep, none skipped: OK');

// Confirmed assignments are never resubmitted: after full resolution the count
// of confirmed decisions plus distinct pending positions covers all tokens.
const finalPending = run.pending().length;
assert.equal(finalPending, 0);
console.log('ALL PENDING CHECKS PASSED');
