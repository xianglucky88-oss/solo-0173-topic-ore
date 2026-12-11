// 精确有理数。所有站点、所有接手进程使用同一份分数运算，
// 交接区间的判定不依赖浮点求和次序，保证跨机器结论一致。
const ZERO = Object.freeze({ numerator: 0n, denominator: 1n });
const ONE = Object.freeze({ numerator: 1n, denominator: 1n });

function gcd(a, b) {
  let x = a < 0n ? -a : a;
  let y = b < 0n ? -b : b;
  while (y !== 0n) [x, y] = [y, x % y];
  return x;
}

export function rat(numerator, denominator = 1n) {
  let n = BigInt(numerator);
  let d = BigInt(denominator);
  if (d === 0n) throw new RangeError('Rational denominator must be nonzero');
  if (n === 0n) return ZERO;
  if (d < 0n) {
    n = -n;
    d = -d;
  }
  const g = gcd(n, d);
  return Object.freeze({ numerator: n / g, denominator: d / g });
}

export function fromNumber(value) {
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) throw new RangeError('Rational value must be finite');
    if (Number.isInteger(value)) return rat(BigInt(value));
    const text = value.toString();
    return parseDecimal(text);
  }
  if (typeof value === 'bigint') return rat(value);
  if (isRational(value)) return value;
  if (typeof value === 'string') return parseDecimal(value);
  throw new RangeError('Cannot interpret rational value');
}

export function parseDecimal(text) {
  if (typeof text !== 'string') throw new RangeError('Decimal text must be a string');
  const match = /^([+-]?\d+)(?:\.(\d+))?(?:[eE]([+-]?\d+))?$/.exec(text.trim());
  if (!match) throw new RangeError(`Invalid decimal: ${text}`);
  const sign = match[1].startsWith('-') ? -1n : 1n;
  const whole = BigInt(match[1].replace(/[+-]/, ''));
  const fractional = match[2] ?? '';
  let exponent = match[3] === undefined ? 0n : BigInt(match[3]);
  exponent -= BigInt(fractional.length);
  const unscaled = (whole * 10n ** BigInt(fractional.length) + BigInt(fractional || '0')) * sign;
  if (exponent >= 0n) return rat(unscaled * 10n ** exponent);
  return rat(unscaled, 10n ** (-exponent));
}

export function isRational(value) {
  return value !== null && typeof value === 'object' && typeof value.numerator === 'bigint' && typeof value.denominator === 'bigint';
}

export function add(a, b) {
  return rat(a.numerator * b.denominator + b.numerator * a.denominator, a.denominator * b.denominator);
}

export function sub(a, b) {
  return rat(a.numerator * b.denominator - b.numerator * a.denominator, a.denominator * b.denominator);
}

export function mul(a, b) {
  return rat(a.numerator * b.numerator, a.denominator * b.denominator);
}

export function div(a, b) {
  if (b.numerator === 0n) throw new RangeError('Division by zero rational');
  return rat(a.numerator * b.denominator, a.denominator * b.numerator);
}

export function neg(a) {
  return Object.freeze({ numerator: -a.numerator, denominator: a.denominator });
}

export function compare(a, b) {
  const left = a.numerator * b.denominator;
  const right = b.numerator * a.denominator;
  return left === right ? 0 : left < right ? -1 : 1;
}

export const lt = (a, b) => compare(a, b) < 0;
export const lte = (a, b) => compare(a, b) <= 0;
export const gt = (a, b) => compare(a, b) > 0;
export const gte = (a, b) => compare(a, b) >= 0;
export const eq = (a, b) => compare(a, b) === 0;
export const isZero = (a) => a.numerator === 0n;
export const isPositive = (a) => a.numerator > 0n;

export function min(a, b) {
  return lt(a, b) ? a : b;
}

export function max(a, b) {
  return gt(a, b) ? a : b;
}

export function toNumber(a) {
  return Number(a.numerator) / Number(a.denominator);
}

// JSON 友好的字符串形式，交接消息可直接序列化；接收端用 parseRational 还原。
export function toText(a) {
  return a.denominator === 1n ? a.numerator.toString() : `${a.numerator}/${a.denominator}`;
}

export function parseRational(value) {
  if (isRational(value)) return value;
  if (typeof value === 'string' && value.includes('/')) {
    const [n, d] = value.split('/');
    return rat(BigInt(n), BigInt(d));
  }
  return fromNumber(value);
}

export const RAT_ZERO = ZERO;
export const RAT_ONE = ONE;
