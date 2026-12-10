export function samplerConfig({ topics, alpha = 0.2, beta = 0.05, minOccurrences = 1 }) {
  if (!Number.isInteger(topics) || topics < 2 || topics > 64 || !Number.isInteger(minOccurrences) || minOccurrences < 1 ||
      ![alpha, beta].every((v) => Number.isFinite(v) && v >= 1e-12 && v <= 1e8)) throw new RangeError('Invalid topic sampler configuration');
  return Object.freeze({ topics, alpha, beta, minOccurrences });
}
