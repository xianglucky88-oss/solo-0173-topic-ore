export function chooseTopic(weights, random) {
  const mass = weights.reduce((sum, weight) => sum + weight, 0);
  if (!(mass > 0 && Number.isFinite(mass))) throw new RangeError('Invalid categorical mass');
  let remaining = mass * random.take();
  for (let k = 0; k < weights.length; k++) {
    remaining -= weights[k];
    if (remaining < 0) return k;
  }
  return weights.findLastIndex((weight) => weight > 0);
}
