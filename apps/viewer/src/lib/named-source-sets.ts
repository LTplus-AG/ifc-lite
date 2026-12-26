/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { createSourceSetReader, type IfcDataStore } from '@ifc-lite/parser';

type SourceSetReaders = {
  [Kind in 'propertySets' | 'quantitySets']?: ReturnType<typeof createSourceSetReader<Kind>>;
};

function readSourceProperties(store: IfcDataStore): SourceSetReaders['propertySets'] {
  // The first complex property read can report that the model-wide walk
  // truncated values. Skipping a set must not hide that diagnostic.
  const hasComplexProperties = store.dropCensus
    ? store.dropCensus.byClass.some(entry => entry.type === 'IFCCOMPLEXPROPERTY')
    // The primary type index does not include deferred property atoms.
    : Boolean(store.deferredEntityIndex || store.entityIndex?.byType?.has('IFCCOMPLEXPROPERTY'));
  return hasComplexProperties ? undefined : createSourceSetReader(store, 'propertySets');
}

/** Open each kind on first use and release decoded sets after each element. */
export function createNamedSourceSetReader(store: IfcDataStore): SourceSetReaders | undefined {
  if (!store.source?.length) return undefined;
  let properties: SourceSetReaders['propertySets'] | null = null;
  let quantities: SourceSetReaders['quantitySets'] | null = null;
  return {
    get propertySets() {
      if (properties === null) properties = readSourceProperties(store);
      return properties;
    },
    get quantitySets() {
      if (quantities === null) quantities = createSourceSetReader(store, 'quantitySets');
      return quantities;
    },
  };
}
