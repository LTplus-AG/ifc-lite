/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */
import { refusalFrom, refused, RefusalError, type Refused } from '@/lib/refusal';
import type { Mutation } from '@ifc-lite/mutations';
import { readStoreyInventory, readTopAttachment } from '@ifc-lite/create';
import { resolvePlacementChain, setProductPosition } from '@/lib/placement-edit';
import { placementGraph } from '@/lib/model-placement/placement-dependents';
import { remeshAfterCommit } from '@/lib/remesh/remesh-registry';
import { modelEditTarget, recordModellingEdit, type ModellingStore } from './mutation-modelling-records';
import { prepareWallRoomUpdate } from './mutation-placement-rooms';
/** `mutation` is the element's placement write (else the batch's last), for the room's record of the move. */
type Outcome = { ok: true; newCoordinates: [number, number, number]; mutation?: Mutation; remesh: () => void } | Refused;
/** Roof/slab moves and their attached tops are one reversible edit, including gizmo batches. */
export function moveAttachedTargetIn(store: ModellingStore, modelId: string, id: number, native: [number, number, number], batchId?: string): Outcome | null {
  const target = modelEditTarget(store.getState(), modelId);
  if (!target) return null;
  const type = target.editor.getEntityType(id)?.toUpperCase() ?? '';
  // A slab-bound element refits its own top; a storey-bound one keeps the plain move.
  const attached = typeof target.view.getPropertyValue(id, 'IfcLite_StoreyAttachment', 'TopConstraint') === 'string'
    && readTopAttachment(readStoreyInventory(target.dataStore, target.view), id)?.targetElementId !== undefined;
  if (!/^(IFCROOF|IFCSLAB|IFCSLABSTANDARDCASE|IFCSLABELEMENTEDCASE)$/.test(type) && !attached) return null;
  const rooms = type.startsWith('IFCWALL') && attached ? prepareWallRoomUpdate(store, modelId, id) : null;
  const pointId = resolvePlacementChain(target.dataStore, target.view, target.editor, id)?.cartesianPointId;
  try {
    const result = recordModellingEdit(store, modelId, (_methods, draft) => {
      const update = rooms?.(draft);
      const view = draft.getMutationView(), cursor = view.getMutationCount();
      const result = setProductPosition(target.dataStore, view, draft, id, native);
      if (!result.ok) throw new RefusalError(result);
      // The element's own placement write, before refits of attached elements: the room's record of the move goes on
      // it, since a peer's edit of another element can drop that element's writes from history.
      const placed = view.getMutations(cursor).find(entry => entry.type === 'UPDATE_POSITIONAL_ATTRIBUTE' && entry.entityId === pointId);
      return { ...result, rooms: update ? update() : [], placed };
    }, batchId);
    const undo = store.getState().undoStacks.get(modelId)?.at(-1);
    const batch = undo ? store.getState().mutationBatchTags.get(undo.id) ?? null : null;
    const view = store.getState().mutationViews.get(modelId) ?? null;
    const carried = placementGraph(target.dataStore, view).dependents([id]);
    const targets = [id, ...carried, ...(result.remesh ?? []), ...result.rooms];
    return { ok: true, newCoordinates: native, mutation: result.placed ?? undo,
      remesh: () => remeshAfterCommit(store.getState, modelId, batch, targets, 'shape') };
  } catch (error) { return refused(refusalFrom(error)); }
}
