/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Constraint matching utilities for IDS validation
 */

import type { IDSConstraint } from '../types.js';

import { matchConstraintWithMode } from './internal-match.js';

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
}

/**
 * Check if a value matches a constraint
 */
export function matchConstraint(
  constraint: IDSConstraint,
  actualValue: string | number | boolean | null | undefined,
  options?: MatchOptions
): boolean {
  return matchConstraintWithMode(constraint, actualValue, options);
}


export {
  getConstraintMismatchReason,
  formatConstraint,
  exactConstraintValue,
  constraintName,
  formatPropertyPath,
} from './describe.js';
