/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Internal datatype-aware constraint matching entry point for facet checkers.
 *
 * Keeps `numericMode` strictly internal so public `MatchOptions` and
 * `matchConstraint` (`constraints/index.ts`) remain unchanged.
 */

import type { IDSConstraint } from '../types.js';
import type { NumericCompareMode } from './comparators.js';
import { conjunctiveFacetsOf, matchOneFamily } from './match-family.js';

export interface InternalMatchOptions {
  caseInsensitive?: boolean;
  stringOnly?: boolean;
  numericMode?: NumericCompareMode;
}

export function matchConstraintWithMode(
  constraint: IDSConstraint,
  actualValue: string | number | boolean | null | undefined,
  options?: InternalMatchOptions
): boolean {
  if (actualValue === null || actualValue === undefined) {
    return false;
  }
  const ci = options?.caseInsensitive ?? false;
  const stringOnly = options?.stringOnly;
  const numericMode = options?.numericMode;

  if (!matchOneFamily(constraint, actualValue, ci, stringOnly, numericMode)) return false;

  const siblings = conjunctiveFacetsOf(constraint);
  if (siblings === undefined) return true;
  for (const sibling of siblings) {
    if (!matchOneFamily(sibling, actualValue, ci, stringOnly, numericMode)) return false;
  }
  return true;
}
