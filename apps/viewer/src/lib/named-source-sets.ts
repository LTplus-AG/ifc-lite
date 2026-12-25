/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { createNamedSetReader, type IfcDataStore } from '@ifc-lite/parser';

/** Source-only set reads for one viewer evaluation. */
export function createNamedSourceSetReader(store: IfcDataStore) {
  const named = createNamedSetReader(store);
  if (!named?.propertySets) return named;
  // The first complex property read can report that the model-wide walk
  // truncated values. Skipping a set must not hide that diagnostic.
  const hasComplexProperties = store.dropCensus
    ? store.dropCensus.byClass.some(entry => entry.type === 'IFCCOMPLEXPROPERTY')
    // The primary type index does not include deferred property atoms.
    : Boolean(store.deferredEntityIndex || store.entityIndex.byType.has('IFCCOMPLEXPROPERTY'));
  return hasComplexProperties ? { quantitySets: named.quantitySets } : named;
}
