/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { createSourceSetReader, type IfcDataStore } from '@ifc-lite/parser';
import type { MutablePropertyView } from '@ifc-lite/mutations';

type SourceSetReaders = {
  [Kind in 'propertySets' | 'quantitySets']?: ReturnType<typeof createSourceSetReader<Kind>>;
};

type RequestedSet = string | ((name: string) => boolean);

function memoizedRead<Sets>(
  read: (id: number, name: RequestedSet) => Sets,
  activeElement: () => number | undefined,
) {
  let sets: Map<RequestedSet, Sets> | undefined;
  const readSet = (id: number, name: RequestedSet): Sets => {
    if (activeElement() !== id) return read(id, name);
    sets ??= new Map();
    const cached = sets.get(name);
    if (cached !== undefined) return cached;
    const result = read(id, name);
    sets.set(name, result);
    return result;
  };
  return { readSet, clear: () => sets?.clear() };
}

function readSourceProperties(store: IfcDataStore, view?: MutablePropertyView): SourceSetReaders['propertySets'] {
  // The first complex property read can report that the model-wide walk
  // truncated values. Skipping a set must not hide that diagnostic.
  // @raw-entity-enumeration-ok inspect the parsed type index for older source-only stores without a census
  const hasComplexProperties = store.dropCensus
    ? store.dropCensus.byClass.some(entry => entry.type === 'IFCCOMPLEXPROPERTY')
    // The primary type index does not include deferred property atoms.
    : Boolean(store.deferredEntityIndex || store.entityIndex?.byType?.has('IFCCOMPLEXPROPERTY'));
  if (hasComplexProperties) return undefined;
  if (view) return (id, name) => view.getForEntity(id, undefined, {
    asked: typeof name === 'string' ? candidate => candidate === name : name,
  });
  return createSourceSetReader(store, 'propertySets');
}

/** Open each kind on first use. Decoded results are shared only for an active element. */
export function createNamedSourceSetReader(
  store: IfcDataStore,
  view?: MutablePropertyView,
): (SourceSetReaders & { forElement(id?: number): void }) | undefined {
  if (!store.source?.length) return undefined;
  let activeId: number | undefined;
  let activeRevision: number | undefined;
  const activeElement = () => activeId;
  const propertyReader = () => {
    const read = readSourceProperties(store, view);
    return read && memoizedRead(read, activeElement);
  };
  const quantityReader = () => {
    const read = createSourceSetReader(store, 'quantitySets');
    return read && memoizedRead(read, activeElement);
  };
  let properties: ReturnType<typeof propertyReader> | null = null;
  let quantities: ReturnType<typeof quantityReader> | null = null;
  let propertyMap: IfcDataStore['onDemandPropertyMap'];
  let quantityMap: IfcDataStore['onDemandQuantityMap'];
  const forElement = (id?: number) => {
    const revision = id === undefined ? undefined : view?.getMutationRevision();
    if (id === activeId && revision === activeRevision) return;
    properties?.clear();
    quantities?.clear();
    activeId = id;
    activeRevision = revision;
  };
  return {
    forElement,
    get propertySets() {
      const map = view ? undefined : store.onDemandPropertyMap;
      if (properties === null || map !== propertyMap) {
        propertyMap = map;
        properties = propertyReader();
      }
      return properties?.readSet;
    },
    get quantitySets() {
      // A live view validates the whole quantity collection.
      if (view) return undefined;
      const map = store.onDemandQuantityMap;
      if (quantities === null || map !== quantityMap) {
        quantityMap = map;
        quantities = quantityReader();
      }
      return quantities?.readSet;
    },
  };
}
