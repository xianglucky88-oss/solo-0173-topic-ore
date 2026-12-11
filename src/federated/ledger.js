import { countLedger, updateCounts } from '../counts/ledger.js';

// Federated ledgers reuse the centralized sparse count cells so a local
// rebuild and a centralized rebuild are structurally identical. Stations hold
// their own document rows plus the latest global word/topic views handed over
// by the coordinator; raw text is never required to update these cells.

// globalDocCount rows are allocated even for a single station shard so global
// document indices index directly; rows for documents owned elsewhere stay empty.
export function createLedger(globalDocCount, topicCount, width) {
  const corpus = {
    documents: Array.from({ length: globalDocCount }, () => ({ symbols: [] })),
    tokens: Array.from({ length: width }, (_, i) => i), // dense, no sparse holes
  };
  return countLedger(corpus, topicCount);
}

export { updateCounts };

// globalIndex[local] maps each local document to its global document id; when
// omitted local and global indices coincide. Rows for documents owned by other
// stations stay empty. Word rows are shared across stations (global symbol ids).
export function rebuildFromAssignments(encodedDocuments, assignments, topicCount, width, globalDocCount, globalIndex = null) {
  const ledger = createLedger(globalDocCount, topicCount, width);
  encodedDocuments.forEach(({ symbols }, local) => {
    const doc = globalIndex ? globalIndex[local] : local;
    if (assignments[local].length !== symbols.length) throw new RangeError('Assignment length mismatch');
    symbols.forEach((symbol, offset) => {
      const topic = assignments[local][offset];
      if (!Number.isInteger(topic) || topic < 0 || topic >= topicCount) throw new RangeError('Invalid assignment');
      updateCounts(ledger, doc, symbol, topic, 1);
    });
  });
  return ledger;
}

// Replace a station ledger in place with one rebuilt from its assignments,
// then remove every pending token (whose assignment is held out of live counts).
// Pending records use global document ids; globalIndex maps them to local rows.
export function reseatStationLedger(station, topicCount, width, globalDocCount, globalIndex = null) {
  const index = globalIndex ?? station.globalIndex;
  const ledger = rebuildFromAssignments(station.encoded, station.assignments, topicCount, width, globalDocCount, index);
  station.ledger.byDoc = ledger.byDoc;
  station.ledger.byWord = ledger.byWord;
  station.ledger.totals.set(ledger.totals);
  for (const record of station.pendingRecords()) {
    const local = index.indexOf(record.doc);
    updateCounts(station.ledger, record.doc, record.symbol, station.assignments[local][record.offset], -1);
  }
}

export function docView(ledger, doc) {
  return ledger.byDoc[doc];
}

export function wordView(ledger, symbol) {
  return ledger.byWord[symbol];
}

export function totalsView(ledger) {
  return ledger.totals;
}

// Interval view of integer counts: central count plus/minus an integer radius,
// clipped at zero. These are the natural form of a handoff that only promises
// a closed interval containing the true aggregate count.
export function countInterval(rowOrArray, key, radius = 0) {
  const exact = rowOrArray instanceof Map ? (rowOrArray.get(key) ?? 0) : rowOrArray[key];
  if (radius === 0) return exact;
  return { lo: Math.max(0, exact - radius), hi: exact + radius };
}

export function intervalRowView(row, topics, radius) {
  return Array.from({ length: topics }, (_, topic) => countInterval(row, topic, radius));
}
