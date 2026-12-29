/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { materializeCompactMesh } from '@ifc-lite/geometry/compact';
import { hostsOtherEntities } from '@ifc-lite/renderer/core';
import { getViewerStoreApi, settledStoreOf } from '@/store';
import { moveShapes } from '@/lib/geometry-backing/shape-moves';
import { getGlobalRenderer } from '@/lib/renderer-ref';
import { alignedMove, displayedMove } from './displayed-move.js';
import { standsAt } from './move-element.js';

/**
 * Bring the queued element moves of `modelId` into its geometry now, before a
 * heading or an alignment rebuilds it (#14907).
 *
 * A move changes the stored copies at once (`moveElementMesh`), but what is
 * drawn follows with the next frame, or once a lost graphics device is back. A
 * rebuild in between would start from a copy that has the move, and the queue
 * would then add it again, along axes that no longer hold.
 *
 * Exploded lifts share the queue but are in no stored copy, so they stay in it.
 * An element that has nothing to move here yet stays in it as well ({@link turnQueuedMoves}).
 */
export function settleQueuedMoves(modelId: string): void {
  const store = getViewerStoreApi(), state = store.getState();
  const moves = new Map([...state.pendingElementMoves ?? []].filter(([, move]) => move.modelId === modelId));
  if (moves.size === 0) return;
  const settled = settledStoreOf(store), renderer = getGlobalRenderer(), done = new Set<number>(), released = new Set<number>();
  const own = (state.models.get(modelId)?.geometryResult?.meshes ?? []).filter((mesh) => moves.has(mesh.expressId) && !hostsOtherEntities(mesh));
  for (const mesh of own) if (mesh.positions.length === 0) released.add(mesh.expressId); // only the renderer can bring these back
  const deltas = new Map([...moves].filter(([id]) => !released.has(id)).map(([id, { delta }]) => [id, delta]));
  const scene = renderer?.getScene();
  let redraw = false;
  // Everything that takes memory comes first: a move is added to what stands there, so one made in part could not be made
  // again, and the stored copy would be told of a move that did not happen.
  for (const mesh of own) if (deltas.has(mesh.expressId)) {
    materializeCompactMesh(mesh); // its records describe the place before
    settled.preserveMeshBuffers(mesh, false);
  }
  // `moveShapes` tells the copy in browser storage of it (#14895).
  moveShapes(scene ?? {}, deltas, (mesh) => settled.preserveMeshBuffers(mesh, false), (beforeWrite) => {
    // Written here and not through the scene, whose batches are uploaded again
    // anyway; while a device is being recovered it must not be given work.
    for (const mesh of own) {
      const delta = deltas.get(mesh.expressId);
      if (!delta) continue;
      beforeWrite(mesh);
      for (let i = 0; i < mesh.positions.length; i++) mesh.positions[i] += delta[i % 3];
      done.add(mesh.expressId);
      redraw = true;
    }
    for (const [id, delta] of deltas) if (scene?.translateInstancedEntity?.(id, [...delta])) done.add(id);
    return done.size;
  });
  if (done.size === 0) return;
  state.dropPendingElementMoves(done);
  renderer?.clearCaches();
  if (redraw) state.bumpGeometryContentVersion(true); // the repeated shapes and their stored moves hold
}

/**
 * Queue the moves of `modelId` that are still waiting along the axes that hold now. The queue has them as they show, so
 * after a new heading or alignment they would go the old way. Call it once the geometry stands there. `turned` false:
 * while the headings are taken off for a re-alignment.
 */
export function turnQueuedMoves(modelId: string, turned = true): void {
  const state = getViewerStoreApi().getState();
  for (const [id, { modelId: owner, delta, inModel, wait }] of state.pendingElementMoves ?? []) {
    if (owner !== modelId) continue;
    const at = standsAt(state, modelId, id);
    const now = turned ? displayedMove(state, modelId, inModel, at) : alignedMove(state, modelId, inModel, at);
    if (now.every((value, axis) => Math.abs(value - delta[axis]) < 1e-9)) continue;
    state.dropPendingElementMoves([id]);
    state.setPendingMeshTranslations(new Map([[id, now]]), { modelId, move: inModel, wait });
  }
}
