/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { Combinator, FilterRule } from './filter-rules.js';

export interface FilterGroup {
  rules: FilterRule[];
  combinator: Combinator;
}

/** A fresh, empty AND group — what a brand-new filter (or a brand-new
 *  group added in the builder) starts from. */
export function emptyFilterGroup(): FilterGroup {
  return { rules: [], combinator: 'AND' };
}
