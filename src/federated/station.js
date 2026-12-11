import { topicRandom } from '../sampler/random.js';
import { localTermFrequencies, encodeLocal } from './lexicon.js';
import { rebuildFromAssignments, updateCounts } from './ledger.js';

// A station owns a shard of documents and never exposes their text. It only
// publishes term frequencies (for the shared vocabulary), encoded symbols and
// assignment-level messages. Initial topic assignments consume a local RNG
// seeded identically on every endpoint; the resampling stream itself is a
// single shared run-level RNG walked in global token order, so the value u at a
// position never depends on how documents are partitioned.

function assemble(name, documents, tokens, config, random, seedAssignments, globalDocCount = documents.length, globalIndex = null) {
  const frequencies = localTermFrequencies(documents);
  const encoded = encodeLocal(documents, tokens);
  const width = tokens.length;
  const assignments = seedAssignments
    ? seedAssignments.map((row) => [...row])
    : encoded.map(({ symbols }) => symbols.map(() => Math.floor(random.take() * config.topics)));
  // globalIndex[local] -> global document id; build the reverse lookup.
  const index = globalIndex ?? encoded.map((_, local) => local);
  const globalToLocal = new Map(index.map((globalDoc, local) => [globalDoc, local]));
  const ledger = rebuildFromAssignments(encoded, assignments, config.topics, width, globalDocCount, index);
  const pending = new Map(); // key "globalDoc:offset" -> pending record

  const localOf = (doc) => {
    const local = globalToLocal.get(doc);
    if (local === undefined) throw new RangeError(`Station ${name} does not own document ${doc}`);
    return local;
  };
  const keyOf = (doc, offset) => `${doc}:${offset}`;

  const station = {
    name,
    encoded,
    assignments,
    ledger,
    pending,
    frequencies,
    globalIndex: index,
    owns: (doc) => globalToLocal.has(doc),

    symbolAt(doc, offset) {
      return encoded[localOf(doc)].symbols[offset];
    },

    removeOld(doc, offset) {
      const local = localOf(doc);
      const old = assignments[local][offset];
      updateCounts(ledger, doc, encoded[local].symbols[offset], old, -1);
      return old;
    },

    commit(doc, offset, topic) {
      const local = localOf(doc);
      updateCounts(ledger, doc, encoded[local].symbols[offset], topic, 1);
      assignments[local][offset] = topic;
    },

    markPending(record) {
      if (!globalToLocal.has(record.doc)) throw new RangeError('Pending token belongs to another station');
      pending.set(keyOf(record.doc, record.offset), record);
    },

    resolvePending(doc, offset, topic) {
      const record = pending.get(keyOf(doc, offset));
      if (!record) throw new RangeError('No pending token at this position');
      pending.delete(keyOf(doc, offset));
      const local = localOf(doc);
      updateCounts(ledger, doc, encoded[local].symbols[offset], topic, 1);
      assignments[local][offset] = topic;
      return record;
    },

    pendingRecords() {
      return [...pending.values()];
    },

    isPending(doc, offset) {
      return pending.has(keyOf(doc, offset));
    },

    // Serialize only non-text state: assignments (local rows) and pending
    // records (global indices). Pending records carry the original u so another
    // endpoint continues from the same random position without re-drawing.
    handoff() {
      return {
        name,
        globalIndex: [...index],
        assignments: assignments.map((row) => [...row]),
        pending: [...pending.values()].map(({ doc, offset, symbol, u, old, truthTopic, evidence, exactEvidence, decision }) =>
          ({ doc, offset, symbol, u, old, truthTopic, evidence, exactEvidence, decision })),
      };
    },
  };
  return Object.freeze(station);
}

export function createStation(name, documents, tokens, config, seed, globalDocCount, globalIndex, seedAssignments = null) {
  return assemble(name, documents, tokens, config, topicRandom(seed), seedAssignments, globalDocCount, globalIndex);
}

// Rehydrate a station on a new endpoint from a handoff plus the same local
// documents and shared vocabulary. Pending positions keep their old assignment
// removed from the live counts and retain the original u; nothing is re-drawn.
export function restoreStation(name, documents, tokens, config, saved, globalDocCount, globalIndex) {
  const index = globalIndex ?? saved.globalIndex;
  const station = assemble(name, documents, tokens, config, topicRandom(1), saved.assignments, globalDocCount, index);
  for (const record of saved.pending) {
    const { doc, offset, symbol } = record;
    const local = station.globalIndex.indexOf(doc);
    if (station.encoded[local].symbols[offset] !== symbol) throw new RangeError('Pending token no longer matches corpus');
    updateCounts(station.ledger, doc, symbol, station.assignments[local][offset], -1);
    station.pending.set(`${doc}:${offset}`, { ...record });
  }
  return station;
}
