/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { comparisonValue, same } from './compare.js';
import type { TypeRef } from './schema-meta.js';
import type { SchemaRuntime } from './schema-runtime.js';
import type { Value } from './values.js';

/** An indeterminate comparison cannot establish a duplicate. */
export function uniqueAggregate(items: Value[], type?: TypeRef, schema?: SchemaRuntime): boolean {
  const members = items.map(item => comparisonValue(item, type, schema));
  for (let i = 1; i < members.length; i++) {
    const item = members[i];
    for (let j = 0; j < i; j++) {
      if (same(item, members[j]) === true) return false;
    }
  }
  return true;
}
