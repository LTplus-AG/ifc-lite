/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Exact canonical integer parsing and ordering for IDS integer-typed values.
 *
 * Represents any exact mathematical integer — plain digits (`"1000000"`),
 * integral decimals (`"1000000.0"`), integral scientific notation (`"1e6"`,
 * `"9.007199254740992e15"`), and values beyond `Number.MAX_SAFE_INTEGER` —
 * without expanding exponents into digit strings so untrusted scientific
 * literals stay O(n) in time and memory.
 */

import { isWhollyNumeric } from '@ifc-lite/encoding';

export interface CanonicalInteger {
  readonly neg: boolean;
  readonly core: string;
  readonly pow10: bigint;
}

const INTEGER_LITERAL_RE = /^[+-]?\d+$/;

/**
 * Maximum significant decimal digits allowed in a scientific exponent.
 * Exponents with more than 15 significant digits (|exp| >= 10^15) cannot
 * arise in real IFC/IDS values and are rejected in O(n) before `BigInt`
 * conversion so adversarial million-digit exponents cannot cause quadratic
 * decimal parsing or memory exhaustion.
 */
const MAX_EXPONENT_DIGITS = 15;

function parseBoundedExponent(expRaw: string): bigint | undefined {
  let idx = 0;
  let neg = false;
  if (expRaw[0] === '-') {
    neg = true;
    idx = 1;
  } else if (expRaw[0] === '+') {
    idx = 1;
  }
  while (idx < expRaw.length && expRaw[idx] === '0') idx++;
  if (idx === expRaw.length) return 0n;
  const sig = expRaw.slice(idx);
  if (sig.length > MAX_EXPONENT_DIGITS) return undefined;
  const mag = BigInt(sig);
  return neg ? -mag : mag;
}

/**
 * Parse a strict numeric literal into its exact canonical integer form, or
 * `undefined` when it is not wholly numeric, carries a non-zero fractional
 * part (such as `"1.5"` or `"1e-1"`), or carries an out-of-budget exponent.
 */
export function parseCanonicalInteger(literal: string): CanonicalInteger | undefined {
  if (!isWhollyNumeric(literal)) return undefined;

  let start = 0;
  let neg = false;
  if (literal[0] === '-') {
    neg = true;
    start = 1;
  } else if (literal[0] === '+') {
    start = 1;
  }

  let expIndex = literal.indexOf('e', start);
  if (expIndex === -1) expIndex = literal.indexOf('E', start);
  const mantissa = expIndex === -1 ? literal.slice(start) : literal.slice(start, expIndex);
  const exp = expIndex === -1 ? 0n : parseBoundedExponent(literal.slice(expIndex + 1));
  if (exp === undefined) return undefined;

  const dotIndex = mantissa.indexOf('.');
  const digits =
    dotIndex === -1
      ? mantissa
      : mantissa.slice(0, dotIndex) + mantissa.slice(dotIndex + 1);
  const fracLen = dotIndex === -1 ? 0n : BigInt(mantissa.length - dotIndex - 1);

  let firstNonZero = 0;
  while (firstNonZero < digits.length && digits[firstNonZero] === '0') firstNonZero++;
  if (firstNonZero === digits.length) {
    return { neg: false, core: '0', pow10: 0n };
  }

  let lastNonZero = digits.length - 1;
  while (lastNonZero > firstNonZero && digits[lastNonZero] === '0') lastNonZero--;

  const trailingZeros = BigInt(digits.length - 1 - lastNonZero);
  const pow10 = exp - fracLen + trailingZeros;
  if (pow10 < 0n) return undefined;

  return {
    neg,
    core: digits.slice(firstNonZero, lastNonZero + 1),
    pow10,
  };
}

/**
 * True when `literal` denotes an exact mathematical integer — plain digits,
 * integral decimals (`"1000000.0"`), or integral scientific notation (`"1e6"`),
 * rejecting non-integral values (`"1.5"`, `"1e-1"`) and out-of-budget exponents.
 */
export function isExactIntegerLiteral(literal: string): boolean {
  if (INTEGER_LITERAL_RE.test(literal)) return true;
  return parseCanonicalInteger(literal) !== undefined;
}

/**
 * Exact three-way order of two canonical integers without expanding `pow10`.
 */
export function compareCanonicalIntegers(
  a: CanonicalInteger,
  b: CanonicalInteger
): -1 | 0 | 1 {
  const aZero = a.core === '0';
  const bZero = b.core === '0';
  if (aZero && bZero) return 0;
  if (aZero) return b.neg ? 1 : -1;
  if (bZero) return a.neg ? -1 : 1;
  if (a.neg !== b.neg) return a.neg ? -1 : 1;

  const aLen = BigInt(a.core.length) + a.pow10;
  const bLen = BigInt(b.core.length) + b.pow10;
  let magCmp: -1 | 0 | 1 = 0;
  if (aLen !== bLen) {
    magCmp = aLen < bLen ? -1 : 1;
  } else {
    const maxCore = Math.max(a.core.length, b.core.length);
    for (let i = 0; i < maxCore; i++) {
      const ca = i < a.core.length ? a.core.charCodeAt(i) : 48;
      const cb = i < b.core.length ? b.core.charCodeAt(i) : 48;
      if (ca !== cb) {
        magCmp = ca < cb ? -1 : 1;
        break;
      }
    }
  }
  if (magCmp === 0) return 0;
  return a.neg ? (magCmp === 1 ? -1 : 1) : magCmp;
}

/** Exact equality of two strict numeric literals as mathematical integers. */
export function compareExactInteger(expected: string, actual: string): boolean {
  const a = parseCanonicalInteger(expected);
  const b = parseCanonicalInteger(actual);
  if (a === undefined || b === undefined) return false;
  return a.neg === b.neg && a.core === b.core && a.pow10 === b.pow10;
}
