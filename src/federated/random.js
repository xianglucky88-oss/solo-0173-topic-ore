import { rat } from './rational.js';

// 与 src/sampler/random.js 相同的 xorshift32 状态转移，
// 但 take() 返回该 32 位整数对应的精确有理数 state / 2^32，
// 使各站点在不依赖浮点的情况下复放同一随机流。
const DENOMINATOR = 4294967296n;

export function federatedRandom(seed) {
  if (!Number.isInteger(seed) || seed < 1 || seed > 0xffffffff) throw new RangeError('Topic seed must be a nonzero uint32');
  let current = seed;
  return {
    take() {
      current ^= current << 13;
      current ^= current >>> 17;
      current = (current ^ (current << 5)) >>> 0;
      return rat(BigInt(current), DENOMINATOR);
    },
    state: () => current,
  };
}

// 集中参考链与联邦链共用同一状态转移，仅取值表示不同：
// 集中浮点实现 current / 4294967296 与此处分数逐次抽取严格对应。
export function jumpState(state, steps) {
  let current = state;
  for (let i = 0; i < steps; i++) {
    current ^= current << 13;
    current ^= current >>> 17;
    current = (current ^ (current << 5)) >>> 0;
  }
  return current;
}
