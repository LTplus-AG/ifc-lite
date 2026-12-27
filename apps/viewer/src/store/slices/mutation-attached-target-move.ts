/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */
import { refusalFrom, refused, RefusalError, type Refused } from '@/lib/refusal';
import type { Mutation } from '@ifc-lite/mutations';
import { readStoreyInventory, readTopAttachment } from '@ifc-lite/create';
import { resolvePlacementChain, setProductPosition } from '@/lib/placement-edit';
import { remeshAfterCommit } from '@/lib/remesh/remesh-registry';
import { modelEditTarget, recordModellingEdit, type ModellingStore } from './mutation-modelling-records';
import { prepareWallRoomUpdate } from './mutation-placement-rooms';
import { formatPlacementRefusal } from './mutation-rotate-entity.js';
/** `mutation` is the element's placement write (else the batch's last), for the room's record of the move. */
type Outcome = {
  ok: true;
  newCoordinates: [number, number, number];
  mutation?: Mutation;
  mutationIds: readonly string[];
  leftBehind: readonly number[];
  remesh: () => void;
} | Refused;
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
  try {
    const result = recordModellingEdit(store, modelId, (_methods, draft) => {
      const update = rooms?.(draft);
      const view = draft.getMutationView(), cursor = view.getMutationCount();
      const result = setProductPosition(target.dataStore, view, draft, id, native);
      if (!result.ok) throw new RefusalError(result);
      // Resolve after setProductPosition so a copy-on-write point clone is matched (#15403).
      const movedPointId = resolvePlacementChain(target.dataStore, view, draft, id)?.cartesianPointId;
      // The element's own placement write, before refits of attached elements: the room's record of the move goes on
      // it, since a peer's edit of another element can drop that element's writes from history.
      const opMuts = view.getMutations(cursor);
      const placed = opMuts.find(entry => entry.type === 'UPDATE_POSITIONAL_ATTRIBUTE' && entry.entityId === movedPointId);
      return { ...result, rooms: update ? update() : [], placed, mutationIds: opMuts.map(entry => entry.id) };
    }, batchId);
    const undo = store.getState().undoStacks.get(modelId)?.at(-1);
    const batch = undo ? store.getState().mutationBatchTags.get(undo.id) ?? null : null;
    // Only the moved body, refits and rooms are required. prepareRemeshTargets
    // adds placement children from the current graph on commit and replay so
    // a colour-merged child cannot veto the other replacements (#14992).
    const targets = [...new Set([id, ...(result.remesh ?? []), ...result.rooms])];
    // Caller must publish the move to the room before invoking `remesh()` so `snapshotFilePlacements` sees it (#15403).
    return {
      ok: true,
      newCoordinates: result.newCoordinates,
      mutation: result.placed ?? undo,
      mutationIds: result.mutationIds,
      leftBehind: result.leftBehind ?? [],
      remesh: () => remeshAfterCommit(store.getState, modelId, batch, targets, 'moved', [id]),
    };
  } catch (error) {
    const raw = refusalFrom(error);
    return typeof raw === 'object' && raw && 'reason' in raw ? formatPlacementRefusal('move', raw) : refused(raw);
  }
}
