/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { createNamedSetReader, type IfcDataStore, type NamedSetReader } from '@ifc-lite/parser';

/** The viewer's source-only paths use the standalone extractors and their on-demand maps. */
export function createNamedSourceSetReader(store: IfcDataStore): NamedSetReader | undefined {
  const named = createNamedSetReader(store, { fromSource: true });
  if (!named) return undefined;
  // The first complex property read can report that the model-wide walk
  // truncated values. Skipping a set must not hide that diagnostic.
  const hasComplexProperties = store.dropCensus
    ? store.dropCensus.byClass.some(entry => entry.type === 'IFCCOMPLEXPROPERTY')
    // The primary type index does not include deferred property atoms.
    : Boolean(store.deferredEntityIndex || store.entityIndex?.byType?.has('IFCCOMPLEXPROPERTY'));
  if (!hasComplexProperties) return named;
  return { get quantitySets() { return named.quantitySets; } };
}
