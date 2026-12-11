import assert from 'node:assert/strict';
import { createFederatedRun } from '/workspace/src/index.js';

const documents = [
  { id: 'a', text: 'oak oak leaf' },
  { id: 'b', text: 'leaf root root' },
  { id: 'c', text: 'root seed leaf' },
];
const options = { topics: 2, minOccurrences: 1 };

// Invalid sweep count rejected (mirrors the centralized entry).
const run = createFederatedRun(documents, options, { seed: 7 });
assert.throws(() => run.sweep(-1), RangeError);
assert.throws(() => run.sweep(1.5), RangeError);
assert.throws(() => run.sweep(1001), RangeError);
assert.equal(run.sweep(0).iteration, 0);
console.log('invalid sweep count rejected: OK');

// Partitions must cover every document exactly once.
assert.throws(() => createFederatedRun(documents, options, { seed: 7, partitions: [['a'], ['b']] }), RangeError);
assert.throws(() => createFederatedRun(documents, options, { seed: 7, partitions: [['a', 'b'], ['b', 'c']] }), RangeError);
assert.throws(() => createFederatedRun(documents, options, { seed: 7, partitions: [['a', 'b'], ['c', 'zzz']] }), RangeError);
console.log('partition validation: OK');

// Duplicate station names rejected.
assert.throws(() => createFederatedRun(documents, options, { seed: 7, partitions: [['a'], ['b', 'c']], stationNames: ['x', 'x'] }), RangeError);
console.log('station name validation: OK');

// Invalid seed rejected via the shared RNG.
assert.throws(() => createFederatedRun(documents, options, { seed: 0 }), RangeError);
console.log('seed validation: OK');

// Unknown evidence mode rejected.
const bad = createFederatedRun(documents, options, { seed: 7, evidence: { mode: 'nope' } });
assert.throws(() => bad.sweep(1), RangeError);
console.log('evidence mode validation: OK');

// Empty resolvePending when nothing is pending is a no-op.
const exact = createFederatedRun(documents, options, { seed: 7 });
exact.sweep(1);
assert.equal(exact.pending().length, 0);
const r = exact.resolvePending();
assert.equal(r.resolved.length, 0);
console.log('empty resolve is a no-op: OK');

// Precision reconciliation: exact run matches at tolerance 0 and loose tolerance.
const rec0 = exact.reconcile(0);
assert.ok(rec0.matchesCentralized && rec0.withinTolerance && rec0.maxTopicWordDeviation === 0);
const recLoose = exact.reconcile(1e-6);
assert.ok(recLoose.withinTolerance);
console.log('precision reconciliation: OK');
console.log('ALL EDGE CHECKS PASSED');
