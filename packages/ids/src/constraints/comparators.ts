/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Shared comparators used by every IDS constraint matcher.
 *
 * These helpers encode IDS 1.0 cast-and-compare semantics in one
 * place so `matchSimpleValue`, `matchEnumeration`, and `matchBounds`
 * agree — the older code had `matchEnumeration` using a looser
 * `parseFloat` path that silently equated date-shaped strings.
 */

import { isWhollyNumeric } from '@ifc-lite/encoding';
import type { IDS11ToleranceRule } from '../preview/types.js';
import { equalsWithIds11Tolerance } from '../preview/tolerance.js';
import { xsdBooleanValue } from './xsd-cast.js';

/**
 * Whether an IDS literal could ever match through `compareNumeric` —
 * i.e. it is a strict numeric literal: optional sign, digits, optional
 * decimal, optional scientific exponent, anchored end-to-end so
 * trailing garbage (`'2022-01-01'`) doesn't smuggle through.
 *
 * Delegates to the shared scan in `@ifc-lite/encoding` rather than
 * keeping a local regex. The regex it replaces —
 * `/^[+-]?(\d+\.?\d*|\.\d+)([eE][+-]?\d+)?$/` — decides the same
 * language but is QUADRATIC on a failing match, because `\d+\.?\d*`
 * retries at every split of the digit run before the engine gives up
 * (#3113). That is reachable: `compareNumeric` runs the check on the
 * model side, so a property value that is a long digit run followed by
 * one non-numeric character costs the same per entity. The scan is
 * linear, allocates nothing, and one implementation cannot drift from
 * the other.
 *
 * Constraint matchers still call this ONCE per constraint rather than
 * inside per-entity hot loops.
 */
export function isStrictNumericLiteral(value: string): boolean {
  return isWhollyNumeric(value);
}

/** Whether an IDS literal could ever match through `compareBoolean`. */
export function isBooleanLiteral(value: string): boolean {
  return xsdBooleanValue(value) !== undefined;
}

/**
 * Numeric tolerance for floating-point comparisons.
 *
 * Mirrors upstream IfcOpenShell `ifctester`'s `is_x` rules: anchored
 * on the IDS-side cast value with a ULP-scaled fudge to absorb the
 * floating-point noise introduced when each side is decoded from text.
 */
const RELATIVE_TOLERANCE = 1e-6;

function numericEpsilon(castValue: number, actual?: number): number {
  const relative = RELATIVE_TOLERANCE * (1 + Math.abs(castValue));
  const ulp =
    16 * Number.EPSILON *
    Math.max(
      Math.abs(castValue),
      typeof actual === 'number' ? Math.abs(actual) : 0
    );
  return relative + ulp;
}

/** Datatype-derived numeric comparison mode for `compareNumeric`. */
export type NumericCompareMode = 'integer' | 'float';

const INTEGER_LITERAL_RE = /^[+-]?\d+$/;

interface CanonicalInteger {
  neg: boolean;
  core: string;
  pow10: bigint;
}

/**
 * Parse a strict numeric literal (already validated by `isWhollyNumeric`) into
 * its exact canonical integer representation, or `undefined` when it carries a
 * non-zero fractional part (such as `"1.5"` or `"1e-1"`). Uses `BigInt` for
 * the exponent and avoids expanding large exponents into strings so untrusted
 * scientific literals stay O(n).
 */
function parseCanonicalInteger(literal: string): CanonicalInteger | undefined {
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
  const exp = expIndex === -1 ? 0n : BigInt(literal.slice(expIndex + 1));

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
 * True when `literal` (already verified by `isWhollyNumeric`) denotes an exact
 * mathematical integer — plain digits, integral decimals (`"1000000.0"`), or
 * integral scientific notation (`"1e6"`), rejecting non-integral values like `"1.5"`.
 */
export function isExactIntegerLiteral(literal: string): boolean {
  if (INTEGER_LITERAL_RE.test(literal)) return true;
  return parseCanonicalInteger(literal) !== undefined;
}

function compareExactInteger(expected: string, actual: string): boolean {
  if (INTEGER_LITERAL_RE.test(expected) && INTEGER_LITERAL_RE.test(actual)) {
    return BigInt(expected) === BigInt(actual);
  }
  const a = parseCanonicalInteger(expected);
  const b = parseCanonicalInteger(actual);
  if (a === undefined || b === undefined) return false;
  return a.neg === b.neg && a.core === b.core && a.pow10 === b.pow10;
}

/**
 * Compare an IDS literal `expected` (always a string from the XML) to
 * `actual` as numbers. Returns:
 *   - `true` / `false` when both sides parse cleanly as numerics, OR
 *   - `undefined` when either side isn't a strict numeric literal,
 *     in which case the caller should fall back to other comparators
 *     (string equality, regex, etc.).
 *
 * Strictness is the whole point: `parseFloat('2022-01-01')` returns
 * `2022`, which would silently equate dates with their year. Requiring
 * `isWhollyNumeric(...)` on both sides keeps date-like strings opaque.
 *
 * Selection between exact integer comparison and floating-point tolerance is
 * driven by datatype context (`numericMode`), never solely by lexical form:
 *   - `'integer'`: exact arbitrary-precision (`BigInt`) integer equality across
 *     plain, integral decimal (`"1000000.0"`), scientific (`"1e6"`), and `> 2^53`
 *     forms, rejecting non-integral values like `"1.5"`.
 *   - `'float'` / omitted: standard IDS floating-point tolerance regardless of
 *     whether the literal includes a decimal point (`"1000000"` vs `"1000000.0"`).
 */
export function compareNumeric(
  expected: string,
  actual: string | number | boolean,
  /** IDS 1.1 PREVIEW (#418) rule from the constraint; unset is the IDS 1.0 comparison. */
  toleranceRule?: IDS11ToleranceRule,
  /** Datatype-derived comparison mode: exact integer vs floating-point tolerance. */
  numericMode?: NumericCompareMode
): boolean | undefined {
  const actualStr = String(actual);
  const expectedIsNumeric = isWhollyNumeric(expected);
  const actualIsNumeric =
    typeof actual === 'number'
      ? Number.isFinite(actual)
      : isWhollyNumeric(actualStr);
  if (!expectedIsNumeric || !actualIsNumeric) return undefined;

  if (numericMode === 'integer') {
    return compareExactInteger(expected, actualStr);
  }

  const expectedNum = parseFloat(expected);
  const actualNum = typeof actual === 'number' ? actual : parseFloat(actualStr);
  if (Number.isNaN(expectedNum) || Number.isNaN(actualNum)) return undefined;

  if (toleranceRule === 'ids11-418') return equalsWithIds11Tolerance(expectedNum, actualNum);
  return Math.abs(expectedNum - actualNum) <= numericEpsilon(expectedNum, actualNum);
}

/**
 * Compare an IDS boolean literal to a stored value. The literal is read
 * in the xs:boolean lexical space, `true` / `false` / `1` / `0`
 * (`xsdBooleanValue`); uppercase forms (`TRUE`) are not in it and never
 * match. The numeric forms name a boolean only against a stored boolean:
 * a text value that reads `true` is compared as text, so `1` does not
 * match it (#7543).
 *
 * Returns:
 *   - `true` / `false` when the literal is an xs:boolean, OR
 *   - `undefined` when it is not, so the caller falls through to the
 *     other comparators.
 */
export function compareBoolean(
  expected: string,
  actual: string | number | boolean
): boolean | undefined {
  const expectedValue = xsdBooleanValue(expected);
  if (expectedValue === undefined) {
    // Expected isn't a valid boolean literal — caller falls through.
    return undefined;
  }

  if (typeof actual === 'boolean') {
    return actual === expectedValue;
  }

  if (actual === 'true' || actual === 'false') {
    return actual === expected;
  }

  // Anything else against a boolean literal: malformed.
  return false;
}

/**
 * Plain string equality with optional case-insensitive shortcut.
 * Returns `undefined` when no decision can be made so callers can
 * try the numeric / boolean comparators next.
 */
export function compareString(
  expected: string,
  actual: string | number | boolean,
  caseInsensitive: boolean
): boolean | undefined {
  const actualStr = String(actual);
  if (actualStr === expected) return true;
  if (caseInsensitive && actualStr.toUpperCase() === expected.toUpperCase()) {
    return true;
  }
  return undefined;
}
