/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { comparisonValue, same, uniqueTupleBucket } from './compare.js';
import type { TypeRef } from './schema-meta.js';
import type { SchemaRuntime } from './schema-runtime.js';
import { isAggregate, prim, type Value } from './values.js';

/** An indeterminate comparison cannot establish a duplicate. */
export function uniqueAggregate(items: Value[], type?: TypeRef, schema?: SchemaRuntime): boolean {
  if (items.length < 2) return true;
  const buckets = new Map<string, Value[]>();
  for (const item of items) {
    const member = comparisonValue(item, type, schema);
    const raw = prim(member);
    if (raw === undefined) continue;
    // Bare and typed values can match, but differently typed peers need not.
    // Keep all candidates and let EXPRESS identity decide each collision.
    // Nested aggregates retain pairwise comparison without recursive key generation.
    const key = isAggregate(raw) ? 'aggregate' : uniqueTupleBucket([raw]);
    const peers = buckets.get(key);
    if (!peers) {
      buckets.set(key, [member]);
      continue;
    }
    for (const peer of peers) {
      if (same(member, peer) === true) return false;
    }
    peers.push(member);
  }
  return true;
}
