/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { useEffect, useRef, type MutableRefObject } from 'react';
import type { MeshData } from '@ifc-lite/geometry';
import type { Renderer } from '@ifc-lite/renderer';
import { getViewerStoreApi, settledStoreOf } from '@/store';
import { moveShapes } from '@/lib/geometry-backing/moved-shapes';
import { bringToLevel, heldLift, noteHeldLift } from '@/lib/held-lift';
import { currentLevelYForModels, sceneLevelY } from '@/lib/level-arrival';
import { redrawReleasedShapes } from '@/lib/geometry-backing/released-redraw';
import { sceneGeometryReleased } from '@/lib/geometry-backing/scene-released';
import { runGpuUpload } from './gpu-upload-guard.js';

type Scene = ReturnType<Renderer['getScene']>;

type PlacementMutation =
  | { kind: 'translations'; pending: Map<number, [number, number, number]> | null }
  | { kind: 'rotations'; pending: Map<number, { angle: number; pivot: [number, number, number] }> | null };

type Params = PlacementMutation & {
  rendererRef: MutableRefObject<Renderer | null>;
  isInitialized: boolean;
  gpuRecoveryEpoch: number;
  clearPending: () => void;
};

/**
 * Move the elements in the scene, then note how much of each move was an Exploded lift; the rest was a move by
 * hand. Meshes the scene does not draw, such as those of a hidden model, get the lift here, so that whoever
 * reads the store finds one height.
 */
function translateMeshes(scene: Scene, pending: Map<number, [number, number, number]>, beforeWrite: (mesh: MeshData) => void): number {
  const state = getViewerStoreApi().getState();
  if (state.levelOffsetsBeforePending === null) return scene.translateMeshesForEntities(pending, beforeWrite); // moves by hand alone
  const before = sceneLevelY(state), now = currentLevelYForModels(state.models, state.appliedEntityLevelOffsets);
  const liftOf = (id: number) => (now.get(id) ?? 0) - (before.get(id) ?? 0);
  const note = (mesh: MeshData) => {
    beforeWrite(mesh);
    const lifted = liftOf(mesh.expressId);
    if (lifted !== 0) noteHeldLift(mesh.positions, heldLift(mesh) + lifted);
  };
  // The scene skips a sum of zero. If a move by hand cancels a lift, the arrays hold another lift all the same: both are made one by one.
  const cancelled = [...pending].filter(([id, [x, y, z]]) => x === 0 && y === 0 && z === 0 && liftOf(id) !== 0).map(([id]) => id);
  if (cancelled.length > 0) {
    scene.translateMeshesForEntities(new Map(cancelled.map((id) => [id, [0, liftOf(id), 0]])), note);
    scene.translateMeshesForEntities(new Map(cancelled.map((id) => [id, [0, -liftOf(id), 0]])), beforeWrite);
  }
  const moved = cancelled.length + scene.translateMeshesForEntities(pending, note);
  for (const { geometryResult } of state.models.values()) if (geometryResult) bringToLevel(geometryResult.meshes, now, beforeWrite);
  redrawReleasedShapes([...state.models.values()].map((model) => model.geometryResult?.meshes ?? []), (id) => liftOf(id) !== 0,
    sceneGeometryReleased({ getScene: () => scene }));
  return moved;
}

/** Consume the CPU delta once; a failed GPU stage retries only its dirty batches. */
export function usePlacementMutationDrain(params: Params): void {
  const { rendererRef, isInitialized, gpuRecoveryEpoch, kind, pending, clearPending } = params;
  const needsGpuRetry = useRef(false);

  useEffect(() => {
    if (!isInitialized || (pending === null && !needsGpuRetry.current)) return;
    const renderer = rendererRef.current;
    if (!renderer) return;
    const device = renderer.getGPUDevice();
    const pipeline = renderer.getPipeline();
    if (!device || !pipeline) return;
    const scene = renderer.getScene();

    if (pending !== null) {
      if (pending.size > 0) {
        const settled = settledStoreOf(getViewerStoreApi());
        const preserve = (mesh: MeshData) => settled.preserveMeshBuffers(mesh, kind === 'rotations');
        const moved = kind === 'translations'
          ? moveShapes(scene, pending, preserve, (write) => translateMeshes(scene, pending, write))
          : moveShapes(scene, null, preserve, (write) => scene.rotateMeshesForEntities(pending, write));
        // Positions moved in place, keeping piece identity: the raycast BVH and
        // snap caches cannot tell, so drop them (see SnapDetector's cache note).
        if (moved > 0) renderer.clearCaches();
        needsGpuRetry.current = true;
      }
      // New edits must merge only unapplied deltas, even if this upload fails.
      clearPending();
    }
    if (!needsGpuRetry.current) return;

    if (scene.hasPendingBatches()) {
      const rebuilt = runGpuUpload(`rebuildPendingBatches:${kind}`, () => {
        scene.rebuildPendingBatches(device, pipeline);
        return true;
      }) ?? false;
      if (!rebuilt) return;
    }
    // Retire pre-move streaming fragments so they cannot draw a ghost pose.
    if (scene.hasStreamingFragments() && !scene.isEphemeralStreaming()) {
      const finalized = runGpuUpload(`finalizeStreaming:${kind}`, () => {
        scene.finalizeStreaming(device, pipeline);
        return true;
      }) ?? false;
      if (!finalized) return;
    }
    needsGpuRetry.current = false;
    renderer.requestRender();
  }, [pending, isInitialized, gpuRecoveryEpoch, kind, clearPending, rendererRef]);
}
