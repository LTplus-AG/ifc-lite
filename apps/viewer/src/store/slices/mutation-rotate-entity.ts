/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Viewer rotate of an entity whose IfcAxis2Placement3D leaves RefDirection
 * implicit (`$`, #8446), plus the re-mesh / peer tail every STEP rotate shares.
 *
 * The implicit case creates an IfcDirection seeded with the frame the
 * renderer already draws (`firstProjAxis(Axis)`, or +X with no Axis), links
 * it, and turns it. `rotateProductYaw` does those writes; they run in one
 * atomic draft and land in history as one batch, so a single undo restores
 * the `$` record and drops the new IfcDirection.
 */

import type { Refused } from '@/lib/refusal';
import type { Mutation } from '@ifc-lite/mutations';
import type { ViewerState } from '../index.js';
import { withHostedFillings } from '@/lib/commands/modeling/copy-elements';
import { remeshAfterCommit } from '@/lib/remesh/remesh-registry';
import { rotateProductYaw } from '@/lib/placement-edit.js';
import { newMutationBatchId } from './mutation-batch-tags.js';
import { remeshGridPlacementAfterCommit } from './mutation-grid-remesh';
import { publishMove } from './mutation-room-history.js';
import { recordModellingCommit, type ModellingStore } from './mutation-modelling-records.js';

type Get = () => ViewerState;
type RotateOutcome = { ok: true; newYawZ: number } | Refused;

/** Rotate an entity with an implicit RefDirection as one undo step. */
export function rotateImplicitRefEntity(
  store: ModellingStore, get: Get, modelId: string, expressId: number, deltaYaw: number,
): RotateOutcome {
  const batch = newMutationBatchId();
  const result = recordModellingCommit(store, modelId, (editor, dataStore) =>
    editor.runAtomic((draft) => rotateProductYaw(dataStore, draft.getMutationView(), draft, expressId, deltaYaw)), batch);
  if (!result.ok) return result;
  // The last write is the RefDirection's ratios: the one a grid remesh keys on.
  const mutations = get().mutationViews.get(modelId)?.getMutations() ?? [];
  presentEntityRotation(get, modelId, expressId, deltaYaw, mutations[mutations.length - 1] ?? null, { batch });
  return { ok: true, newYawZ: result.newYawZ };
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
  mutation: Mutation | null, continuing?: { batch: string; rooms?: readonly number[] },
): void {
  // Mirror to peers before asking the mesher so `snapshotFilePlacements` sees this turn already in the file (#14913).
  publishMove(get(), modelId, mutation, expressId, [0, 0, 0], deltaYaw);
  if (mutation && !remeshGridPlacementAfterCommit(get, modelId, expressId, mutation, continuing?.batch)) {
    const batch = continuing?.batch ?? newMutationBatchId();
    if (!continuing) get().tagMutationBatch([mutation.id], batch);
    const hosted = withHostedFillings(get(), modelId, [expressId]).filter((id) => id !== expressId);
    remeshAfterCommit(get, modelId, batch, [expressId, ...hosted, ...(continuing?.rooms ?? [])], 'turned');
  }
}
