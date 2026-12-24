/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { hostsOtherEntities } from '@ifc-lite/renderer/core';
import { getViewerStoreApi, settledStoreOf } from '@/store';
import { getGlobalRenderer } from '@/lib/renderer-ref';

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
 * An element that has nothing to move here yet stays in it as well.
 */
export function settleQueuedMoves(modelId: string): void {
  const store = getViewerStoreApi(), state = store.getState();
  const moves = new Map([...state.pendingElementMoves ?? []].filter(([, move]) => move.modelId === modelId));
  if (moves.size === 0) return;
  const settled = settledStoreOf(store), renderer = getGlobalRenderer(), done = new Set<number>(), released = new Set<number>();
  const own = (state.models.get(modelId)?.geometryResult?.meshes ?? []).filter((mesh) => moves.has(mesh.expressId) && !hostsOtherEntities(mesh));
  for (const mesh of own) if (mesh.positions.length === 0) released.add(mesh.expressId); // only the renderer can bring these back
  for (const mesh of own) {
    if (released.has(mesh.expressId)) continue;
    const { delta } = moves.get(mesh.expressId)!;
    settled.preserveMeshBuffers(mesh, false);
    for (let i = 0; i < mesh.positions.length; i++) mesh.positions[i] += delta[i % 3];
    done.add(mesh.expressId);
  }
  // Written here and not through the scene, whose batches are uploaded again
  // anyway; while a device is being recovered it must not be given work.
  const redraw = done.size > 0;
  const scene = renderer?.getScene();
  for (const [id, { delta }] of moves) {
    if (!released.has(id) && scene?.translateInstancedEntity?.(id, [...delta])) done.add(id);
  }
  if (done.size === 0) return;
  state.dropPendingElementMoves(done);
  renderer?.clearCaches();
  if (redraw) state.bumpGeometryContentVersion();
}
