/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { copiedProductsInStore, type CopyContext } from '@ifc-lite/create';
import type { IfcDataStore } from '@ifc-lite/parser';
import { isFileRecordPath } from '@/lib/collab/room-hosted.js';
import { pathForEntity } from '@/lib/collab/entity-paths.js';
import { refusal, type Refusal } from '@/lib/refusal';
import type { ViewerState } from '@/store';
import { isMoved } from '@/store/slices/room-wall-joins';

/** Whether an element of a room model was drawn in the room: only the elements of the file have a placement of the file. */
export function drawnInRoom(store: IfcDataStore, id: number): boolean {
  const placement = store.sharedFile?.records.get(id)?.attributes[5];
  const path = typeof placement === 'string' && /^#\d+$/.test(placement) ? pathForEntity(store, Number(placement.slice(1))) : null;
  return path !== null && !isFileRecordPath(path);
}

/**
 * Why someone who joined a shared room cannot copy `ids`, or null (#14903). The room does not have the elements of the
 * shared file in full, so a copy of one would lack a part of its shape or its data. A move in a room is a transform
 * beside the IFC placement, which a copy is made from: the copy would stand where its source was before. That is so
 * from the moment of the move, also while the element is still new in this model.
 */
export function roomCopyRefusal(state: ViewerState, ctx: CopyContext, ids: readonly number[]): Refusal | null {
  const { store } = ctx, view = ctx.editor.getMutationView();
  if (!store.sharedFile) return null;
  const copied = copiedProductsInStore(ctx, ids).filter((id) => !view.isDeleted(id));
  if (copied.some((id) => !view.getNewEntity(id) && !drawnInRoom(store, id))) return refusal('notices.edit.copySharedFileElement');
  // A bare opening travels with its host but is not a separately selectable copy product.
  const moved = (id: number) => isMoved(state, store, id);
  const movedWithHost = (id: number) => ctx.voids.get(id)?.some(({ id: opening }) => !view.isDeleted(opening) && moved(opening));
  return copied.some((id) => moved(id) || movedWithHost(id)) ? refusal('notices.edit.copyMovedInRoom') : null;
}
