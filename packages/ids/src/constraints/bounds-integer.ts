/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Datatype-aware bounds evaluation wrapper around `matchBounds`.
 *
 * Kept separate from `match-bounds.ts` so integer bounds enforce exact
 * canonical integer semantics (rejecting non-integral values like `"1.5"` and
 * ordering values beyond `2^53` without IEEE-754 rounding) and reject
 * non-finite overflow values, while preserving `#15686`/`#16213` fail-closed
 * semantics on unverifiable bound declarations and keeping float bounds
 * unchanged.
 */

import type { IDSBoundsConstraint } from '../types.js';
import type { NumericCompareMode } from './comparators.js';
import {
  compareCanonicalIntegers,
  parseCanonicalInteger,
  type CanonicalInteger,
} from './canonical-integer.js';
import { matchDigitFacets } from './digit-facets.js';
import {
  firstUnsafeIntegerBound,
  matchBounds,
  unicodeCharLength,
} from './match-bounds.js';
import { numericModeFromXsdBase } from './xsd-cast.js';

const INFINITE_FLOAT_BASES = new Set(['double', 'float']);

function baseLocalLower(base: string | undefined): string {
  if (!base) return '';
  const colon = base.lastIndexOf(':');
  return (colon >= 0 ? base.slice(colon + 1) : base).toLowerCase();
}

function compareIntToNumberBound(
  actual: CanonicalInteger,
  bound: number
): -1 | 0 | 1 | undefined {
  if (!Number.isFinite(bound)) {
    if (Number.isNaN(bound)) return undefined;
    return bound > 0 ? -1 : 1;
  }
  if (Math.trunc(bound) === bound) {
    const boundInt = parseCanonicalInteger(String(bound));
    return boundInt ? compareCanonicalIntegers(actual, boundInt) : undefined;
  }
  const floorInt = parseCanonicalInteger(String(Math.floor(bound)));
  if (!floorInt) return undefined;
  return compareCanonicalIntegers(actual, floorInt) <= 0 ? -1 : 1;
}

/**
 * Evaluate a bounds constraint with datatype-derived `numericMode`.
 */
export function matchBoundsWithMode(
  constraint: IDSBoundsConstraint,
  actualValue: string | number | boolean,
  numericMode?: NumericCompareMode
): boolean {
  if (constraint.unparseableFacets !== undefined && constraint.unparseableFacets.length > 0) {
    return false;
  }
  if (firstUnsafeIntegerBound(constraint) !== undefined) {
    return false;
  }

  const hasNumericBounds =
    constraint.minInclusive !== undefined ||
    constraint.maxInclusive !== undefined ||
    constraint.minExclusive !== undefined ||
    constraint.maxExclusive !== undefined;
  const hasDigitFacets =
    constraint.totalDigits !== undefined ||
    constraint.fractionDigits !== undefined;

  if (constraint.temporalBounds !== undefined || (!hasNumericBounds && !hasDigitFacets)) {
    return matchBounds(constraint, actualValue);
  }

  const effectiveNumericMode =
    numericModeFromXsdBase(constraint.base) ?? numericMode;

  if (effectiveNumericMode !== 'integer') {
    if (typeof actualValue === 'number' && !Number.isFinite(actualValue)) {
      return false;
    }
    if (
      typeof actualValue === 'string' &&
      !INFINITE_FLOAT_BASES.has(baseLocalLower(constraint.base))
    ) {
      const trimmed = actualValue.trim();
      if (trimmed === '+INF' || trimmed === '-INF') return false;
    }
    return matchBounds(constraint, actualValue);
  }

  // String-length facets apply before numeric bounds, matching `matchBounds`.
  if (
    constraint.length !== undefined ||
    constraint.minLength !== undefined ||
    constraint.maxLength !== undefined
  ) {
    const charLen = unicodeCharLength(String(actualValue));
    if (constraint.length !== undefined && charLen !== constraint.length) return false;
    if (constraint.minLength !== undefined && charLen < constraint.minLength) return false;
    if (constraint.maxLength !== undefined && charLen > constraint.maxLength) return false;
  }

  if (typeof actualValue === 'boolean') return false;
  if (typeof actualValue === 'number' && !Number.isFinite(actualValue)) return false;

  const text = typeof actualValue === 'number' ? String(actualValue) : actualValue.trim();
  if (!Number.isFinite(parseFloat(text))) return false;
  const actualInt = parseCanonicalInteger(text);
  if (actualInt === undefined) return false;

  if (constraint.minInclusive !== undefined) {
    const cmp = compareIntToNumberBound(actualInt, constraint.minInclusive);
    if (cmp === undefined || cmp < 0) return false;
  }
  if (constraint.maxInclusive !== undefined) {
    const cmp = compareIntToNumberBound(actualInt, constraint.maxInclusive);
    if (cmp === undefined || cmp > 0) return false;
  }
  if (constraint.minExclusive !== undefined) {
    const cmp = compareIntToNumberBound(actualInt, constraint.minExclusive);
    if (cmp === undefined || cmp <= 0) return false;
  }
  if (constraint.maxExclusive !== undefined) {
    const cmp = compareIntToNumberBound(actualInt, constraint.maxExclusive);
    if (cmp === undefined || cmp >= 0) return false;
  }

  const digitsOk = matchDigitFacets(constraint, actualValue);
  if (digitsOk === false) return false;

  return true;
}
