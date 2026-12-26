/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { EntityExtractor, getAttributeNamesForSchema, type IfcDataStore } from '@ifc-lite/parser';
import { StoreEditor } from '@ifc-lite/mutations';
import { createModelMutationView } from '@/utils/model-mutation-view';
import { placementGraph } from '@/lib/model-placement/placement-dependents';
import { ensureOwnedPlacement } from '../../../../../packages/create/src/in-store/edit/placement-ownership.js';
import { asExpressIdRef, resolvePlacementChain } from '@/lib/placement-core.js';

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

// A guest has no editable IFC view. Resolve shared roots once against a
// detached copy of the portable file, using the same ownership rules as export.
const splitChildren = new WeakMap<IfcDataStore, Map<number, ReadonlySet<number>>>();
export function portableChildren(store: IfcDataStore, id: number): ReadonlySet<number> | null {
  const placement = sourcePlacements(store).byProduct.get(id);
  if (placement === undefined || store.getEntity(placement)?.type.toUpperCase() !== 'IFCLOCALPLACEMENT') {
    // Grid-bound products cannot be written. Only their own mesh moves.
    return new Set();
  }
  if (!isSharedSourcePlacement(store, placement)) return null;
  let cache = splitChildren.get(store);
  if (!cache) {
    cache = new Map();
    splitChildren.set(store, cache);
  }
  const known = cache.get(id);
  if (known) return known;
  const view = createModelMutationView(store, 'portable-placement');
  const editor = new StoreEditor(store, view);
  const chain = resolvePlacementChain(store, view, editor, id);
  const owned = chain && ensureOwnedPlacement(store, view, editor, id, chain, { point: true });
  const children = owned?.ok ? placementGraph(store, view).dependents([id]) : new Set<number>();
  cache.set(id, children);
  return children;
}
