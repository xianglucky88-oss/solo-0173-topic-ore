export function topicRandom(seed) {
  if (!Number.isInteger(seed) || seed < 1 || seed > 0xffffffff) throw new RangeError('Topic seed must be a nonzero uint32');
  let current = seed;
  return {
    take() {
      current ^= current << 13;
      current ^= current >>> 17;
      current = (current ^ (current << 5)) >>> 0;
      return current / 4294967296;
    },
    state: () => current,
  };
}
