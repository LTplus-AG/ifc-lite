/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Find a quantity by (qsetName, quantityName) across every quantity set
 * carrying that name in `qsets`, first match wins. An entity can
 * legitimately carry two distinct qsets sharing `qsetName` (one from the
 * type definition, one from the occurrence) -- `qsets.find(...)?.quantities
 * .find(...)` only ever sees the first one. Same defect family as
 * `findQuantityInSets` in `@ifc-lite/query`, duplicated here rather than
 * imported: `@ifc-lite/query` depends on `@ifc-lite/parser`, which depends
 * on `@ifc-lite/ifcx`, which depends on `@ifc-lite/mutations` -- taking the
 * dependency here would be a cycle.
 */

import type { QuantitySet, Quantity } from '@ifc-lite/data';

// A wrapper may forward the view's read and write methods without exposing
// setQuantityInFileUnit. Its edited rows describe the current values, while
// a write by symbol still resolves units against the file. Keep that source
// only for the lifetime of the read, outside the public/serialized rows.
const sources = new WeakMap<QuantitySet[], readonly QuantitySet[]>();

export function rememberQuantitySource(read: QuantitySet[], base: readonly QuantitySet[]): void {
  sources.set(read, base);
}

export function findQuantityForUnitWrite(read: QuantitySet[], set: string, name: string): Quantity | undefined {
  return findQuantityInBaseSets(sources.get(read) ?? read, set, name);
}

export function findQuantityInBaseSets(
  qsets: readonly QuantitySet[],
  qsetName: string,
  quantityName: string,
): Quantity | undefined {
  for (const qset of qsets) {
    if (qset.name !== qsetName) continue;
    const match = qset.quantities.find(q => q.name === quantityName);
    if (match) return match;
  }
  return undefined;
}
