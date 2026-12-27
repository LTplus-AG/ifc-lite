/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { Mutation, StoreEditor } from '@ifc-lite/mutations';
import type { IfcDataStore } from '@ifc-lite/parser';
import { iterateEffectiveEntities } from '@ifc-lite/data';
import { prepareGeneratedRoomUpdate } from '../../../../../packages/create/src/in-store/generated-room-update.js';
import { readAttributes } from '../../../../../packages/create/src/in-store/edit/placement-core.js';
import { GENERATED_SPACE_OBJECTTYPE } from '../../../../../packages/create/src/in-store/generate-spaces.js';
import { resolveRotationState, rotateProductYaw, setProductPosition, type RotateResult } from '@/lib/placement-edit';
import { effectiveStoreyId } from '@/lib/effective-storey';
import { remeshAfterCommit } from '@/lib/remesh/remesh-registry';
import { modelEditTarget, recordModellingCommit, type ModellingStore } from './mutation-modelling-records';
import { planHungRotation, resolveHungDisplayFrame } from './mutation-placement-frame.js';
import { newMutationBatchId } from './mutation-batch-tags';
import { toast } from '@/components/ui/toast';
import { resolve } from '@/i18n/registry';

function generatedRoomTarget(store: ModellingStore, modelId: string, expressId: number) {
  const target = modelEditTarget(store.getState(), modelId);
  if (!target || !/^IFC(WALL|WALLSTANDARDCASE|CURTAINWALL)$/.test(target.editor.getEntityType(expressId)?.toUpperCase() ?? '')) return null;
  return [...iterateEffectiveEntities(target.dataStore, target.view, ['IFCSPACE'])].some(({ expressId: id }) =>
    readAttributes(target.dataStore, target.view, target.editor, id)?.[4] === GENERATED_SPACE_OBJECTTYPE) ? target : null;
}

/** Only a successful collaboration fallback reports that room updates were skipped. */
export function notifySkippedRoomRotation(store: ModellingStore, modelId: string, expressId: number): void {
  if (generatedRoomTarget(store, modelId, expressId)) toast.info(resolve('roomTool.update.unresolvedPlacement'));
}

/** Read room dependencies before a placement edit, then publish both together. */
function withGeneratedRooms<T>(
  store: ModellingStore, modelId: string, expressId: number,
  edit: (editor: StoreEditor, data: IfcDataStore) => T,
  continuingBatch?: string, remeshRooms = true,
): { result: T; mutation: Mutation | null; mutationIds: readonly string[]; batch: string; rooms: number[] } | null {
  const target = generatedRoomTarget(store, modelId, expressId);
  if (!target) return null;
  const storeyId = effectiveStoreyId(target.dataStore, target.view, expressId);
  if (storeyId === undefined) return null;
  const batch = continuingBatch ?? newMutationBatchId();
  const committed = recordModellingCommit(store, modelId, editor => editor.runAtomic(draft => {
    const update = prepareGeneratedRoomUpdate(target.dataStore, draft, [storeyId]);
    const view = draft.getMutationView(), cursor = view.getMutationCount();
    const result = edit(draft, target.dataStore);
    // Capture the placement writes before room regeneration appends its writes.
    const opMuts = view.getMutations(cursor);
    const mutation = opMuts.at(-1) ?? null;
    return { result, mutation, mutationIds: opMuts.map(entry => entry.id), rooms: mutation ? update() : [] };
  }), batch);
  if (remeshRooms && committed.rooms.length) remeshAfterCommit(store.getState, modelId, batch, committed.rooms, 'shape');
  return { result: committed.result, mutation: committed.mutation, mutationIds: committed.mutationIds, batch, rooms: committed.rooms };
}

/** Room regeneration for a wall that bounds generated rooms, prepared inside the caller's draft before its edit. */
export function prepareWallRoomUpdate(store: ModellingStore, modelId: string, expressId: number): ((draft: StoreEditor) => () => number[]) | null {
  const target = generatedRoomTarget(store, modelId, expressId);
  if (!target) return null;
  const storeyId = effectiveStoreyId(target.dataStore, target.view, expressId);
  if (storeyId === undefined) return null;
  return draft => prepareGeneratedRoomUpdate(target.dataStore, draft, [storeyId]);
}

/** Inspector and gizmo translations share the move command's room updater. */
export function moveWithGeneratedRooms(
  store: ModellingStore, modelId: string, expressId: number,
  coordinates: [number, number, number], continuingBatch?: string,
) {
  return withGeneratedRooms(store, modelId, expressId,
    (editor, data) => setProductPosition(data, editor.getMutationView(), editor, expressId, coordinates, { refreshAttachedTops: false }),
    continuingBatch);
}

/** Explicit and implicit RefDirection rotations use the same room/history path. */
export function rotateWithGeneratedRooms(store: ModellingStore, modelId: string, expressId: number, angle: number) {
  const target = modelEditTarget(store.getState(), modelId);
  // An unresolved STEP placement still belongs to the existing collab path.
  if (!target || !resolveRotationState(target.dataStore, target.view, target.editor, expressId)) return null;
  const hungBefore = resolveHungDisplayFrame(target.dataStore, target.view, target.editor, expressId);
  const planned = hungBefore ? planHungRotation(target.dataStore, target.view, target.editor, hungBefore, angle) : null;
  if (planned && !planned.ok) {
    const result: RotateResult & { message?: typeof planned.message } = planned;
    return { result, mutation: null, mutationIds: [] as readonly string[], batch: '', rooms: [] as number[] };
  }
  return withGeneratedRooms(store, modelId, expressId,
    (editor, data) => rotateProductYaw(
      data, editor.getMutationView(), editor, expressId, angle,
      planned?.ok ? { targetRefDirection: planned.localRef } : undefined,
    ), undefined, false);
}
