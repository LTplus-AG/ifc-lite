/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { IfcDataStore } from '@ifc-lite/parser';
import type { PropertySet, QuantitySet } from '@ifc-lite/data';
import { ENTITY_ATTRIBUTES } from '@ifc-lite/lists';
import type { DiscoveredColumns } from '@ifc-lite/lists';
import type { MutablePropertyView } from '@ifc-lite/mutations';

export interface DiscoverListColumnsParams {
  store: IfcDataStore;
  view?: MutablePropertyView;
  usesOnDemandProps: boolean;
  usesOnDemandQtos: boolean;
  selectableIds: () => number[];
  definingTypeId: (entityId: number) => number;
  getPropertySetsFor: (entityId: number) => PropertySet[];
  getQuantitySetsFor: (entityId: number) => QuantitySet[];
  getTypePropertySetsFor: (entityId: number) => PropertySet[];
  getTypeQuantitySetsFor: (entityId: number) => QuantitySet[];
}

/**
 * Scan all property and quantity sets declared across the model (including live
 * overlay edits and type-inherited definitions) for List column discovery.
 */
export function discoverListColumns(params: DiscoverListColumnsParams): DiscoveredColumns {
  const {
    store,
    view,
    usesOnDemandProps,
    usesOnDemandQtos,
    selectableIds,
    definingTypeId,
    getPropertySetsFor,
    getQuantitySetsFor,
    getTypePropertySetsFor,
    getTypeQuantitySetsFor,
  } = params;

  const properties = new Map<string, Set<string>>();
  const quantities = new Map<string, Set<string>>();
  const seenProps = new Set<number>();
  const seenQtos = new Set<number>();

  const ingestProps = (id: number) => {
    if (view?.isDeleted(id) || seenProps.has(id)) return;
    seenProps.add(id);
    for (const set of getPropertySetsFor(id)) {
      if (!set.name) continue;
      let bucket = properties.get(set.name);
      if (!bucket) { bucket = new Set(); properties.set(set.name, bucket); }
      for (const p of set.properties) if (p.name) bucket.add(p.name);
    }
  };
  const ingestQtos = (id: number) => {
    if (view?.isDeleted(id) || seenQtos.has(id)) return;
    seenQtos.add(id);
    for (const set of getQuantitySetsFor(id)) {
      if (!set.name) continue;
      let bucket = quantities.get(set.name);
      if (!bucket) { bucket = new Set(); quantities.set(set.name, bucket); }
      for (const q of set.quantities) if (q.name) bucket.add(q.name);
    }
  };

  // On-demand path: scan exactly the entities that declare a pset/qto —
  // the minimal complete set (every distinct set/property in the model).
  if (usesOnDemandProps && store.onDemandPropertyMap) {
    for (const id of store.onDemandPropertyMap.keys()) ingestProps(id);
  }
  if (usesOnDemandQtos && store.onDemandQuantityMap) {
    for (const id of store.onDemandQuantityMap.keys()) ingestQtos(id);
  }
  // Table path (e.g. server-loaded models): scan the entity column using
  // the pre-built tables. Capped so it can't run away on huge models.
  if (!usesOnDemandProps || !usesOnDemandQtos) {
    const col = store.entities.expressId;
    const CAP = 100_000;
    for (let i = 0, seen = 0; i < col.length && seen < CAP; i++) {
      const id = col[i];
      if (!id) continue;
      seen++;
      if (!usesOnDemandProps) ingestProps(id);
      if (!usesOnDemandQtos) ingestQtos(id);
    }
  }
  // Property/quantity edits and overlay creations may have no entry in
  // either parsed index. Always include them; a tombstone is skipped above.
  if (view) {
    const editedIds = new Set(view.getEffectiveChanges().map((change) => change.entityId));
    for (const entity of view.getNewEntities()) editedIds.add(entity.expressId);
    for (const id of editedIds) { ingestProps(id); ingestQtos(id); }
  }

  // Type-level sets (#1745): a pset/qto that lives ONLY on an element's
  // IfcTypeProduct must also be offered by the picker — otherwise the
  // fallback resolves values (e.g. a type-only Manufacturer) the user has
  // no way to select. Enumerate each selectable element's type once
  // (deduped by type id; getType*SetsFor caches the extraction per type).
  const seenTypeIds = new Set<number>();
  for (const id of selectableIds()) {
    const typeId = definingTypeId(id);
    if (typeId < 0 || seenTypeIds.has(typeId)) continue;
    seenTypeIds.add(typeId);
    for (const set of getTypePropertySetsFor(id)) {
      if (!set.name) continue;
      let bucket = properties.get(set.name);
      if (!bucket) { bucket = new Set(); properties.set(set.name, bucket); }
      for (const p of set.properties) if (p.name) bucket.add(p.name);
    }
    for (const set of getTypeQuantitySetsFor(id)) {
      if (!set.name) continue;
      let bucket = quantities.get(set.name);
      if (!bucket) { bucket = new Set(); quantities.set(set.name, bucket); }
      for (const q of set.quantities) if (q.name) bucket.add(q.name);
    }
  }

  const toSorted = (m: Map<string, Set<string>>) => {
    const out = new Map<string, string[]>();
    for (const [k, s] of m) out.set(k, Array.from(s).sort());
    return out;
  };
  return {
    attributes: [...ENTITY_ATTRIBUTES],
    properties: toSorted(properties),
    quantities: toSorted(quantities),
  };
}
