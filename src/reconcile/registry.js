import { mkdirSync, writeFileSync, appendFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { ReconciliationError, hashCanonical } from './util.js';
import { normalizeVocabulary, normalizeTraining, reconcileTrainings } from './report.js';
import { normalizeCountProblem, findFirstTable } from './transport.js';
import { diffReports, queryReconciliationChange } from './diff.js';

const GRADE_PROVISIONAL = 'provisional';
const GRADE_VERIFIED = 'verified';

function safePathPart(value) {
  return String(value ?? 'unknown').replace(/[^A-Za-z0-9_.-]+/g, '_').slice(0, 120) || 'unknown';
}

/**
 * Append-only local vault for station originals, token assignments and full
 * station count tables.  The reconciliation engine only consumes admitted
 * aggregate cells; source artifacts stay under this local directory.
 */
export class LocalEvidenceVault {
  constructor(rootDirectory) {
    this.rootDirectory = rootDirectory;
    mkdirSync(rootDirectory, { recursive: true });
  }

  writeJson(relativePath, payload) {
    const target = join(this.rootDirectory, ...relativePath.map(safePathPart));
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, `${JSON.stringify(payload, null, 2)}\n`, 'utf8');
    return target;
  }

  saveEvent(event) {
    return this.writeJson(
      ['raw', event.trainingId, event.siteId ?? 'unknown', event.checkpointId ?? 'unknown', `${safePathPart(event.id)}.json`],
      event.raw ?? event,
    );
  }

  saveAssignments(payload) {
    return this.writeJson(
      ['assignments', payload.trainingId, payload.siteId ?? 'unknown', payload.checkpointId ?? 'unknown', `${safePathPart(payload.documentId ?? 'tokens')}.json`],
      payload,
    );
  }

  saveStationTable(payload) {
    return this.writeJson(
      ['station-tables', payload.trainingId, payload.siteId ?? 'unknown', payload.checkpointId ?? 'unknown', 'complete-count-table.json'],
      payload,
    );
  }

  saveCheckpoint(checkpoint) {
    return this.writeJson(['checkpoints', checkpoint.trainingId, checkpoint.siteId, `${safePathPart(checkpoint.id)}.json`], checkpoint.raw ?? checkpoint);
  }

  appendLog(record) {
    const target = join(this.rootDirectory, 'evidence-log.jsonl');
    appendFileSync(target, `${JSON.stringify(record)}\n`, 'utf8');
    return target;
  }
}

function eventGrade(event, checkpoint) {
  const explicit = event.evidenceGrade ?? event.grade;
  if (explicit === GRADE_PROVISIONAL || explicit === GRADE_VERIFIED) return explicit;
  const kind = String(event.kind ?? event.authority ?? '');
  if (kind.includes('verified') || kind.includes('correction') || kind === 'checkpoint') return GRADE_VERIFIED;
  if (kind.includes('provisional') || kind.includes('tentative')) return GRADE_PROVISIONAL;
  return checkpoint?.verified ? GRADE_VERIFIED : GRADE_PROVISIONAL;
}

function canonicalReportForComparison(report) {
  const clone = JSON.parse(JSON.stringify(report));
  delete clone.generatedAt;
  return clone;
}

/**
 * Stateful evidence registry and report session.  It validates references and
 * conflicts, records reasons/sources, implements verified-checkpoint
 * correction precedence, and retains the last successfully published report.
 */
export class EvidenceReconciliationSession {
  constructor(input = {}, options = {}) {
    this.options = options;
    this.reportOptions = options.reportOptions ?? options;
    this.vault = options.vault ?? null;
    this.vocabulary = normalizeVocabulary(input.vocabulary);
    this.referenceTrainingId = input.referenceTrainingId ?? input.trainings?.[0]?.id ?? null;
    if (!this.referenceTrainingId) throw new ReconciliationError('MISSING_REFERENCE', 'referenceTrainingId is required');

    this.trainings = new Map();
    for (const rawTraining of input.trainings ?? []) {
      const training = normalizeTraining(rawTraining, this.trainings.size, this.vocabulary.length, input.topics ?? null);
      this.trainings.set(training.id, training);
    }
    if (!this.trainings.has(this.referenceTrainingId)) {
      throw new ReconciliationError('UNKNOWN_REFERENCE_TRAINING', `Reference training ${this.referenceTrainingId} is not registered`);
    }

    this.checkpoints = new Map();
    for (const checkpoint of input.checkpoints ?? []) this.registerCheckpoint(checkpoint);

    this.receivedEvents = new Map();
    this.effective = new Map();
    this.rejections = [];
    this.batches = [];
    this.reportHistory = [];
    this.lastReport = null;
    this.lastReceipt = null;

    if (Array.isArray(input.evidence) && input.evidence.length > 0) {
      this.ingest(input.evidence, { batchId: input.initialBatchId ?? 'initial-evidence' });
    } else {
      this.refreshReport({ batchId: 'empty' });
    }
  }

  registerCheckpoint(checkpoint) {
    if (!checkpoint || typeof checkpoint.id !== 'string' || !checkpoint.id) {
      throw new ReconciliationError('INVALID_CHECKPOINT', 'Checkpoint requires a string id');
    }
    const trainingId = checkpoint.trainingId ?? checkpoint.training;
    if (!this.trainings.has(trainingId)) {
      throw new ReconciliationError('UNKNOWN_CHECKPOINT_TRAINING', `Checkpoint ${checkpoint.id} references unknown training ${trainingId}`, { checkpointId: checkpoint.id, trainingId });
    }
    if (typeof checkpoint.siteId !== 'string' || !checkpoint.siteId) {
      throw new ReconciliationError('INVALID_CHECKPOINT_SITE', `Checkpoint ${checkpoint.id} requires siteId`);
    }
    const normalized = {
      id: checkpoint.id,
      trainingId,
      siteId: checkpoint.siteId,
      iteration: Number.isInteger(checkpoint.iteration) ? checkpoint.iteration : null,
      phase: checkpoint.phase ?? 'ended',
      status: checkpoint.status ?? 'ended',
      verified: Boolean(checkpoint.verified ?? checkpoint.status === 'verified-end' ?? checkpoint.phase === 'verified-end'),
      verifiedAt: checkpoint.verifiedAt ?? null,
      endedAt: checkpoint.endedAt ?? null,
      source: checkpoint.source ?? { type: 'checkpoint-registration', id: checkpoint.id },
      raw: checkpoint.raw ?? null,
    };
    if (normalized.status === 'running' || normalized.phase === 'running') {
      throw new ReconciliationError('CHECKPOINT_NOT_ENDED', `Checkpoint ${checkpoint.id} is not an ended checkpoint`);
    }
    this.checkpoints.set(normalized.id, normalized);
    if (this.vault?.saveCheckpoint) this.vault.saveCheckpoint(normalized);
    return normalized;
  }

  verifyCheckpoint(checkpointId, patch = {}) {
    const checkpoint = this.checkpoints.get(checkpointId);
    if (!checkpoint) throw new ReconciliationError('UNKNOWN_CHECKPOINT', `Unknown checkpoint ${checkpointId}`, { checkpointId });
    checkpoint.verified = true;
    checkpoint.verifiedAt = patch.verifiedAt ?? new Date().toISOString();
    Object.assign(checkpoint, patch);
    this.checkpoints.set(checkpointId, checkpoint);
    if (this.vault?.saveCheckpoint) this.vault.saveCheckpoint(checkpoint);
    return checkpoint;
  }

  rejection(partial) {
    const rejection = {
      id: `rejection-${this.rejections.length + 1}`,
      code: partial.code,
      reason: partial.reason ?? partial.message,
      message: partial.message,
      evidenceId: partial.evidenceId ?? null,
      batchId: partial.batchId ?? null,
      sources: partial.sources ?? [],
      receivedAt: partial.receivedAt ?? new Date().toISOString(),
      details: partial.details ?? {},
    };
    this.rejections.push(rejection);
    if (this.vault?.appendLog) this.vault.appendLog({ type: 'rejection', ...rejection });
    return rejection;
  }

  resolveWord(event) {
    if (Number.isInteger(event.wordIndex) && event.wordIndex >= 0 && event.wordIndex < this.vocabulary.length) {
      return event.wordIndex;
    }
    const term = event.word ?? event.term;
    const index = this.vocabulary.indexOf(term);
    if (index < 0) {
      throw new ReconciliationError('UNKNOWN_WORD', `Word ${String(term)} is outside the shared vocabulary`, { word: term, vocabulary: this.vocabulary });
    }
    return index;
  }

  validateCandidateProblem(candidateMap) {
    const byTraining = new Map();
    for (const constraint of candidateMap.values()) {
      if (!byTraining.has(constraint.trainingId)) byTraining.set(constraint.trainingId, []);
      byTraining.get(constraint.trainingId).push(constraint);
    }
    for (const [trainingId, cells] of byTraining) {
      const training = this.trainings.get(trainingId);
      const fixed = Array.from({ length: training.topics }, () => new Array(this.vocabulary.length).fill(null));
      for (const cell of cells) fixed[cell.topic][cell.wordIndex] = cell.count;
      const problem = normalizeCountProblem({
        topics: training.topics,
        vocabularySize: this.vocabulary.length,
        topicTotals: training.confirmed.topicTotals,
        wordTotals: training.confirmed.wordTotals,
        fixedMatrix: fixed,
      });
      if (!findFirstTable(problem)) {
        throw new ReconciliationError('INFEASIBLE_EVIDENCE',
          `Evidence for training ${trainingId} is jointly incompatible with confirmed margins and other admitted evidence`,
          { trainingId });
      }
    }
  }

  ingestOne(rawEvent, batchId) {
    const receivedAt = rawEvent.receivedAt ?? new Date().toISOString();
    const event = { ...rawEvent };
    if (!event.id) event.id = `evidence-${hashCanonical(event).slice(0, 16)}`;

    const priorRecord = this.receivedEvents.get(event.id);
    if (priorRecord) {
      if (hashCanonical(priorRecord.raw) === hashCanonical(event)) {
        return { action: 'duplicate', evidenceId: event.id };
      }
      return { rejected: this.rejection({
        code: 'DUPLICATE_EVIDENCE_ID', evidenceId: event.id, batchId, receivedAt,
        reason: '同一证据编号携带了不同载荷；不能覆盖已登记原文。',
        message: 'Duplicate evidence id with different payload',
        sources: [{ type: 'evidence-record', evidenceId: event.id, firstReceivedAt: priorRecord.receivedAt }],
      }) };
    }

    const record = { id: event.id, batchId, receivedAt, raw: event, status: 'received' };
    this.receivedEvents.set(event.id, record);

    if (this.vault?.saveEvent) {
      try { this.vault.saveEvent({ ...event, id: event.id }); }
      catch { /* adjudication remains in memory even if local write fails */ }
    }
    if (event.assignments && this.vault?.saveAssignments) {
      try { this.vault.saveAssignments({ ...event.assignments, trainingId: event.trainingId, siteId: event.siteId, checkpointId: event.checkpointId }); }
      catch { /* local storage failure is not an evidence conflict */ }
    }
    if (event.stationTable && this.vault?.saveStationTable) {
      try { this.vault.saveStationTable({ trainingId: event.trainingId, siteId: event.siteId, checkpointId: event.checkpointId, table: event.stationTable }); }
      catch { /* local storage failure is not an evidence conflict */ }
    }

    const training = this.trainings.get(event.trainingId);
    if (!training) {
      record.status = 'rejected';
      return { rejected: this.rejection({
        code: 'UNKNOWN_TRAINING', evidenceId: event.id, batchId, receivedAt,
        reason: '证据引用了未登记或错误的训练；不能计入任何已确认训练。',
        message: `Unknown trainingId ${event.trainingId}`,
        sources: [{ type: 'evidence', evidenceId: event.id, field: 'trainingId', value: event.trainingId },
          { type: 'registered-training-ids', values: [...this.trainings.keys()] }],
      }) };
    }

    let wordIndex;
    try {
      wordIndex = this.resolveWord(event);
    } catch (error) {
      record.status = 'rejected';
      return { rejected: this.rejection({ code: error.code, message: error.message, evidenceId: event.id, batchId, receivedAt,
        reason: '证据词项不在共同词表中。',
        sources: [{ type: 'evidence', evidenceId: event.id, field: 'word', value: event.word ?? event.term }] }) };
    }

    if (!Number.isInteger(event.topic) || event.topic < 0 || event.topic >= training.topics) {
      record.status = 'rejected';
      return { rejected: this.rejection({
        code: 'INVALID_TOPIC', evidenceId: event.id, batchId, receivedAt,
        reason: '主题下标超出该训练的主题数或不是非负整数。',
        message: `Invalid topic ${event.topic} for training ${training.id} (${training.topics} topics)`,
        sources: [{ type: 'evidence', evidenceId: event.id, field: 'topic', value: event.topic }, { type: 'training', trainingId: training.id, topicCount: training.topics }],
      }) };
    }
    if (!Number.isSafeInteger(event.count) || event.count < 0) {
      record.status = 'rejected';
      return { rejected: this.rejection({
        code: 'INVALID_COUNT', evidenceId: event.id, batchId, receivedAt,
        reason: '计数必须是非负安全整数。', message: 'Invalid count',
        sources: [{ type: 'evidence', evidenceId: event.id, field: 'count', value: event.count }],
      }) };
    }

    if (!event.checkpointId) {
      record.status = 'rejected';
      return { rejected: this.rejection({
        code: 'MISSING_CHECKPOINT', evidenceId: event.id, batchId, receivedAt,
        reason: '每份证据必须登记所属结束检查点。', message: 'Evidence is missing checkpointId',
        sources: [{ type: 'evidence', evidenceId: event.id }],
      }) };
    }
    const checkpoint = this.checkpoints.get(event.checkpointId);
    if (!checkpoint) {
      record.status = 'rejected';
      return { rejected: this.rejection({
        code: 'UNKNOWN_CHECKPOINT', evidenceId: event.id, batchId, receivedAt,
        reason: '证据引用的结束检查点未登记或标识错误；不能据此采信或更正。',
        message: `Unknown checkpoint ${event.checkpointId}`,
        sources: [{ type: 'evidence', evidenceId: event.id, field: 'checkpointId', value: event.checkpointId },
          { type: 'registered-checkpoint-ids', values: [...this.checkpoints.keys()] }],
      }) };
    }
    if (checkpoint.trainingId !== training.id) {
      record.status = 'rejected';
      return { rejected: this.rejection({
        code: 'CHECKPOINT_TRAINING_MISMATCH', evidenceId: event.id, batchId, receivedAt,
        reason: '检查点属于另一个训练；错引检查点不能作为本训练证据，也不会覆盖上一次有效报告。',
        message: `Checkpoint ${checkpoint.id} belongs to ${checkpoint.trainingId}, but evidence names ${training.id}`,
        sources: [
          { type: 'evidence', evidenceId: event.id, trainingId: training.id, checkpointId: checkpoint.id },
          { type: 'checkpoint', checkpointId: checkpoint.id, trainingId: checkpoint.trainingId, siteId: checkpoint.siteId },
          { type: 'training', trainingId: training.id, confirmedSource: training.confirmed.source },
        ],
      }) };
    }
    const siteId = event.siteId ?? checkpoint.siteId;
    if (event.siteId && checkpoint.siteId && event.siteId !== checkpoint.siteId) {
      record.status = 'rejected';
      return { rejected: this.rejection({
        code: 'CHECKPOINT_SITE_MISMATCH', evidenceId: event.id, batchId, receivedAt,
        reason: '证据站点与结束检查点登记站点不一致。',
        message: `Evidence site ${event.siteId} != checkpoint site ${checkpoint.siteId}`,
        sources: [{ type: 'evidence', evidenceId: event.id, siteId: event.siteId }, { type: 'checkpoint', checkpointId: checkpoint.id, siteId: checkpoint.siteId }],
      }) };
    }

    const grade = eventGrade(event, checkpoint);
    const key = `${training.id}\u0000${event.topic}\u0000${wordIndex}`;
    const incoming = {
      key,
      trainingId: training.id,
      topic: event.topic,
      wordIndex,
      count: event.count,
      grade,
      authority: event.authority ?? (grade === GRADE_VERIFIED ? 'verified-end-checkpoint' : 'station-provisional'),
      siteId,
      checkpointId: checkpoint.id,
      evidenceIds: [event.id],
      batchId,
      receivedAt,
      sources: event.sources ?? [{ type: 'station-evidence', evidenceId: event.id, siteId, checkpointId: checkpoint.id }],
    };
    const existing = this.effective.get(key);

    if (existing && existing.count !== incoming.count) {
      const sameSite = existing.siteId === incoming.siteId;
      if (incoming.grade === GRADE_VERIFIED && existing.grade === GRADE_PROVISIONAL && sameSite) {
        const candidateMap = new Map(this.effective);
        candidateMap.set(key, incoming);
        try {
          this.validateCandidateProblem(candidateMap);
        } catch (error) {
          record.status = 'rejected';
          return { rejected: this.rejection({
            code: error.code ?? 'CORRECTION_CONFLICT', message: error.message, evidenceId: event.id, batchId, receivedAt,
            reason: `核实检查点的更正与已确认总数或其他已采信证据冲突；更正不生效，保留上一次有效报告。具体原因：${error.message}`,
            sources: [
              { type: 'correction', evidenceId: event.id, checkpointId: checkpoint.id, siteId, count: incoming.count },
              { type: 'superseded-provisional', evidenceIds: existing.evidenceIds, checkpointId: existing.checkpointId, siteId: existing.siteId, count: existing.count },
              { type: 'confirmed-totals', trainingId: training.id, topicTotals: training.confirmed.topicTotals, wordTotals: training.confirmed.wordTotals },
            ], details: error.details,
          }) };
        }
        for (const oldId of existing.evidenceIds) {
          const oldRecord = this.receivedEvents.get(oldId);
          if (oldRecord) oldRecord.status = 'superseded-by-verified-checkpoint';
        }
        this.effective.set(key, incoming);
        record.status = 'accepted-correction';
        if (this.vault?.appendLog) this.vault.appendLog({ type: 'correction-applied', key, oldCount: existing.count, newCount: incoming.count, evidenceId: event.id, checkpointId: incoming.checkpointId });
        return { action: 'corrected', evidenceId: event.id, key, previous: existing, constraint: incoming };
      }

      if (existing.grade === GRADE_VERIFIED && incoming.grade === GRADE_PROVISIONAL) {
        record.status = 'rejected';
        return { rejected: this.rejection({
          code: 'CORRECTION_PROTECTED', evidenceId: event.id, batchId, receivedAt,
          reason: '同站核实结束检查点已更正该计数；之后重发的暂记计数不能覆盖更正。',
          message: `Provisional resend conflicts with verified correction for ${key}`,
          sources: [
            { type: 'verified-correction', evidenceIds: existing.evidenceIds, checkpointId: existing.checkpointId, siteId: existing.siteId, count: existing.count },
            { type: 'resend', evidenceId: event.id, checkpointId: incoming.checkpointId, siteId: incoming.siteId, count: incoming.count },
          ],
        }) };
      }

      record.status = 'rejected';
      return { rejected: this.rejection({
        code: 'EVIDENCE_CONFLICT', evidenceId: event.id, batchId, receivedAt,
        reason: '新计数与同一键上已采信的其他证据冲突；未采信新值，保留既有有效证据与报告。',
        message: `Conflicting counts for ${key}: existing ${existing.count} vs incoming ${incoming.count}`,
        sources: [
          { type: 'accepted-evidence', evidenceIds: existing.evidenceIds, checkpointId: existing.checkpointId, siteId: existing.siteId, count: existing.count },
          { type: 'incoming-evidence', evidenceId: event.id, checkpointId: incoming.checkpointId, siteId: incoming.siteId, count: incoming.count },
        ],
      }) };
    }

    if (existing && existing.count === incoming.count) {
      if (existing.grade === GRADE_VERIFIED && incoming.grade === GRADE_PROVISIONAL) {
        record.status = 'rejected';
        return { rejected: this.rejection({
          code: 'CORRECTION_PROTECTED', evidenceId: event.id, batchId, receivedAt,
          reason: '即使重发值与更正后数值相同，暂记重发也不能覆盖核实更正的权威来源。',
          message: 'Provisional resend cannot replace verified correction',
          sources: [{ type: 'verified-correction', evidenceIds: existing.evidenceIds, checkpointId: existing.checkpointId }],
        }) };
      }
      existing.evidenceIds.push(event.id);
      existing.sources.push(...incoming.sources);
      record.status = 'accepted-corroboration';
      return { action: 'corroborated', evidenceId: event.id, constraint: existing };
    }

    const candidateMap = new Map(this.effective);
    candidateMap.set(key, incoming);
    try {
      this.validateCandidateProblem(candidateMap);
    } catch (error) {
      record.status = 'rejected';
      return { rejected: this.rejection({
        code: error.code ?? 'EVIDENCE_INFEASIBLE', message: error.message, evidenceId: event.id, batchId, receivedAt,
        reason: `该计数与已确认总数或其他已采信证据不能同时成立。具体原因：${error.message}`,
        sources: [
          { type: 'evidence', evidenceId: event.id, trainingId: training.id, topic: event.topic, wordIndex, count: event.count, siteId, checkpointId: checkpoint.id },
          { type: 'confirmed-totals', trainingId: training.id, topicTotals: training.confirmed.topicTotals, wordTotals: training.confirmed.wordTotals },
          ...[...this.effective.values()].filter((c) => c.trainingId === training.id).map((c) => ({ type: 'accepted-evidence', evidenceIds: c.evidenceIds, key: c.key, count: c.count })),
        ], details: error.details,
      }) };
    }

    this.effective.set(key, incoming);
    record.status = 'accepted';
    if (this.vault?.appendLog) this.vault.appendLog({ type: 'evidence-accepted', key, constraint: incoming });
    return { action: 'accepted', evidenceId: event.id, constraint: incoming };
  }

  ingest(events, metadata = {}) {
    const batchId = metadata.batchId ?? `batch-${this.batches.length + 1}-${hashCanonical(events).slice(0, 8)}`;
    const receipt = {
      batchId,
      receivedAt: new Date().toISOString(),
      eventCount: Array.isArray(events) ? events.length : 0,
      accepted: [],
      rejected: [],
      corrected: [],
      corroborated: [],
      supersededEvidenceIds: [],
    };
    const previousReport = this.lastReport;
    for (const event of events ?? []) {
      const outcome = this.ingestOne(event, batchId);
      if (outcome.rejected) receipt.rejected.push(outcome.rejected);
      else if (outcome.action === 'corrected') {
        receipt.corrected.push({ evidenceId: outcome.evidenceId, key: outcome.key, previousCount: outcome.previous.count, nextCount: outcome.constraint.count });
        receipt.accepted.push(outcome.evidenceId);
        receipt.supersededEvidenceIds.push(...outcome.previous.evidenceIds);
      } else if (outcome.action === 'corroborated') {
        receipt.corroborated.push(outcome.evidenceId);
        receipt.accepted.push(outcome.evidenceId);
      } else receipt.accepted.push(outcome.evidenceId);
    }

    let reportError = null;
    try {
      this.refreshReport({ batchId });
    } catch (error) {
      reportError = { code: error.code ?? 'REPORT_FAILED', message: error.message, details: error.details ?? {} };
    }
    const diff = previousReport && this.lastReport && previousReport !== this.lastReport
      ? diffReports(previousReport, this.lastReport)
      : null;
    const batch = {
      ...receipt,
      reportStatus: reportError ? 'retained-last-valid' : 'published',
      reportError,
      evidenceHash: this.currentEvidenceHash(),
    };
    this.batches.push(batch);
    this.lastReceipt = batch;
    if (this.vault?.appendLog) this.vault.appendLog({ type: 'batch-receipt', ...batch });
    return { batch, receipt: batch, report: this.lastReport, previousReport, diff, reportError };
  }

  applySupplement(events, metadata = {}) {
    return this.ingest(events, metadata);
  }

  currentEvidenceCells() {
    return [...this.effective.values()].map((c) => ({
      id: c.evidenceIds[0],
      trainingId: c.trainingId,
      siteId: c.siteId,
      checkpointId: c.checkpointId,
      topic: c.topic,
      wordIndex: c.wordIndex,
      count: c.count,
      authority: c.authority,
      status: c.grade,
      sources: c.sources,
      evidenceIds: c.evidenceIds,
    }));
  }

  currentEvidenceHash() {
    return hashCanonical(this.currentEvidenceCells());
  }

  refreshReport(metadata = {}) {
    const report = reconcileTrainings({
      vocabulary: this.vocabulary,
      referenceTrainingId: this.referenceTrainingId,
      topics: this.options.topics ?? null,
      trainings: [...this.trainings.values()].map((training) => ({
        id: training.id,
        topics: training.topics,
        beta: training.beta,
        confirmed: training.confirmed,
        checkpoints: [...this.checkpoints.values()].filter((cp) => cp.trainingId === training.id),
        originalTable: training.originalTable ?? null,
      })),
      evidence: this.currentEvidenceCells(),
      ...this.reportOptions,
    });
    this.lastReport = report;
    this.reportHistory.push({
      sequence: this.reportHistory.length + 1,
      at: new Date().toISOString(),
      batchId: metadata.batchId ?? null,
      evidenceHash: report.evidenceFingerprint,
      report,
    });
    return report;
  }

  getReport() {
    if (!this.lastReport) this.refreshReport();
    return this.lastReport;
  }

  queryChange(query = {}) {
    if (this.reportHistory.length < 2) return null;
    const previous = this.reportHistory[this.reportHistory.length - 2].report;
    const current = this.reportHistory[this.reportHistory.length - 1].report;
    return queryReconciliationChange(diffReports(previous, current), query, this.vocabulary);
  }
}

export function compareBatchHandovers(baseInput, handovers, options = {}) {
  const sessionOptions = options.sessionOptions ?? options;
  const runs = handovers.map((handover) => {
    const session = new EvidenceReconciliationSession(baseInput, sessionOptions);
    for (const batch of handover.batches ?? []) {
      session.ingest(batch.events ?? [], { batchId: batch.id ?? batch.batchId });
    }
    return {
      id: handover.id,
      session,
      report: session.getReport(),
      rejections: session.rejections,
      batches: session.batches,
    };
  });
  const fingerprints = runs.map((run) => hashCanonical(canonicalReportForComparison(run.report)));
  const equivalent = fingerprints.every((fingerprint) => fingerprint === fingerprints[0]);
  return Object.freeze({
    equivalent,
    reportFingerprints: Object.freeze(fingerprints),
    effectiveEvidenceHashes: Object.freeze(runs.map((run) => run.session.currentEvidenceHash())),
    handovers: Object.freeze(runs.map((run) => ({
      id: run.id,
      reportFingerprint: hashCanonical(canonicalReportForComparison(run.report)),
      rejectionCount: run.rejections.length,
      rejections: run.rejections,
      batches: run.batches,
      report: run.report,
    }))),
  });
}
