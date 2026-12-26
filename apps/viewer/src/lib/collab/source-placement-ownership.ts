/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { EntityExtractor, type IfcDataStore } from '@ifc-lite/parser';
import { asExpressIdRef } from '@/lib/placement-core.js';

const placedAt = new WeakMap<IfcDataStore, Map<number, number>>();

/** How many elements of the file use this very placement as their own. */
export function isSharedSourcePlacement(store: IfcDataStore, placementId: number): boolean {
  let counts = placedAt.get(store);
  if (!counts) {
    counts = new Map();
    const extractor = new EntityExtractor(store.source);
    // @raw-entity-enumeration-ok which records the file itself shares; an edit gives an element its own
    for (const id of store.entities.expressId) {
      // @raw-entity-enumeration-ok the same count, of the records in the file
      const ref = store.entityIndex.byId.get(id), at = ref ? asExpressIdRef(extractor.extractEntity(ref)?.attributes?.[5]) : null;
      if (at !== null) counts.set(at, (counts.get(at) ?? 0) + 1);
    }
    placedAt.set(store, counts);
  }
  return (counts.get(placementId) ?? 0) > 1;
}

/** Match the native room writer's refusal when several source products use one placement. */
export function sharesSourcePlacement(store: IfcDataStore, entityId: number): boolean {
  const placement = asExpressIdRef(store.getEntity(entityId)?.attributes[5]);
  return placement !== null && isSharedSourcePlacement(store, placement);
}
