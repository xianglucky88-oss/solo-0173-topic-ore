import assert from 'node:assert/strict';

function close(value, expected, tolerance = 1e-8) {
  assert.ok(Math.abs(value - expected) <= tolerance, `Expected ${value} within ${tolerance} of ${expected}`);
}

import { createTopicChain, inferTopics, documentCompletion, leadingTerms, distinctTerms, topicEntropy } from '../src/index.js';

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
};

const selected = process.argv[2] ?? 'all';
const names = selected === 'all' ? Object.keys(workflows) : [selected];
for (const name of names) {
  if (!Object.hasOwn(workflows, name)) throw new Error(`Unknown workflow: ${name}`);
  console.log(JSON.stringify({ workflow: name, result: workflows[name]() }));
}
