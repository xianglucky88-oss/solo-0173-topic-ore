import assert from 'node:assert/strict';
import { createTopicChain, createFederatedRun } from '/workspace/src/index.js';

const documents = [
  { id: 'sky1', text: 'ดาว star orbit star light orbit' },
  { id: 'sky2', text: 'orbit satellite satellite star light' },
  { id: 'soil1', text: 'root soil root seed leaf seed' },
  { id: 'soil2', text: 'leaf seed soil soil root' },
];
const options = { topics: 3, minOccurrences: 2 };

// Exact run: federated posterior tables equal the centralized model exactly.
{
  const central = createTopicChain(documents, options, { seed: 19 });
  central.sweep(8);
  const fed = createFederatedRun(documents, options, { seed: 19, partitions: [['sky1', 'soil2'], ['sky2', 'soil1']] });
  fed.sweep(8);
  const model = fed.model();
  const truth = central.model();
  assert.equal(model.coveredTokens, 21);
  assert.equal(model.pendingTokens, 0);
  // Topic-word rows normalized and equal.
  model.table.forEach((row, k) => {
    const sum = row.reduce((a, b) => a + b, 0);
    assert.ok(Math.abs(sum - 1) < 1e-12);
    row.forEach((p, w) => assert.ok(Math.abs(p - truth.table[k][w]) < 1e-15));
  });
  // Document mixtures normalized and equal to the centralized documents().
  const centralDocs = central.documents();
  model.mixtures.forEach((mix, d) => {
    const sum = mix.topics.reduce((a, b) => a + b, 0);
    assert.ok(Math.abs(sum - 1) < 1e-12);
    mix.topics.forEach((p, k) => assert.ok(Math.abs(p - centralDocs[d].topics[k]) < 1e-15));
  });
  console.log('exact posterior tables and document mixtures reconcile exactly: OK');
}

// Interval run with no pending (tight radius 0 effectively exact) still reconciles.
{
  const fed = createFederatedRun(documents, options, { seed: 19, evidence: { mode: 'interval', radius: 0 } });
  fed.sweep(4);
  const rec = fed.reconcile(1e-12);
  assert.ok(rec.matchesCentralized);
  console.log('radius-0 interval run reconciles: OK', JSON.stringify({ pending: rec.pending, dev: rec.maxTopicWordDeviation }));
}

// Boundary invariance across many split configurations at identical evidence.
{
  const splits = [
    [['sky1', 'sky2', 'soil1', 'soil2']],
    [['sky1'], ['sky2'], ['soil1'], ['soil2']],
    [['sky1', 'soil1'], ['sky2', 'soil2']],
    [['soil2', 'sky2'], ['soil1'], ['sky1']],
  ];
  const boundaries = splits.map((partitions) => {
    const run = createFederatedRun(documents, options, { seed: 19, partitions, evidence: { mode: 'interval', radius: 2 } });
    run.sweep(3);
    return run.pending().map((p) => p.position).join(',');
  });
  assert.ok(boundaries.every((b) => b === boundaries[0]), `boundaries differ: ${JSON.stringify(boundaries)}`);
  console.log('confirmed/pending boundary identical across 4 split configurations: OK');
}
console.log('ALL POSTERIOR CHECKS PASSED');
