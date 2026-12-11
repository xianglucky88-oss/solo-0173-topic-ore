export class ReconciliationError extends Error {
  constructor(code, message, details = {}) {
    super(message);
    this.name = 'ReconciliationError';
    this.code = code;
    this.details = details;
  }
}

export function isNonNegativeSafeInteger(value) {
  return Number.isSafeInteger(value) && value >= 0;
}

export function assertNonNegativeInteger(value, label) {
  if (!isNonNegativeSafeInteger(value)) {
    throw new ReconciliationError('INVALID_COUNT', `${label} must be a non-negative safe integer`, { value });
  }
}

export function resolveTolerance(options = {}) {
  const source = options.tolerance ?? {};
  const atol = Number.isFinite(source.atol) && source.atol >= 0 ? source.atol : 1e-12;
  const rtol = Number.isFinite(source.rtol) && source.rtol >= 0 ? source.rtol : 1e-12;
  return Object.freeze({ atol, rtol });
}

export function withinTolerance(actual, expected, tolerance) {
  const { atol, rtol } = tolerance;
  return Math.abs(actual - expected) <= atol + rtol * Math.abs(expected);
}

export function canonicalJson(value) {
  return JSON.stringify(value, (_key, item) => {
    if (item instanceof Map) return Object.fromEntries([...item.entries()].sort(([a], [b]) => String(a).localeCompare(String(b))));
    if (item instanceof Set) return [...item].sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b)));
    return item;
  });
}

export function hashCanonical(value) {
  // FNV-1a over canonical JSON; sufficient for report/evidence fingerprints.
  const text = canonicalJson(value);
  let hash = 0x811c9dc5;
  for (let i = 0; i < text.length; i += 1) {
    hash ^= text.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return `fnv1a-${(hash >>> 0).toString(16).padStart(8, '0')}`;
}

export function deepFreeze(value) {
  if (value && typeof value === 'object' && !Object.isFrozen(value)) {
    for (const child of Object.values(value)) deepFreeze(child);
    Object.freeze(value);
  }
  return value;
}

export function clamp01(value) {
  return Math.min(1, Math.max(0, value));
}
