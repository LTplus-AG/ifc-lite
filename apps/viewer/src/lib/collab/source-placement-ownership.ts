/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { EntityExtractor, getAttributeNamesForSchema, type IfcDataStore } from '@ifc-lite/parser';
import { asExpressIdRef } from '@/lib/placement-core.js';

type SourcePlacements = Map<number, number>;
const placedAt = new WeakMap<IfcDataStore, SourcePlacements>();

function sourcePlacements(store: IfcDataStore): SourcePlacements {
  const known = placedAt.get(store);
  if (known) return known;
  const counts = new Map<number, number>(), slots = new Map<string, number>();
  if (store.source.length === 0) {
    placedAt.set(store, counts);
    return counts;
  }
  const extractor = new EntityExtractor(store.source);
  // @raw-entity-enumeration-ok count the references in the immutable source file, before room edits.
  for (const id of store.entities.expressId) {
    // @raw-entity-enumeration-ok need the lexical kind of the original STEP value.
    const ref = store.entityIndex.byId.get(id);
    if (!ref) continue;
    let slot = slots.get(ref.type);
    if (slot === undefined) {
      slot = getAttributeNamesForSchema(ref.type, store.schemaVersion).indexOf('ObjectPlacement');
      slots.set(ref.type, slot);
    }
    if (slot < 0 || !extractor.isReference(ref, slot)) continue;
    const placement = asExpressIdRef(extractor.extractAttribute(ref, slot));
    if (placement === null) continue;
    counts.set(placement, (counts.get(placement) ?? 0) + 1);
  }
  placedAt.set(store, counts);
  return counts;
}

/** How many elements of the file use this very placement as their own. */
export function isSharedSourcePlacement(store: IfcDataStore, placementId: number): boolean {
  return (sourcePlacements(store).get(placementId) ?? 0) > 1;
}
