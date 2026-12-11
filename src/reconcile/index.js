export { reconcileTrainings, checkUniqueConvergence, REPORT_SCHEMA } from './report.js';
export { EvidenceReconciliationSession, LocalEvidenceVault, compareBatchHandovers } from './registry.js';
export { diffReports, queryReconciliationChange } from './diff.js';
export { optimalCorrespondences, topicOverlap, hungarianMaximum } from './matching.js';
export { enumerateTables, normalizeCountProblem, findFirstTable, collectCellBounds } from './transport.js';
export { posteriorTable, posteriorRow, assertTableMatchesOriginal } from './smoothing.js';
export { ReconciliationError } from './util.js';
