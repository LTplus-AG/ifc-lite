/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { EntityExtractor, getAttributeNamesForSchema, type IfcDataStore } from '@ifc-lite/parser';
import { asExpressIdRef } from '@/lib/placement-core.js';

interface SourcePlacements { counts: Map<number, number>; byProduct: Map<number, number> }
const placedAt = new WeakMap<IfcDataStore, SourcePlacements>();

function sourcePlacements(store: IfcDataStore): SourcePlacements {
  const known = placedAt.get(store);
  if (known) return known;
  const counts = new Map<number, number>(), byProduct = new Map<number, number>(), slots = new Map<string, number>();
  if (store.source.length === 0) {
    const empty = { counts, byProduct };
    placedAt.set(store, empty);
    return empty;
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
    byProduct.set(id, placement);
    counts.set(placement, (counts.get(placement) ?? 0) + 1);
  }
  const indexed = { counts, byProduct };
  placedAt.set(store, indexed);
  return indexed;
}

/** How many elements of the file use this very placement as their own. */
export function isSharedSourcePlacement(store: IfcDataStore, placementId: number): boolean {
  return (sourcePlacements(store).counts.get(placementId) ?? 0) > 1;
}

/** Match the native room writer's refusal when several source products use one placement. */
export function sharesSourcePlacement(store: IfcDataStore, entityId: number): boolean {
  const { byProduct, counts } = sourcePlacements(store);
  const placement = byProduct.get(entityId);
  return placement !== undefined && (counts.get(placement) ?? 0) > 1;
}
