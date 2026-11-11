import { DomainError } from './errors.ts';

// Exact decimal arithmetic on BigInt (never floating point: INV-10). Internal scale = 9 decimal places.
const SCALE = 9;
const ONE = 10n ** BigInt(SCALE);

export type Dec = bigint;

export function dec(s: string): Dec {
  const m = /^(-?)(\d+)(?:\.(\d+))?$/.exec(s.trim());
  // a number typed by a person that is not a number is their mistake (400), never a crash (500)
  if (!m) throw new DomainError('VALIDATION_FAILED', `invalid decimal: "${String(s).slice(0, 40)}"`);
  const frac = m[3] ?? '';
  if (frac.length > SCALE) throw new DomainError('VALIDATION_FAILED', `too many decimals (max ${SCALE}): "${String(s).slice(0, 40)}"`);
  const v = BigInt(m[2] + frac.padEnd(SCALE, '0'));
  return m[1] === '-' ? -v : v;
}

export function add(a: Dec, b: Dec): Dec {
  return a + b;
}
export function sub(a: Dec, b: Dec): Dec {
  return a - b;
}

function roundDiv(n: bigint, d: bigint): bigint {
  // round half away from zero
  const neg = n < 0n !== d < 0n;
  const an = n < 0n ? -n : n;
  const ad = d < 0n ? -d : d;
  const q = (an * 2n + ad) / (ad * 2n);
  return neg ? -q : q;
}

export function mul(a: Dec, b: Dec): Dec {
  return roundDiv(a * b, ONE);
}

/** a x num / den, rounded half away from zero; `num` and `den` must be in the same scale (e.g. dec('100') / dec('118') for a tax-inclusive price). Division the other helpers lack. */
export function ratio(a: Dec, num: Dec, den: Dec): Dec {
  if (den === 0n) throw new Error('division by zero');
  return roundDiv(a * num, den);
}

export function cmp(a: Dec, b: Dec): -1 | 0 | 1 {
  return a < b ? -1 : a > b ? 1 : 0;
}
export function isZero(a: Dec): boolean {
  return a === 0n;
}
export function min(a: Dec, b: Dec): Dec {
  return a < b ? a : b;
}

/** Format with exactly `dp` decimals, rounding half away from zero. */
export function toFixed(a: Dec, dp: number): string {
  if (dp < 0 || dp > SCALE) throw new Error('dp out of range');
  const factor = 10n ** BigInt(SCALE - dp);
  const r = roundDiv(a, factor);
  const neg = r < 0n;
  const abs = (neg ? -r : r).toString().padStart(dp + 1, '0');
  const body = dp === 0 ? abs : `${abs.slice(0, abs.length - dp)}.${abs.slice(abs.length - dp)}`;
  return neg ? `-${body}` : body;
}
