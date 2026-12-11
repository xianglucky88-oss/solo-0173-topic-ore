import assert from 'node:assert/strict';

function close(value, expected, tolerance = 1e-8) {
  assert.ok(Math.abs(value - expected) <= tolerance, `Expected ${value} within ${tolerance} of ${expected}`);
}

import { createTopicChain, inferTopics, documentCompletion, leadingTerms, distinctTerms, topicEntropy,
  createFederatedRun, restoreFederatedRun, repartitionRun, decideCategorical, weightEvidence } from '../src/index.js';

const documents = [
  { id: 'sky1', text: 'ดาว star orbit star light orbit' },
  { id: 'sky2', text: 'orbit satellite satellite star light' },
  { id: 'soil1', text: 'root soil root seed leaf seed' },
  { id: 'soil2', text: 'leaf seed soil soil root' },
];
const options = { topics: 2, minOccurrences: 2 };
const fresh = () => createTopicChain(documents, options, { seed: 19 });
function trained() {
  const chain = fresh();
  chain.sweep(40);
  return chain.model();
}
const workflows = {
  sparse() {
    const options = { topics: 17, minOccurrences: 2 };
    const chain = createTopicChain(documents, options, { seed: 19 });
    const uninterrupted = createTopicChain(documents, options, { seed: 19 });
    chain.sweepSparse(7);
    const checkpoint = JSON.parse(JSON.stringify(chain.checkpoint()));
    const resumed = createTopicChain(documents, options, { checkpoint });
    resumed.sweepSparse(13);
    uninterrupted.sweepSparse(20);
    assert.deepEqual(resumed.checkpoint(), uninterrupted.checkpoint());
    assert.ok(resumed.audit().conserved);
    resumed.model().table.forEach((row) => close(row.reduce((a, b) => a + b, 0), 1));
    assert.ok(resumed.storage().occupiedCells < resumed.storage().denseCells);
    return { ...resumed.audit(), ...resumed.storage() };
  },
  revisions() {
    const input = [{ id: 'a', text: 'root root leaf' }, { id: 'b', text: 'leaf soil' }];
    const config = { topics: 5, minOccurrences: 2 };
    const chain = createTopicChain(input, config, { seed: 19 });
    chain.sweepSparse(3);
    const before = chain.checkpoint();
    const previous = chain.model();
    const result = chain.updateCorpus({ upsert: [{ id: 'c', text: 'soil soil bark bark' }], remove: ['b'] });
    assert.deepEqual(result, { preserved: 2, initialized: 4, discarded: 2, tokens: 6, vocabulary: 3, iteration: 3 });
    assert.deepEqual(chain.checkpoint().assignments[0], before.assignments[0].slice(0, 2));
    assert.deepEqual(previous.tokens, ['leaf', 'root']);
    assert.deepEqual(chain.model().tokens, ['bark', 'root', 'soil']);
    assert.ok(chain.audit().conserved);
    const resumed = createTopicChain(chain.sourceDocuments(), config, { checkpoint: chain.checkpoint() });
    chain.sweepSparse(5);
    resumed.sweepSparse(5);
    assert.deepEqual(chain.checkpoint(), resumed.checkpoint());
    return result;
  },
  atomic() {
    const chain = fresh();
    chain.sweepSparse(3);
    const before = chain.checkpoint();
    const source = chain.sourceDocuments();
    const snapshot = chain.model();
    assert.throws(() => chain.updateCorpus({ remove: source.map(({ id }) => id) }), RangeError);
    assert.throws(() => chain.updateCorpus({ remove: ['sky1'], upsert: [source[0]] }), RangeError);
    assert.throws(() => chain.updateCorpus({ upsert: [{ id: 'soil1', text: 42 }] }), RangeError);
    assert.deepEqual(chain.checkpoint(), before);
    assert.deepEqual(chain.sourceDocuments(), source);
    assert.deepEqual(chain.model(), snapshot);
    const unchanged = chain.updateCorpus({});
    assert.equal(unchanged.initialized, 0);
    assert.deepEqual(chain.checkpoint(), before);
    assert.ok(chain.audit().conserved);
    return { tokens: unchanged.tokens, initialized: unchanged.initialized, iteration: unchanged.iteration };
  },
  legacy() {
    const chain = fresh();
    chain.sweep(6);
    const { sourceSignature, ...saved } = chain.checkpoint();
    const legacy = { ...saved, version: 1 };
    const resumed = createTopicChain(documents, options, { checkpoint: legacy });
    resumed.sweep(4);
    chain.sweep(4);
    assert.deepEqual(resumed.checkpoint(), chain.checkpoint());
    const edited = documents.map((doc, i) => i === 0 ? { ...doc, text: doc.text.replace('ดาว', 'unseen') } : doc);
    assert.throws(() => createTopicChain(edited, options, { checkpoint: chain.checkpoint() }), RangeError);
    return { restoredVersion: resumed.checkpoint().version, iteration: resumed.checkpoint().iteration };
  },
  conservation() {
    const chain = fresh();
    for (let i = 0; i < 10; i++) {
      chain.sweep(3);
      const audit = chain.audit();
      assert.ok(audit.conserved);
      assert.equal(audit.totals.reduce((a, b) => a + b, 0), 21);
    }
    return chain.audit();
  },
  resume() {
    const source = fresh();
    source.sweep(12);
    const checkpoint = JSON.parse(JSON.stringify(source.checkpoint()));
    const resumed = createTopicChain(documents, options, { checkpoint });
    source.sweep(18);
    resumed.sweep(18);
    assert.deepEqual(resumed.checkpoint(), source.checkpoint());
    assert.throws(() => createTopicChain(documents.slice(1), options, { checkpoint }), RangeError);
    return { iterations: resumed.model().iterations, ...resumed.audit() };
  },
  posterior() {
    const chain = fresh();
    chain.sweep(12);
    const model = chain.model();
    model.table.forEach((row) => close(row.reduce((a, b) => a + b, 0), 1));
    chain.documents().forEach(({ topics }) => close(topics.reduce((a, b) => a + b, 0), 1));
    return { terms: model.tokens, documents: chain.documents() };
  },
  inference() {
    const model = trained();
    const report = inferTopics(model, 'orbit STＡR unknowable', { seed: 5 });
    assert.equal(report.known, 2);
    assert.equal(report.omitted, 1);
    close(report.topics.reduce((a, b) => a + b, 0), 1);
    return report;
  },
  completion() {
    const model = trained();
    const report = documentCompletion(model, 'root leaf', 'soil unknown', { seed: 2 });
    const index = model.tokens.indexOf('soil');
    const probability = model.table.reduce((sum, row, i) => sum + row[index] * report.topics[i], 0);
    close(report.logLikelihood, Math.log(probability));
    assert.equal(report.scored, 1);
    return report;
  },
  leading() {
    const model = trained();
    const result = leadingTerms(model, 3);
    for (const { topic, terms } of result) close(terms[0].probability, Math.max(...model.table[topic]));
    return result;
  },
  distinct() {
    const model = trained();
    const report = distinctTerms(model, 0, 3);
    const index = model.tokens.indexOf(report[0].term);
    close(report[0].logLift, Math.log(model.table[0][index] / model.table[1][index]));
    return report;
  },
  entropy() {
    const model = trained();
    const summary = topicEntropy(model);
    assert.ok(summary.every(({ entropy }) => entropy > 0 && entropy <= Math.log(model.tokens.length)));
    assert.equal(documentCompletion(model, 'unknown', 'oov').perplexity, null);
    return summary;
  },
  federatedExact() {
    // Distributed endpoints with exact aggregate evidence reproduce the dense
    // centralized sweep token-for-token without moving raw text.
    const partitions = [['sky1', 'soil1'], ['sky2'], ['soil2']];
    const central = createTopicChain(documents, options, { seed: 19 });
    central.sweep(6);
    const fed = createFederatedRun(documents, options, { seed: 19, partitions, evidence: { mode: 'exact' } });
    fed.sweep(6);
    assert.deepEqual(fed.assignments(), central.checkpoint().assignments);
    assert.equal(fed.randomState(), central.checkpoint().randomState);
    const report = fed.reconcile(0);
    assert.ok(report.matchesCentralized && report.pending === 0 && report.maxTopicWordDeviation === 0);
    return { stations: fed.stationCount, pending: report.pending, maxDeviation: report.maxTopicWordDeviation };
  },
  federatedInterval() {
    // Only closed-interval weight evidence is available: confirm draws robust to
    // every compatible weight vector and keep genuinely ambiguous tokens pending,
    // reporting which weights' precision would remove the ambiguity.
    const fed = createFederatedRun(documents, options, { seed: 19, evidence: { mode: 'interval', radius: 2 } });
    const out = fed.sweep(3);
    const report = fed.reconcile(1e-9);
    assert.ok(report.matchesCentralized, 'confirmed token disagrees with centralized truth');
    assert.equal(report.checked + report.pending, fed.layout.length);
    const sample = fed.pending()[0];
    assert.ok(sample.possible.length >= 2 && Array.isArray(sample.evidenceTopics));
    // Precise evidence arrives: replay the original random position, no redraw.
    const before = fed.randomState();
    const resolved = fed.resolvePending();
    assert.equal(fed.randomState(), before);
    assert.ok(fed.reconcile(0).matchesCentralized);
    return { rounds: out.rounds, resolved: resolved.resolved.length, remaining: resolved.remaining.length };
  },
  federatedHandoff() {
    // A text-free handoff resumes on new endpoints, then continues identically;
    // re-partitioning the same evidence leaves the confirmed/pending boundary.
    const splitA = [['sky1'], ['sky2', 'soil1'], ['soil2']];
    const fed = createFederatedRun(documents, options, { seed: 19, partitions: splitA, evidence: { mode: 'interval', radius: 1 } });
    fed.sweep(3);
    const saved = fed.handoff();
    const localDocs = Object.fromEntries(saved.names.map((name, s) =>
      [name, splitA[s].map((id) => documents.find((d) => d.id === id))]));
    const resumed = restoreFederatedRun(JSON.parse(JSON.stringify(saved)), localDocs);
    fed.sweep(2);
    resumed.sweep(2);
    assert.deepEqual(resumed.assignments(), fed.assignments());
    assert.deepEqual(resumed.randomState(), fed.randomState());
    const splitB = [['sky1', 'sky2'], ['soil1', 'soil2']];
    // Re-partition at the same handoff iteration: the confirmed/pending boundary
    // must be identical to a fresh run built directly under the new split.
    const rep = repartitionRun(JSON.parse(JSON.stringify(saved)), documents, splitB);
    const expectedBoundary = createFederatedRun(documents, options, { seed: 19, partitions: splitA, evidence: { mode: 'interval', radius: 1 } });
    expectedBoundary.sweep(3);
    assert.deepEqual(rep.pending().map((p) => p.position), expectedBoundary.pending().map((p) => p.position));
    // Both then continue in lockstep from the shared RNG position.
    fed.sweep(2);
    resumed.sweep(2);
    assert.deepEqual(resumed.assignments(), fed.assignments());
    assert.deepEqual(resumed.randomState(), fed.randomState());
    return { stations: resumed.stationCount, pendingBoundary: rep.pending().length };
  },
  federatedDecision() {
    // The pure interval-categorical decision: exact points follow the
    // centralized boundary rule; a straddling interval stays pending with the
    // disambiguating weights named.
    const exact = weightEvidence([{ approx: 0.25, lo: 0.25, hi: 0.25 }, { approx: 0.75, lo: 0.75, hi: 0.75 }]);
    assert.equal(decideCategorical(exact, 0.25).topic, 1);
    const wide = weightEvidence([{ approx: 1, lo: 0.4, hi: 1.6 }, { approx: 1, lo: 1, hi: 1 }]);
    const pending = decideCategorical(wide, 0.5);
    assert.equal(pending.status, 'pending');
    assert.deepEqual(pending.possible, [0, 1]);
    assert.ok(pending.evidenceTopics.includes(0));
    return { status: pending.status, possible: pending.possible, evidenceTopics: pending.evidenceTopics };
  },
};

const selected = process.argv[2] ?? 'all';
const names = selected === 'all' ? Object.keys(workflows) : [selected];
for (const name of names) {
  if (!Object.hasOwn(workflows, name)) throw new Error(`Unknown workflow: ${name}`);
  console.log(JSON.stringify({ workflow: name, result: workflows[name]() }));
}
