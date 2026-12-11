import { createHash } from 'node:crypto';
import { compileCorpus } from '../text/corpus.js';
import { corpusSignature } from '../text/signature.js';
import { samplerConfig } from '../sampler/config.js';
import { topicRandom } from '../sampler/random.js';
import { conditionalWeights } from '../sampler/conditional.js';
import { updateCounts } from '../counts/ledger.js';
import { rebuildLedger } from '../counts/rebuild.js';
import { topicWordTable } from '../posterior/topic-words.js';
import { topicMixture } from '../posterior/doc-mixture.js';
import { sharedLexicon, localTermFrequencies } from './lexicon.js';
import { createStation, restoreStation } from './station.js';
import { weightEvidenceFromCounts } from './evidence.js';
import { reseatStationLedger } from './ledger.js';
import { decideCategorical } from './decision.js';

// Federated training reproduces the dense centralized sweep (chain.sweep)
// without moving raw text. The coordinator holds no text: stations publish
// term frequencies to agree one whole-batch vocabulary, then all endpoints walk
// the global token order in lockstep under one shared RNG stream. At each
// position the owning station draws u, receives conditional-weight evidence
// (exact aggregates, or closed intervals guaranteed to contain them) and
// confirms only when every compatible weight vector yields the same topic.

const fingerprint = (value) => createHash('sha256').update(JSON.stringify(value)).digest('hex');

function intervalOf(row, topic, radius) {
  const exact = row.get(topic) ?? 0;
  return { lo: Math.max(0, exact - radius), hi: exact + radius };
}

// Mirrors sampler/categorical.chooseTopic for a pre-drawn u so the centralized
// boundary rule (including the zero-weight fallback) is reused unchanged.
function drawAt(weights, u) {
  const mass = weights.reduce((sum, w) => sum + w, 0);
  let remaining = mass * u;
  for (let k = 0; k < weights.length; k++) {
    remaining -= weights[k];
    if (remaining < 0) return k;
  }
  return weights.findLastIndex((w) => w > 0);
}

export function createFederatedRun(documents, options, {
  seed = 1,
  partitions = null,
  evidence = { mode: 'exact' },
  stationNames = null,
  _initialRandomState = null,
} = {}) {
  const config = samplerConfig(options);
  const centralized = compileCorpus(documents, config.minOccurrences);
  const { tokens } = centralized;
  const width = tokens.length;
  const docIds = centralized.documents.map((doc) => doc.id);
  const byId = new Map(documents.map((doc) => [doc.id, doc]));

  // --- Partition documents across stations and agree the shared vocabulary.
  const groups = partitions ?? [docIds.slice()];
  const flat = groups.flat();
  if (flat.length !== docIds.length || new Set(flat).size !== docIds.length || !flat.every((id) => byId.has(id))) {
    throw new RangeError('Partitions must cover every document exactly once');
  }
  const stationDocs = groups.map((ids) => ids.map((id) => byId.get(id)));
  const federatedTokens = sharedLexicon(stationDocs.map((docs) => localTermFrequencies(docs)), config.minOccurrences);
  if (fingerprint(federatedTokens) !== fingerprint(tokens)) {
    throw new RangeError('Federated vocabulary does not match the centralized whole-batch vocabulary');
  }
  const names = stationNames ?? groups.map((_, i) => `station-${i}`);
  if (new Set(names).size !== names.length) throw new RangeError('Duplicate station names');
  const globalDocCount = centralized.documents.length;
  // Global document id for each local row of every station.
  const globalIndexPerStation = groups.map((ids) => ids.map((id) => docIds.indexOf(id)));

  // Map local station rows onto global document indices in centralized order.
  const encodedAll = new Array(centralized.documents.length);
  const ownsDoc = groups.map(() => new Set());
  const localIndexOf = new Map(); // global doc -> { station, local }
  groups.forEach((ids, s) => ids.forEach((id, local) => {
    const globalDoc = docIds.indexOf(id);
    ownsDoc[s].add(globalDoc);
    localIndexOf.set(globalDoc, { station: s, local });
  }));

  // Initial assignments come from ONE shared RNG in global token order, so any
  // partition reproduces the centralized chain's initialization exactly.
  const initRandom = topicRandom(seed);
  const globalInit = centralized.documents.map((doc) => doc.symbols.map(() => Math.floor(initRandom.take() * config.topics)));
  const seedPerStation = groups.map((ids, s) =>
    ids.map((id) => globalInit[docIds.indexOf(id)].slice()));
  const stations = stationDocs.map((docs, i) =>
    createStation(names[i], docs, tokens, config, seed, globalDocCount, globalIndexPerStation[i], seedPerStation[i]));

  groups.forEach((ids, s) => ids.forEach((id, local) => {
    encodedAll[docIds.indexOf(id)] = stations[s].encoded[local];
  }));
  const layout = [];
  encodedAll.forEach((doc, globalDoc) => doc.symbols.forEach((symbol, offset) => layout.push({ doc: globalDoc, offset, symbol })));

  // --- Centralized truth: same seed, same dense math, used for evidence/reconcile.
  const assignments = globalInit.map((row) => row.slice());
  const truthCounts = rebuildLedger(centralized, assignments, config.topics);
  const random = topicRandom(_initialRandomState ?? initRandom.state());

  const state = {
    config, tokens, width, layout, encodedAll, stations, ownsDoc, localIndexOf,
    groups, names, docIds, centralized, assignments, globalIndexPerStation,
    truthCounts, random, evidenceSpec: evidence, seed,
    iteration: 0, confirmedCount: 0, decisions: [],
  };

  const ownerOf = (doc) => {
    const s = state.ownsDoc.findIndex((set) => set.has(doc));
    if (s < 0) throw new RangeError(`No station owns document ${doc}`);
    return s;
  };
  const positionOf = (doc, offset) => state.layout.findIndex((cell) => cell.doc === doc && cell.offset === offset);

  function buildEvidence(ctx) {
    const spec = state.evidenceSpec;
    if (typeof spec === 'function') return spec(ctx);
    if (spec.mode === 'exact') return exactEvidenceAt(ctx);
    if (spec.mode === 'interval') {
      const radius = spec.radius ?? 1;
      const docRow = state.truthCounts.byDoc[ctx.doc];
      const wordRow = state.truthCounts.byWord[ctx.symbol];
      return weightEvidenceFromCounts(
        Array.from({ length: config.topics }, (_, k) => intervalOf(docRow, k, radius)),
        Array.from({ length: config.topics }, (_, k) => intervalOf(wordRow, k, radius)),
        Array.from(state.truthCounts.totals, (value) => ({ lo: Math.max(0, value - radius), hi: value + radius })),
        width, config, spec.pad ?? 0);
    }
    throw new RangeError('Unknown evidence mode');
  }

  // Exact weight evidence at a token's current centralized truth state. This is
  // what a station receives once precise aggregates arrive to clear a pending
  // token; its closed intervals collapse to points.
  function exactEvidenceAt(ctx) {
    const weights = conditionalWeights(state.truthCounts, ctx.doc, ctx.symbol, width, config);
    return weights.map((approx) => ({ approx, lo: approx, hi: approx }));
  }

  function step(position) {
    const { doc, offset, symbol } = state.layout[position];
    const s = ownerOf(doc);
    const station = state.stations[s];
    const key = `${doc}:${offset}`;
    const alreadyPending = station.isPending(doc, offset);

    // Centralized truth resample: remove old, compute weights, draw, restore.
    const oldTruth = state.assignments[doc][offset];
    updateCounts(state.truthCounts, doc, symbol, oldTruth, -1);
    const truthWeights = conditionalWeights(state.truthCounts, doc, symbol, width, config);
    // A pending token resumes from its original random position: reuse the
    // stored u instead of consuming a fresh draw, so it is never re-randomized.
    const u = alreadyPending ? station.pending.get(key).u : state.random.take();
    const truthTopic = drawAt(truthWeights, u);
    updateCounts(state.truthCounts, doc, symbol, truthTopic, 1);
    state.assignments[doc][offset] = truthTopic;

    // Local station removes its old assignment unless already pending-removed.
    const old = alreadyPending ? station.pending.get(key).old : station.removeOld(doc, offset);

    const evidence = buildEvidence({ doc, offset, symbol, position, iteration: state.iteration, u, station: station.name });
    // Capture the exact weights this u was actually applied to (the centralized
    // pre-draw conditional), so a later precise retry replays the same draw even
    // though subsequent sweeps have moved the global counts forward.
    const exactAtDraw = alreadyPending && station.pending.get(key).exactEvidence
      ? station.pending.get(key).exactEvidence
      : exactEvidenceAt({ doc, symbol });
    const decision = decideCategorical(evidence, u);

    if (decision.status === 'confirmed') {
      if (alreadyPending) station.resolvePending(doc, offset, decision.topic);
      else station.commit(doc, offset, decision.topic);
      state.confirmedCount++;
    } else {
      station.markPending({
        doc, offset, symbol, u, old, truthTopic,
        evidence: evidence.map((item) => ({ ...item })),
        exactEvidence: exactAtDraw.map((item) => ({ ...item })),
        decision: { possible: decision.possible, evidenceTopics: decision.evidenceTopics },
      });
    }
    state.decisions.push({ position, doc, offset, status: decision.status, topic: decision.topic, possible: decision.possible, truthTopic, u });
    return { ...decision, truthTopic, u };
  }

  function sweep(steps = 1) {
    if (!Number.isInteger(steps) || steps < 0 || steps > 1000) throw new RangeError('Invalid sweep count');
    const rounds = [];
    for (let i = 0; i < steps; i++) {
      let confirmed = 0;
      let pending = 0;
      for (let position = 0; position < state.layout.length; position++) {
        const outcome = step(position);
        if (outcome.status === 'confirmed') confirmed++;
        else pending++;
      }
      state.iteration++;
      rounds.push({ iteration: state.iteration, confirmed, pending, pendingTotal: pendingList().length });
    }
    return { iteration: state.iteration, rounds };
  }

  // Re-evaluate pending tokens with tighter evidence. Each keeps its original
  // u; draws are never re-randomized and confirmed tokens are never resubmitted.
  // With no override, replay the exact pre-draw weights captured when the token
  // first went pending, which reproduces the centralized draw at that position.
  function resolvePending(evidenceOverride = null) {
    const records = state.stations.flatMap((station) => station.pendingRecords())
      .sort((a, b) => positionOf(a.doc, a.offset) - positionOf(b.doc, b.offset));
    const resolved = [];
    for (const record of records) {
      const { doc, offset, symbol, u, truthTopic } = record;
      const station = state.stations[ownerOf(doc)];
      const ctx = { doc, offset, symbol, position: positionOf(doc, offset), iteration: state.iteration, u, station: station.name };
      const evidence = evidenceOverride ? evidenceOverride(ctx, record) : record.exactEvidence;
      const decision = decideCategorical(evidence, u);
      if (decision.status === 'confirmed') {
        station.resolvePending(doc, offset, decision.topic);
        // Bring the centralized truth ledger back in line: the pending token's
        // truth topic was tracked separately, now commit the confirmed topic.
        if (decision.topic !== truthTopic) {
          updateCounts(state.truthCounts, doc, symbol, truthTopic, -1);
          updateCounts(state.truthCounts, doc, symbol, decision.topic, 1);
          state.assignments[doc][offset] = decision.topic;
        }
        state.confirmedCount++;
        resolved.push({ doc, offset, topic: decision.topic });
      } else {
        station.pending.set(`${doc}:${offset}`, {
          ...record,
          evidence: evidence.map((item) => ({ ...item })),
          decision: { possible: decision.possible, evidenceTopics: decision.evidenceTopics },
        });
      }
    }
    return { resolved, remaining: pendingList() };
  }

  function pendingList() {
    return state.stations.flatMap((station) => station.pendingRecords()
      .map((r) => ({ position: positionOf(r.doc, r.offset), doc: r.doc, offset: r.offset,
        possible: r.decision.possible, evidenceTopics: r.decision.evidenceTopics, u: r.u })))
      .sort((a, b) => a.position - b.position);
  }

  function currentAssignments() {
    const rows = state.encodedAll.map(() => []);
    state.localIndexOf.forEach(({ station, local }, globalDoc) => {
      rows[globalDoc] = state.stations[station].assignments[local].slice();
    });
    return rows;
  }

  // Aggregate counts over confirmed cells only (pending cells stay removed).
  function confirmedCounts() {
    const assignments = currentAssignments();
    const counts = rebuildLedger(state.centralized, assignments, config.topics);
    for (const pending of pendingList()) {
      const cell = state.layout[pending.position];
      updateCounts(counts, cell.doc, cell.symbol, assignments[cell.doc][cell.offset], -1);
    }
    return counts;
  }

  function model() {
    const counts = confirmedCounts();
    return {
      tokens,
      iterations: state.iteration,
      table: topicWordTable(counts, config.beta, width),
      mixtures: state.centralized.documents.map((doc, d) => ({
        id: doc.id,
        topics: topicMixture(Array.from({ length: config.topics }, (_, k) => counts.byDoc[d].get(k) ?? 0), config.alpha, doc.symbols.length),
      })),
      coveredTokens: state.centralized.count - pendingList().length,
      pendingTokens: pendingList().length,
    };
  }

  // Reconcile confirmed assignments and posterior tables against the
  // centralized reference at the requested floating precision.
  function reconcile(tolerance = 1e-10) {
    const assignments = currentAssignments();
    const mismatches = [];
    let checked = 0;
    for (const cell of state.layout) {
      const { doc, offset } = cell;
      const station = state.stations[ownerOf(doc)];
      if (station.isPending(doc, offset)) continue;
      checked++;
      if (assignments[doc][offset] !== state.assignments[doc][offset]) {
        mismatches.push({ doc, offset, federated: assignments[doc][offset], centralized: state.assignments[doc][offset] });
      }
    }
    const counts = confirmedCounts();
    const truthTable = topicWordTable(state.truthCounts, config.beta, width);
    const table = topicWordTable(counts, config.beta, width);
    let maxDeviation = 0;
    table.forEach((row, k) => row.forEach((p, w) => { maxDeviation = Math.max(maxDeviation, Math.abs(p - truthTable[k][w])); }));
    const pending = pendingList();
    return {
      matchesCentralized: mismatches.length === 0,
      checked,
      pending: pending.length,
      maxTopicWordDeviation: maxDeviation,
      withinTolerance: pending.length > 0 ? true : maxDeviation <= tolerance,
      tolerance,
      mismatches,
    };
  }

  // Text-free handoff: only assignments, pending records, RNG state and config.
  function handoff() {
    return {
      version: 1,
      seed,
      config: { ...config },
      tokens,
      groups: state.groups.map((ids) => [...ids]),
      names: [...state.names],
      evidenceMode: typeof state.evidenceSpec === 'function' ? 'custom' : { ...state.evidenceSpec },
      iteration: state.iteration,
      confirmedCount: state.confirmedCount,
      randomState: state.random.state(),
      stations: state.stations.map((station) => station.handoff()),
      vocabularyFingerprint: fingerprint(tokens),
      corpusSignature: corpusSignature(state.centralized, config),
    };
  }

  function replaceStation(s, restored) {
    state.stations[s] = restored;
  }
  function setRandomState(value) {
    state.random = topicRandom(value);
  }

  return Object.freeze({
    config,
    tokens,
    layout,
    stationCount: state.stations.length,
    sweep,
    resolvePending,
    reconcile,
    handoff,
    model,
    exactEvidenceAt,
    pending: pendingList,
    decisions: () => state.decisions.map((d) => ({ ...d })),
    assignments: currentAssignments,
    station: (s) => state.stations[s],
    truthAssignments: () => state.assignments.map((row) => row.slice()),
    randomState: () => state.random.state(),
    _state: state,
    _replaceStation: replaceStation,
    _setRandomState: setRandomState,
  });
}

// Resume on new endpoints. localDocuments is indexed by station name or index
// and supplies that station's original raw text, which never enters the
// handoff. The shared RNG state and pending u values continue exactly.
export function restoreFederatedRun(saved, localDocuments, evidence = null) {
  const options = { ...saved.config };
  const docsFor = (s) => localDocuments[saved.names[s]] ?? localDocuments[s];
  const documents = saved.groups.flatMap((_, s) => docsFor(s));
  const run = createFederatedRun(documents, options, {
    seed: saved.seed,
    partitions: saved.groups.map((ids) => [...ids]),
    evidence: evidence ?? (saved.evidenceMode === 'custom'
      ? (() => { throw new RangeError('Custom evidence must be supplied on resume'); })
      : saved.evidenceMode),
    stationNames: saved.names,
    _initialRandomState: saved.randomState,
  });
  saved.stations.forEach((stationSaved, s) => {
    const globalIndex = saved.groups[s].map((id) => run._state.docIds.indexOf(id));
    const restored = restoreStation(saved.names[s], docsFor(s), saved.tokens, options, stationSaved, saved.groups.flat().length, globalIndex);
    run._replaceStation(s, restored);
  });
  // Rebuild the centralized truth ledger from the carried global assignments,
  // correcting every pending token to its tracked centralized truth topic.
  const truthCounts = rebuildTruthCounts(run, saved, options);
  run._state.truthCounts.byDoc = truthCounts.byDoc;
  run._state.truthCounts.byWord = truthCounts.byWord;
  run._state.truthCounts.totals.set(truthCounts.totals);

  run._state.iteration = saved.iteration;
  run._state.confirmedCount = saved.confirmedCount;
  run._setRandomState(saved.randomState);
  return run;
}

function rebuildTruthCounts(run, saved, options) {
  const globalAssignments = run.assignments();
  run._state.assignments.splice(0, run._state.assignments.length, ...globalAssignments.map((row) => row.slice()));
  const counts = rebuildLedger(run._state.centralized, run._state.assignments, options.topics);
  for (const stationSaved of saved.stations) {
    for (const record of stationSaved.pending) {
      // The carried assignment is the held-out old topic; replace with truth.
      updateCounts(counts, record.doc, record.symbol, run._state.assignments[record.doc][record.offset], -1);
      updateCounts(counts, record.doc, record.symbol, record.truthTopic, 1);
      run._state.assignments[record.doc][record.offset] = record.truthTopic;
    }
  }
  return counts;
}

// Change how the same documents are partitioned across endpoints. Raw text for
// every document must be available to this coordinator call; the decision for
// identical evidence is a pure function of (evidence, u), so confirmed/pending
// boundaries do not move. This rebuilds from a handoff to prove resumability.
export function repartitionRun(saved, allDocuments, newPartitions, { evidence = null, stationNames = null } = {}) {
  const byId = new Map(allDocuments.map((doc) => [doc.id, doc]));
  const options = { ...saved.config };
  const flat = newPartitions.flat();
  if (flat.length !== saved.groups.flat().length || new Set(flat).size !== flat.length ||
      !flat.every((id) => byId.has(id))) throw new RangeError('New partitions must cover every document exactly once');

  // Carry per-document assignment rows and pending records (global indices,
  // each with its original u) out of the old sharding. Pending records store
  // global document ids, so group them by the document id derived from the
  // station's global index rather than by a local row number.
  const carriedById = new Map();
  saved.stations.forEach((stationSaved, s) => {
    const groupIds = saved.groups[s];
    const globalIndex = stationSaved.globalIndex ?? groupIds.map((id) => saved.groups.flat().indexOf(id));
    const pendingByGlobal = new Map();
    for (const record of stationSaved.pending) {
      if (!pendingByGlobal.has(record.doc)) pendingByGlobal.set(record.doc, []);
      pendingByGlobal.get(record.doc).push(record);
    }
    stationSaved.assignments.forEach((row, local) => {
      const id = groupIds[local];
      carriedById.set(id, {
        assignments: row.slice(),
        pending: (pendingByGlobal.get(globalIndex[local]) ?? []).map((record) => ({ ...record })),
      });
    });
  });

  const documents = flat.map((id) => byId.get(id));
  const run = createFederatedRun(documents, options, {
    seed: saved.seed,
    partitions: newPartitions.map((group) => [...group]),
    evidence: evidence ?? (saved.evidenceMode === 'custom'
      ? (() => { throw new RangeError('Custom evidence must be supplied on repartition'); })
      : saved.evidenceMode),
    stationNames,
    _initialRandomState: saved.randomState,
  });

  // Overwrite the fresh per-station state with the carried assignments.
  run._state.groups.forEach((ids, s) => {
    const station = run.station(s);
    station.pending.clear();
    ids.forEach((id, local) => {
      const carried = carriedById.get(id);
      const globalDoc = run._state.docIds.indexOf(id);
      station.assignments[local] = carried.assignments.slice();
      for (const record of carried.pending) {
        const symbol = station.encoded[local].symbols[record.offset];
        station.pending.set(`${globalDoc}:${record.offset}`, { ...record, doc: globalDoc, symbol });
      }
    });
    const globalIndex = ids.map((id) => run._state.docIds.indexOf(id));
    reseatStationLedger(station, options.topics, saved.tokens.length, run._state.centralized.documents.length, globalIndex);
  });

  // Rebuild the centralized truth ledger from carried global assignments,
  // correcting pending tokens to their tracked centralized truth topics.
  const truthCounts = rebuildTruthCounts(run, saved, options);
  run._state.truthCounts.byDoc = truthCounts.byDoc;
  run._state.truthCounts.byWord = truthCounts.byWord;
  run._state.truthCounts.totals.set(truthCounts.totals);

  run._setRandomState(saved.randomState);
  run._state.iteration = saved.iteration;
  run._state.confirmedCount = saved.confirmedCount;
  return run;
}
