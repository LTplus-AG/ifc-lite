/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Atomic STEP placement writes for viewer move, position, and rotate actions
 * (#8446, #15403), plus the re-mesh / peer tail every STEP rotate shares.
 *
 * All helpers route through `@ifc-lite/create`'s copy-on-write placement editors
 * (`translateProduct` / `setProductPosition` / `rotateProductYaw`) inside one
 * local-only atomic batch (`mirror = false`), so cloning shared placement
 * records or materialising an implicit `$` RefDirection lands as ONE undoable
 * step while `publishMove` remains the room's sole placement update.
 */

import { refused, refusal, type Refused } from '@/lib/refusal';
import { toast } from '@/components/ui/toast';
import { resolve } from '@/i18n/registry';
import type { Mutation, StoreEditor } from '@ifc-lite/mutations';
import type { IfcDataStore } from '@ifc-lite/parser';
import type { ViewerState } from '../index.js';
import { moveInModelAxes } from '@/lib/model-placement/parent-axes';
import { withHostedFillings } from '@/lib/commands/modeling/copy-elements';
import { remeshAfterCommit } from '@/lib/remesh/remesh-registry';
import {
  resolvePlacementChain,
  resolveRotationState,
  rotateProductYaw,
  setProductPosition,
  translateProduct,
  verticalRefDirectionRefusal,
  type TranslateResult,
} from '@/lib/placement-edit.js';
import { modelUnavailable } from '../mutation-permission.js';
import { newMutationBatchId } from './mutation-batch-tags.js';
import { planHungRotation, resolveHungDisplayFrame, resolveHungRotationRef } from './mutation-placement-frame.js';
import { remeshGridPlacementAfterCommit } from './mutation-grid-remesh';
import { publishMove } from './mutation-room-history.js';
import { modelEditTarget, recordResolvedModellingCommit, type ModellingStore } from './mutation-modelling-records.js';

type Get = () => ViewerState;
type RotateOutcome = { ok: true; newYawZ: number } | Refused;
type TranslateWriteOutcome = {
  ok: true;
  newCoordinates: [number, number, number];
  mutation: Mutation | null;
  mutationIds: readonly string[];
  batch: string;
  carried: readonly number[];
  leftBehind: readonly number[];
} | Refused;

const SHARED_LP_PREFIX = 'Cannot split shared IfcLocalPlacement';
const MOVE_2D_Z_PREFIX = 'Cannot move a 2D placement along Z';
const ROTATE_2D_PREFIX = 'Cannot rotate a 2D ';
const ROTATE_VERTICAL_PREFIX = 'Cannot rotate about Z:';

/** Surface a non-silent notice when unowned relative followers stayed behind on a split shared placement (#15403). */
export function notifyLeftBehindFollowers(leftBehind: readonly number[] | undefined): void {
  if (!leftBehind?.length) return;
  console.warn(`[placement] Unowned relative followers stayed on the shared placement: ${leftBehind.map((id) => `#${id}`).join(', ')}`);
  toast.info(resolve('notices.edit.sharedPlacementFollowersStayed', { count: leftBehind.length }));
}

/** Turn internal shared-placement and 2D-placement refusals into localized user notices, keeping record ids in the console. */
export function formatPlacementRefusal(kind: 'move' | 'rotate', raw: { reason: string }): Refused {
  if (raw.reason.startsWith(SHARED_LP_PREFIX)) {
    console.warn(`[placement] ${raw.reason}`);
    return refused({
      reason: raw.reason,
      message: { labelKey: kind === 'move' ? 'notices.edit.sharedPlacementMove' : 'notices.edit.sharedPlacementRotate' },
    });
  }
  if (raw.reason.startsWith(MOVE_2D_Z_PREFIX)) {
    return refused({ reason: raw.reason, message: { labelKey: 'notices.edit.placement2dMoveZ' } });
  }
  if (raw.reason.startsWith(ROTATE_2D_PREFIX)) {
    return refused({ reason: raw.reason, message: { labelKey: 'notices.edit.placement2dRotate' } });
  }
  if (raw.reason.startsWith(ROTATE_VERTICAL_PREFIX)) {
    return refused({ reason: raw.reason, message: { labelKey: 'notices.edit.rotationVertical' } });
  }
  return refused(raw);
}

function committedMutation(get: Get, modelId: string, id: string | null): Mutation | null {
  if (!id) return null;
  const stack = get().undoStacks.get(modelId) ?? [];
  for (let i = stack.length - 1; i >= 0; i--) {
    if (stack[i].id === id) return stack[i];
  }
  return null;
}

function commitOwnedMove(
  store: ModellingStore, get: Get, modelId: string, expressId: number, continuingBatch: string | undefined,
  write: (dataStore: IfcDataStore, draft: StoreEditor) => TranslateResult,
): TranslateWriteOutcome {
  const target = modelEditTarget(get(), modelId);
  if (!target) return refused(modelUnavailable(modelId));
  const batch = continuingBatch ?? newMutationBatchId();
  const committed = recordResolvedModellingCommit(store, target, (editor, dataStore) =>
    editor.runAtomic((draft) => {
      const view = draft.getMutationView(), cursor = view.getMutationCount();
      const result = write(dataStore, draft);
      if (!result.ok) return { result, mutationId: null as string | null, mutationIds: [] as string[] };
      const movedPointId = resolvePlacementChain(dataStore, view, draft, expressId)?.cartesianPointId;
      const muts = view.getMutations(cursor);
      const placed = muts.find((m) => m.type === 'UPDATE_POSITIONAL_ATTRIBUTE' && m.entityId === movedPointId)
        ?? muts[muts.length - 1] ?? null;
      return { result, mutationId: placed?.id ?? null, mutationIds: muts.map((m) => m.id) };
    }), batch, true, undefined, undefined, false);
  if (!committed.result.ok) return formatPlacementRefusal('move', committed.result);
  return {
    ok: true,
    newCoordinates: committed.result.newCoordinates,
    mutation: committedMutation(get, modelId, committed.mutationId),
    mutationIds: committed.mutationIds,
    batch,
    carried: committed.result.carried ?? [],
    leftBehind: committed.result.leftBehind ?? [],
  };
}

/** Translate an entity's STEP placement with copy-on-write ownership as one undo step (#15403). */
export function writeOwnedTranslation(
  store: ModellingStore, get: Get, modelId: string, expressId: number,
  nativeDelta: [number, number, number], continuingBatch?: string,
): TranslateWriteOutcome {
  return commitOwnedMove(store, get, modelId, expressId, continuingBatch, (dataStore, draft) =>
    translateProduct(dataStore, draft.getMutationView(), draft, expressId, nativeDelta, { refreshAttachedTops: false }));
}

/** Set an entity's exact STEP placement coordinates with copy-on-write ownership as one undo step (#15403). */
export function writeOwnedPosition(
  store: ModellingStore, get: Get, modelId: string, expressId: number,
  nativePosition: [number, number, number], continuingBatch?: string,
): TranslateWriteOutcome {
  return commitOwnedMove(store, get, modelId, expressId, continuingBatch, (dataStore, draft) =>
    setProductPosition(dataStore, draft.getMutationView(), draft, expressId, nativePosition, { refreshAttachedTops: false }));
}

/** Rotate an entity's STEP placement (explicit or implicit RefDirection) with copy-on-write as one undo step. */
export function rotateStepEntity(
  store: ModellingStore, get: Get, modelId: string, expressId: number, deltaYaw: number,
): RotateOutcome {
  const target = modelEditTarget(get(), modelId);
  if (!target) return refused(modelUnavailable(modelId));
  const state = resolveRotationState(target.dataStore, target.view, target.editor, expressId);
  if (!state) return refused(refusal('notices.edit.rotationChain'));
  const hungBefore = resolveHungDisplayFrame(target.dataStore, target.view, target.editor, expressId);
  if (hungBefore) {
    if (deltaYaw === 0) {
      const ref = resolveHungRotationRef(target.dataStore, target.view, target.editor, hungBefore);
      return { ok: true, newYawZ: Math.atan2(ref[1], ref[0]) };
    }
  } else {
    const vertical = verticalRefDirectionRefusal(state);
    if (vertical) return refused({ reason: vertical, message: { labelKey: 'notices.edit.rotationVertical' } });
    if (deltaYaw === 0) return { ok: true, newYawZ: state.yawZ };
  }
  const planned = hungBefore ? planHungRotation(target.dataStore, target.view, target.editor, hungBefore, deltaYaw) : null;
  if (planned && !planned.ok) {
    if (planned.reason.startsWith('Cannot rotate about Z:')) {
      return refused({ reason: planned.reason, message: { labelKey: 'notices.edit.rotationVertical' } });
    }
    return formatPlacementRefusal('rotate', planned);
  }
  const origUp = moveInModelAxes(get(), modelId, expressId, [0, 0, 1], true)[1];
  const batch = newMutationBatchId();
  const committed = recordResolvedModellingCommit(store, target, (editor, dataStore) =>
    editor.runAtomic((draft) => {
      const view = draft.getMutationView(), cursor = view.getMutationCount();
      const result = rotateProductYaw(
        dataStore, view, draft, expressId, deltaYaw,
        planned?.ok ? { targetRefDirection: planned.localRef } : undefined,
      );
      if (!result.ok) return { result, mutationId: null as string | null, mutationIds: [] as string[] };
      const muts = view.getMutations(cursor);
      return { result, mutationId: muts[muts.length - 1]?.id ?? null, mutationIds: muts.map((m) => m.id) };
    }), batch, true, undefined, undefined, false);
  if (!committed.result.ok) return formatPlacementRefusal('rotate', committed.result);
  const postUp = moveInModelAxes(get(), modelId, expressId, [0, 0, 1], false)[1];
  const flipped = (origUp < 0) !== (postUp < 0);
  presentEntityRotation(get, modelId, expressId, flipped ? -deltaYaw : deltaYaw, committedMutation(get, modelId, committed.mutationId), {
    batch,
    carried: committed.result.carried,
    mutationIds: committed.mutationIds,
  });
  notifyLeftBehindFollowers(committed.result.leftBehind);
  const hungAfter = resolveHungDisplayFrame(target.dataStore, target.view, target.editor, expressId);
  const newYawZ = planned?.ok
    ? planned.newDisplayYaw
    : (hungAfter
      ? (() => {
          const ref = resolveHungRotationRef(target.dataStore, target.view, target.editor, hungAfter);
          return Math.atan2(ref[1], ref[0]);
        })()
      : committed.result.newYawZ);
  return { ok: true, newYawZ };
}

/**
 * Mesh a turned element again, and mirror the turn to peers (#14913).
 *
 * The file turns the element about its placement point, in the axes of its
 * parent placement, with its openings, their doors and windows and the parts
 * of an assembly. The mesher reads all of that; turning the drawn mesh would
 * have to repeat it, for GPU copies and for every stored copy as well. Undo and
 * redo of `batch` mesh the element again too.
 */
export function presentEntityRotation(
  get: Get, modelId: string, expressId: number, deltaYaw: number,
  mutation: Mutation | null,
  continuing?: { batch: string; rooms?: readonly number[]; carried?: readonly number[]; mutationIds?: readonly string[] },
): void {
  // Mirror to peers before asking the mesher so `snapshotFilePlacements` sees this turn already in the file (#14913).
  publishMove(get(), modelId, mutation, expressId, [0, 0, 0], deltaYaw, continuing?.mutationIds);
  if (mutation && !remeshGridPlacementAfterCommit(get, modelId, expressId, mutation, continuing?.batch)) {
    const batch = continuing?.batch ?? newMutationBatchId();
    if (!continuing) get().tagMutationBatch([mutation.id], batch);
    const hosted = withHostedFillings(get(), modelId, [expressId]).filter((id) => id !== expressId);
    const targets = [...new Set([expressId, ...hosted, ...(continuing?.carried ?? []), ...(continuing?.rooms ?? [])])];
    remeshAfterCommit(get, modelId, batch, targets, 'turned');
  }
}
