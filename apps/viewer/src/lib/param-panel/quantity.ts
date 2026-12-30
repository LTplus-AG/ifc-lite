/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Quantities as ifcx-param stores and writes them: an SI double, and an exact decimal with a unit. A step, a range
 * and a catalog row compare the double bit for bit, so the decimal times the unit's exact factor is rounded once.
 * `8.2 mm` is 0.0082, and `8.2 / 1000` is not.
 */

/** Factor to SI of each named unit an input takes, as a fraction. */
const FACTORS: Readonly<Record<string, readonly [bigint, bigint]>> = {
  '1': [1n, 1n],
  m: [1n, 1n], cm: [1n, 100n], mm: [1n, 1000n], in: [254n, 10000n], ft: [3048n, 10000n],
  m2: [1n, 1n], cm2: [1n, 10000n], mm2: [1n, 1000000n],
  m3: [1n, 1n], cm3: [1n, 1000000n], mm3: [1n, 1000000000n], l: [1n, 1000n],
  kg: [1n, 1n], g: [1n, 1000n], t: [1000n, 1n],
  s: [1n, 1n], min: [60n, 1n], h: [3600n, 1n],
  A: [1n, 1n], K: [1n, 1n], V: [1n, 1n], W: [1n, 1n], kW: [1000n, 1n],
  Pa: [1n, 1n], kPa: [1000n, 1n], mbar: [100n, 1n], bar: [100000n, 1n],
  rad: [1n, 1n], 'm3/s': [1n, 1n], 'm3/h': [1n, 3600n], 'l/s': [1n, 1000n],
};
/** The one unit without an exact factor: the decimal is rounded first, then multiplied. */
const DEGREE = 0.017453292519943295;

/** The unit a type is stored in. */
export const SI_UNIT: Readonly<Record<string, string>> = {
  length: 'm', angle: 'rad', area: 'm2', volume: 'm3', mass: 'kg', power: 'W', temperatureDifference: 'K',
  dimensionless: '1', pressure: 'Pa', time: 's', volumetricFlow: 'm3/s', voltage: 'V', current: 'A',
};

export interface Quantity { q: string; u: string }

const DECIMAL = /^([+-]?)(\d*)(?:\.(\d*))?(?:[eE]([+-]?\d{1,3}))?$/;
/** Longer numbers than the evaluator reads are no input either. */
const MAX_DIGITS = 400;

const bits = (value: bigint) => value.toString(2).length;

/** `value` / `by`, rounded once to the nearest double, ties to even. */
function divide(value: bigint, by: bigint): number {
  const shift = Math.max(0, 66 + bits(by) - bits(value));
  const scaled = value << BigInt(shift);
  const quotient = scaled / by;
  // A remainder keeps an apparent tie from being one. `Number` rounds a bigint to even.
  const rounded = Number(scaled % by === 0n ? quotient : quotient | 1n);
  return shift > 1000 ? rounded * 2 ** -1000 * 2 ** (1000 - shift) : rounded * 2 ** -shift;
}

/** A decimal with a unit as the SI double an ifcx-param writer stores; undefined for anything else. */
export function toSi({ q, u }: Quantity): number | undefined {
  const match = DECIMAL.exec(q);
  if (!match || q.length > MAX_DIGITS) return undefined;
  const [, sign, whole = '', fraction = '', exponent = '0'] = match;
  if (!whole && !fraction) return undefined;
  if (u === 'deg') {
    const angle = Number(q) * DEGREE;
    return Number.isFinite(angle) ? angle || 0 : undefined;
  }
  const factor = Object.hasOwn(FACTORS, u) ? FACTORS[u] : undefined;
  if (!factor) return undefined;
  const power = Number(exponent) - fraction.length;
  const top = BigInt(whole + fraction) * factor[0] * (power > 0 ? 10n ** BigInt(power) : 1n);
  const value = divide(top, factor[1] * (power < 0 ? 10n ** BigInt(-power) : 1n));
  if (!Number.isFinite(value)) return undefined;
  return sign === '-' && value !== 0 ? -value : value;
}

/** Whether a stored value can be shown in `u`. */
export function isUnit(u: string): boolean {
  return u === 'deg' || Object.hasOwn(FACTORS, u);
}

/** Write coefficient × 10^power without an exponent or redundant fractional zeros. */
function plain(coefficient: bigint, power: number): string {
  if (coefficient === 0n) return '0';
  const sign = coefficient < 0n ? '-' : '';
  const digits = String(coefficient < 0n ? -coefficient : coefficient);
  if (power >= 0) return sign + digits + '0'.repeat(power);
  const padded = digits.padStart(1 - power, '0');
  const fraction = padded.slice(power).replace(/0+$/, '');
  return sign + padded.slice(0, power) + (fraction ? '.' + fraction : '');
}

/** Exact magnitude of a finite double, including subnormals with no implicit leading bit. */
function ratio(value: number): [bigint, bigint] {
  const view = new DataView(new ArrayBuffer(8));
  view.setFloat64(0, Math.abs(value));
  const raw = view.getBigUint64(0);
  const exponent = Number(raw >> 52n);
  const leading = 1n << 52n;
  const significand = (raw & (leading - 1n)) + (exponent ? leading : 0n);
  const shift = BigInt(Math.max(1, exponent) - 1023 - 52);
  return shift >= 0n ? [significand << shift, 1n] : [significand, 1n << -shift];
}

const degreeRatio = ratio(DEGREE);

/** Try successively finer decimals in the display unit without first rounding the scaled value. */
export function fromSi(value: number, u: string): string {
  if (value === 0) return '0';
  const [top, bottom] = ratio(value);
  const [factor, divisor] = u === 'deg' ? degreeRatio : FACTORS[u];
  let numerator = top * divisor;
  let denominator = bottom * factor;
  // Normalize to [1, 10), then move one decimal place at a time.
  let power = String(numerator).length - String(denominator).length;
  if (power > 0) denominator *= 10n ** BigInt(power);
  else numerator *= 10n ** BigInt(-power);
  if (numerator < denominator) {
    numerator *= 10n;
    power--;
  }
  let q = '';
  for (let digits = 1; digits <= 17; digits++) {
    const nearest = (numerator + denominator / 2n) / denominator;
    q = plain(value < 0 ? -nearest : nearest, power);
    if (toSi({ q, u }) === value) return q;
    numerator *= 10n;
    power--;
  }
  // Degree conversion rounds before multiplying, so some radians have no exact preimage.
  return q;
}

/** One step on the common decimal grid of the displayed value, step and limits. */
export function stepDecimal(q: string, step: string, direction: 1 | -1, min?: string, max?: string): string {
  const places = Math.max(...[q, step, min, max].map((part) => part?.split('.')[1]?.length ?? 0));
  const units = (text: string) => {
    const [whole, fraction = ''] = text.split('.');
    return BigInt(whole + fraction.padEnd(places, '0'));
  };
  const next = units(q) + BigInt(direction) * units(step);
  if (min !== undefined && next < units(min)) return min;
  return max !== undefined && next > units(max) ? max : plain(next, -places);
}

/** What a user typed as a plain decimal: a comma may stand for the point. Undefined when it is no number. */
export function readDecimal(text: string): string | undefined {
  const normal = text.trim().replace(/[\u2212\u2013]/, '-').replace(',', '.');
  return /^[+-]?(?:\d+\.?\d*|\.\d+)$/.test(normal) && normal.length <= MAX_DIGITS ? normal.replace(/^\+/, '') : undefined;
}

export function isQuantity(value: unknown): value is Quantity {
  return typeof value === 'object' && value !== null && 'q' in value && 'u' in value
    && typeof value.q === 'string' && typeof value.u === 'string';
}
