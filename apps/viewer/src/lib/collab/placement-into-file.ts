/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * A move or turn by someone else in a shared room, written into the edits of
 * the model it was shared from, so that the saved file has it (#14949).
 *
 * Only the difference to what the edits already hold is added: changes of the
 * person who shared the model that the room never saw stay as they are.
 */

import { EntityExtractor, type IfcDataStore } from '@ifc-lite/parser';
import type { StoreEditor } from '@ifc-lite/mutations';
import type { ViewerState } from '@/store/index.js';
import { getOrCreateStoreEditor, writeView } from '@/store/slices/mutationSlice.editor.js';
import { opfsPlacementRefusal } from '@/lib/model-placement/opfs-edit-admission.js';
import { moveInModelAxes } from '@/lib/model-placement/parent-axes.js';
import { pointToNative } from '@/lib/length-unit-scale.js';
import { asExpressIdRef, readPlacementAttributes, resolvePlacementChain } from '@/lib/placement-core.js';
import { resolveRotationState, rotateProductYaw } from '@/lib/placement-rotate.js';
import '@/lib/placement-edit.boot';
import { noteOrigin } from './sent-edits.js';

type Vec3 = [number, number, number];

const placedAt = new WeakMap<IfcDataStore, Map<number, number>>();

/** How many elements of the file use this very placement as their own. */
function elementsAt(store: IfcDataStore, placementId: number): number {
  let counts = placedAt.get(store);
  if (!counts) {
    counts = new Map();
    const extractor = new EntityExtractor(store.source);
    // @raw-entity-enumeration-ok which records the file itself shares; an edit gives an element its own
    for (const id of store.entities.expressId) {
      const ref = store.entityIndex.byId.get(id), at = ref ? asExpressIdRef(extractor.extractEntity(ref)?.attributes?.[5]) : null;
      if (at !== null) counts.set(at, (counts.get(at) ?? 0) + 1);
    }
    placedAt.set(store, counts);
  }
  return counts.get(placementId) ?? 0;
}

/** Whether edits of this model end up in an IFC file of its own. A model rebuilt from a room, or an IFCX file, has none. */
export function hasOwnFile(store: IfcDataStore): boolean {
  return store.sourceKind !== 'tabular' && store.source.length > 0;
}

/**
 * Add `move` (metres, the model's axes, Y-up) and `yaw` to the element's own
 * placement. Answers the records whose earlier edits no longer place it, or
 * null when nothing was written: no simple placement, or one it shares.
 *
 * The element gets its own point, axes and direction first. Files share those
 * records freely, and writing into one would move or turn the others too.
 */
export function placementIntoFile(
  get: () => ViewerState, modelId: string, entityId: number, move: Readonly<Vec3>, yaw: number,
): number[] | null {
  const store = get().models.get(modelId)?.ifcDataStore, view = writeView(get, modelId);
  const editor = view && getOrCreateStoreEditor(get, () => {}, modelId);
  if (!store || !view || !editor || opfsPlacementRefusal(get().models, modelId, entityId)) return null;
  const chain = resolvePlacementChain(store, view, editor, entityId);
  if (!chain || editor.getEntityType(chain.axisPlacementId)?.toUpperCase() !== 'IFCAXIS2PLACEMENT3D') return null;
  if (!view.getNewEntity(chain.localPlacementId) && elementsAt(store, chain.localPlacementId) > 1) return null;
  // The parent's axes, as the model has them, are orthonormal: projecting on them turns the move back.
  const along = ([[1, 0, 0], [0, 1, 0], [0, 0, 1]] as const).map((axis) => {
    const [x, y, z] = moveInModelAxes(get(), modelId, entityId, axis);
    return x * move[0] + y * move[1] + z * move[2];
  }) as Vec3;
  const native = pointToNative(store, along), next = chain.coordinates.map((value, i) => value + native[i]) as Vec3;
  if (!next.every(Number.isFinite)) return null;
  const before = view.getMutationCount();
  try {
    return editor.runAtomic((draft) => {
      const written = draft.getMutationView(), replaced: number[] = [];
      const own = (id: number, type: string, holder: number, slot: number): number => {
        if (written.getNewEntity(id)) return id;
        const attributes = readPlacementAttributes(store, written, draft, id)!;
        const fresh = draft.addEntity(type, attributes.map((value) => {
          const ref = asExpressIdRef(value);
          return ref === null ? value as never : `#${ref}`;
        })).expressId;
        draft.setPositionalAttribute(holder, slot, `#${fresh}`);
        replaced.push(id);
        return fresh;
      };
      const axes = own(chain.axisPlacementId, 'IfcAxis2Placement3D', chain.localPlacementId, 1);
      if (move.some((value) => value !== 0)) draft.setPositionalAttribute(own(chain.cartesianPointId, 'IfcCartesianPoint', axes, 0), 0, next);
      if (yaw !== 0) turn(store, draft, entityId, yaw, (id) => own(id, 'IfcDirection', axes, 2));
      return replaced;
    });
  } catch (error) {
    console.warn(`[collab] a move of #${entityId} is not in the file:`, error);
    return null;
  } finally {
    noteOrigin(view, view.getMutations(before).map(({ id }) => id), 'theirs');
  }
}

/** Throws when the turn cannot be written, which takes the move back too. */
function turn(store: IfcDataStore, draft: StoreEditor, entityId: number, yaw: number, own: (directionId: number) => number): void {
  const view = draft.getMutationView(), direction = resolveRotationState(store, view, draft, entityId)?.refDirectionId;
  if (direction) own(direction);
  const result = rotateProductYaw(store, view, draft, entityId, yaw);
  if (!result.ok) throw new Error(result.reason);
}
