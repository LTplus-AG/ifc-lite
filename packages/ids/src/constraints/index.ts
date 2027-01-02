/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Constraint matching utilities for IDS validation
 */

import type { IDSConstraint } from '../types.js';
import type { NumericCompareMode } from './comparators.js';

import { conjunctiveFacetsOf, matchOneFamily } from './match-family.js';

/** Options for constraint matching */
export interface MatchOptions {
  /**
   * If true, use case-insensitive comparison for string values.
   * Per IDS 1.0 spec, only entity type names and predefined types
   * should be compared case-insensitively. All other values
   * (property values, classification values, etc.) are case-sensitive.
   */
  caseInsensitive?: boolean;
  /**
   * The actual value's declared type is string-flavoured (IfcLabel,
   * IfcText, IfcIdentifier, …): disable the numeric/boolean coercion
   * fallback in `matchSimpleValue`/`matchEnumeration` so an
   * exact-string comparison is the only way to match (#6117). This
   * applies to text properties, classification names and codes.
   */
  stringOnly?: boolean;
  /**
   * Datatype-derived numeric comparison mode: `'integer'` enforces exact
   * arbitrary-precision integer equality without float tolerance, while
   * `'float'` (and omitted) preserves standard floating-point tolerance.
   */
  numericMode?: NumericCompareMode;
}

/**
 * Check if a value matches a constraint
 */
export function matchConstraint(
  constraint: IDSConstraint,
  actualValue: string | number | boolean | null | undefined,
  options?: MatchOptions
): boolean {
  if (actualValue === null || actualValue === undefined) {
    return false;
  }

  const ci = options?.caseInsensitive ?? false;
  const stringOnly = options?.stringOnly;
  const numericMode = options?.numericMode;

  if (!matchOneFamily(constraint, actualValue, ci, stringOnly, numericMode)) return false;

  // XSD facets declared in the same `<xs:restriction>` are conjunctive.
  // `parseRestriction` keeps the first family as the constraint itself
  // and hangs the others here; a value has to satisfy all of them. The
  // overwhelmingly common restriction declares one family and leaves
  // `and` undefined, so this costs one property read.
  const siblings = conjunctiveFacetsOf(constraint);
  if (siblings === undefined) return true;
  for (const sibling of siblings) {
    if (!matchOneFamily(sibling, actualValue, ci, stringOnly, numericMode)) return false;
  }
  return true;
}


export {
  getConstraintMismatchReason,
  formatConstraint,
  exactConstraintValue,
  constraintName,
  formatPropertyPath,
} from './describe.js';
