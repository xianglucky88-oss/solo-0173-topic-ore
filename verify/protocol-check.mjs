import assert from 'node:assert/strict';
import { createTopicChain, createFederatedRun, restoreFederatedRun, repartitionRun, decideCategorical } from '/workspace/src/index.js';

const documents = [
  { id: 'sky1', text: 'ดาว star orbit star light orbit' },
  { id: 'sky2', text: 'orbit satellite satellite star light' },
  { id: 'soil1', text: 'root soil root seed leaf seed' },
  { id: 'soil2', text: 'leaf seed soil soil root' },
];
const options = { topics: 3, minOccurrences: 2, alpha: 0.2, beta: 0.05 };
const seed = 19;

// --- 1. Exact single-station federated run equals the centralized dense sweep.
{
  const central = createTopicChain(documents, options, { seed });
  central.sweep(6);
  const fed = createFederatedRun(documents, options, { seed, evidence: { mode: 'exact' } });
  const out = fed.sweep(6);
  assert.deepEqual(fed.assignments(), central.checkpoint().assignments, 'exact assignments differ');
  assert.deepEqual(fed.randomState(), central.checkpoint().randomState, 'rng state differs');
  assert.equal(fed.pending().length, 0);
  const rec = fed.reconcile(0);
  assert.ok(rec.matchesCentralized && rec.withinTolerance && rec.maxTopicWordDeviation === 0);
  console.log('1. exact federated == centralized dense sweep: OK', JSON.stringify(out.rounds[0]));
}

// --- 2. Multi-station partition, exact evidence: same assignments and RNG.
{
  const central = createTopicChain(documents, options, { seed });
  central.sweep(5);
  const partitions = [['sky1', 'soil1'], ['sky2'], ['soil2']];
  const fed = createFederatedRun(documents, options, { seed, partitions, evidence: { mode: 'exact' } });
  fed.sweep(5);
  assert.deepEqual(fed.assignments(), central.checkpoint().assignments);
  assert.deepEqual(fed.randomState(), central.checkpoint().randomState);
  assert.equal(fed.stationCount, 3);
  console.log('2. partitioned exact run == centralized: OK');
}

// --- 3. Interval evidence: every confirmed token matches centralized truth.
{
  const fed = createFederatedRun(documents, options, { seed, evidence: { mode: 'interval', radius: 1 } });
  fed.sweep(4);
  const rec = fed.reconcile(1e-9);
  assert.ok(rec.matchesCentralized, 'a confirmed token disagreed with centralized truth');
  assert.ok(rec.checked + rec.pending === fed.layout.length);
  console.log('3. interval evidence confirmed tokens all match truth: OK',
    JSON.stringify({ checked: rec.checked, pending: rec.pending }));
}

// --- 4. Tighter evidence resolves pending tokens using original u, no redraw.
{
  const wide = createFederatedRun(documents, options, { seed, evidence: { mode: 'interval', radius: 3 } });
  wide.sweep(2);
  const before = wide.pending().map((p) => ({ ...p }));
  const uBefore = wide.randomState();
  // Supply exact evidence on retry; pending u values are reused.
  const result = wide.resolvePending((ctx) => wide.exactEvidenceAt(ctx));
  // random state must not advance (no new draws)
  assert.equal(wide.randomState(), uBefore);
  const rec = wide.reconcile(0);
  assert.ok(rec.matchesCentralized);
  console.log('4. pending resolved with tighter evidence, no redraw: OK',
    JSON.stringify({ resolved: result.resolved.length, remaining: result.remaining.length }));
}


// --- 5. Handoff and resume on a (simulated) new endpoint, then continue equal.
{
  const partitions = [['sky1', 'sky2'], ['soil1', 'soil2']];
  const fed = createFederatedRun(documents, options, { seed, partitions, evidence: { mode: 'exact' } });
  fed.sweep(3);
  const saved = fed.handoff();
  const serialized = JSON.parse(JSON.stringify(saved));
  // Vocabulary term strings are shared by design; full document text must not be.
  const blob = JSON.stringify(serialized);
  assert.ok(!blob.includes('satellite satellite'), 'document phrase leaked into handoff');
  assert.ok(!blob.includes('ดาว'), 'raw document text leaked into handoff');
  assert.ok(serialized.stations.every((st) => !('text' in st)), 'station carries text');
  // Resume supplying each station's local documents.
  const localDocs = Object.fromEntries(serialized.names.map((name, s) => [name, partitions[s].map((id) => documents.find((d) => d.id === id))]));
  const resumed = restoreFederatedRun(serialized, localDocs);
  // Continue both runs in lockstep.
  fed.sweep(3);
  resumed.sweep(3);
  assert.deepEqual(resumed.assignments(), fed.assignments());
  assert.deepEqual(resumed.randomState(), fed.randomState());
  console.log('5. text-free handoff/resume continues identically: OK');
}

// --- 6. Repartition invariance: same evidence, different split, same boundary.
{
  const splitA = [['sky1'], ['sky2', 'soil1'], ['soil2']];
  const splitB = [['sky1', 'sky2', 'soil1'], ['soil2']];
  const a = createFederatedRun(documents, options, { seed, partitions: splitA, evidence: { mode: 'interval', radius: 1 } });
  const b = createFederatedRun(documents, options, { seed, partitions: splitB, evidence: { mode: 'interval', radius: 1 } });
  a.sweep(3);
  b.sweep(3);
  const pa = a.pending().map((x) => x.position);
  const pb = b.pending().map((x) => x.position);
  assert.deepEqual(pa, pb, 'pending boundary moved across partitions');
  assert.deepEqual(a.assignments().map((r, d) => r.filter((_, o) => !pa.includes(positionOf(a, d, o)))),
                   b.assignments().map((r, d) => r.filter((_, o) => !pb.includes(positionOf(b, d, o)))));
  console.log('6. confirmation boundary invariant to station split: OK', JSON.stringify(pa));
}
function positionOf(run, doc, offset) { return run.layout.findIndex((c) => c.doc === doc && c.offset === offset); }

// --- 7. Shared vocabulary equals centralized whole-batch vocabulary.
{
  const fed = createFederatedRun(documents, options, { seed, partitions: [['sky1', 'soil2'], ['sky2', 'soil1']] });
  const central = createTopicChain(documents, options, { seed });
  assert.deepEqual([...fed.tokens], central.model().tokens);
  console.log('7. shared vocabulary matches centralized: OK', fed.tokens.length, 'terms');
}

console.log('ALL PROTOCOL CHECKS PASSED');
