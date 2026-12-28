/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { useEffect, useRef, type MutableRefObject } from 'react';
import type { MeshData } from '@ifc-lite/geometry';
import type { Renderer } from '@ifc-lite/renderer';
import { hostsOtherEntities } from '@ifc-lite/renderer/core';
import { getViewerStoreApi, settledStoreOf } from '@/store';
import { moveShapes } from '@/lib/geometry-backing/shape-moves';
import { bringToLevel, heldLift, missingLift, noteHeldLift } from '@/lib/held-lift';
import { currentLevelYForModels, sceneLevelY } from '@/lib/level-state';
import { redrawReleasedShapes, redrawReleasedShapesSoon } from '@/lib/geometry-backing/released-redraw';
import { sceneGeometryReleased } from '@/lib/geometry-backing/scene-released';
import { shapesWereReleased } from '@/lib/released-mesh-provenance';
import { rotateMesh, translateMesh, undrawnShapes, writeUndrawn, type SceneHolds } from './undrawn-moves.js';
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
 * Shapes of `ids` were written that the scene does not hold. Once it drew released shapes again it lacks some, even of a
 * model that is shown, so that one is drawn from the store again. A drag comes here on every step: it waits for a rest.
 */
function redrawWritten(ids: ReadonlyMap<number, unknown>): void {
  if (!shapesWereReleased()) return;
  const shown = [...getViewerStoreApi().getState().models.values()].filter((model) => model.visible !== false);
  redrawReleasedShapesSoon(shown.map((model) => model.geometryResult?.meshes ?? []), (id) => ids.has(id));
}

/** Collects what the scene writes: pass it `note` as its `beforeWrite`. */
function sceneWrites(scene: Scene, write: (mesh: MeshData) => void) {
  const ids = new Set<number>(), arrays = new Set<Float32Array>();
  const holds: SceneHolds = { ids, arrays, instanced: (id) => scene.isInstancedEntity(id), partial: shapesWereReleased() };
  return { holds, note: (mesh: MeshData) => { write(mesh); ids.add(mesh.expressId); arrays.add(mesh.positions); } };
}

/** Whether the element is the model's, from its file or made in the session. */
const owns = (modelId: string, id: number) => getViewerStoreApi().getState().resolveGlobalIdInModel(modelId, id) !== null;

/**
 * Decode the shapes about to be written, and take the copies of them that panels still need, before the first one moves.
 * A move is added to what stands there: if memory runs out here, nothing has moved, and the queue brings all of it again.
 * Reading `positions` decodes a compact shape, and its copies share and keep what was decoded.
 */
function takeMemoryFirst(scene: Scene, ids: Iterable<number>, lifts: boolean, preserve: (mesh: MeshData) => void): void {
  const state = getViewerStoreApi().getState(), moving = [...ids], { holds, note } = sceneWrites(scene, preserve);
  scene.demoteCompact?.({ ids: moving });
  // Picking extracts a copy from every tagged mesh. Preserve the actual arrays
  // that the renderer writes, including authored pieces tagged with one id.
  for (const id of moving) for (const mesh of scene.getMeshDataPieceList?.(id) ?? []) {
    if (!hostsOtherEntities({ expressId: id, entityIds: mesh.entityIds })) note(mesh);
  }
  const take = (mesh: MeshData) => { if (mesh.positions.length > 0) preserve(mesh); };
  undrawnShapes(state.models, moving, owns, holds).forEach(take);
  if (!lifts) return;
  const now = currentLevelYForModels(state.models, state.appliedEntityLevelOffsets);
  for (const { geometryResult } of state.models.values()) for (const mesh of geometryResult?.meshes ?? []) if (missingLift(mesh, now) !== 0) take(mesh);
}

/**
 * Move the elements in the scene, then note how much of each move was an Exploded lift; the rest was a move by
 * hand. Meshes the scene does not hold, such as those of a hidden model, get both here (#14952).
 */
function translateMeshes(scene: Scene, pending: Map<number, [number, number, number]>, write: (mesh: MeshData) => void): number {
  const state = getViewerStoreApi().getState(), { holds, note: beforeWrite } = sceneWrites(scene, write);
  /** The moves by hand. A sum of zero hides one if it cancels a lift, so the lift is taken off first. */
  const moveUndrawn = (liftOf: (id: number) => number) => {
    const byHand = new Map<number, [number, number, number]>();
    for (const [id, [x, y, z]] of pending) {
      const up = y - liftOf(id);
      if (x !== 0 || z !== 0 || Math.abs(up) > 1e-6) byHand.set(id, [x, up, z]);
    }
    return writeUndrawn(state.models, byHand.keys(), owns, holds, write, (mesh) => translateMesh(mesh, byHand.get(mesh.expressId)!), true);
  };
  if (state.levelOffsetsBeforePending === null) { // moves by hand alone
    const inScene = scene.translateMeshesForEntities(pending, beforeWrite), undrawn = moveUndrawn(() => 0);
    if (undrawn > 0) redrawWritten(pending);
    return inScene + undrawn;
  }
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
  const inScene = scene.translateMeshesForEntities(pending, note), undrawn = moveUndrawn(liftOf);
  for (const { geometryResult } of state.models.values()) if (geometryResult) bringToLevel(geometryResult.meshes, now, write);
  if (undrawn > 0) redrawWritten(pending);
  redrawReleasedShapes([...state.models.values()].map((model) => model.geometryResult?.meshes ?? []), (id) => liftOf(id) !== 0,
    sceneGeometryReleased({ getScene: () => scene }));
  return cancelled.length + inScene + undrawn;
}

function rotateMeshes(scene: Scene, pending: Map<number, { angle: number; pivot: [number, number, number] }>, write: (mesh: MeshData) => void): number {
  const { holds, note } = sceneWrites(scene, write);
  const moved = scene.rotateMeshesForEntities(pending, note);
  const turned = [...pending.keys()].filter((id) => pending.get(id)!.angle !== 0);
  const undrawn = writeUndrawn(getViewerStoreApi().getState().models, turned, owns, holds, write,
    (mesh) => { const { angle, pivot } = pending.get(mesh.expressId)!; rotateMesh(mesh, angle, pivot); });
  if (undrawn > 0) redrawWritten(pending);
  return moved + undrawn;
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
    // Taken over by `settleQueuedMoves` or by a new mesh since this render: the next one brings what is left.
    const now = getViewerStoreApi().getState();
    if (pending !== null && (kind === 'translations' ? now.pendingMeshTranslations : now.pendingMeshRotations) !== pending) return;

    if (pending !== null) {
      let moved = 0;
      if (pending.size > 0) {
        const settled = settledStoreOf(getViewerStoreApi());
        const preserve = (mesh: MeshData) => settled.preserveMeshBuffers(mesh, kind === 'rotations');
        takeMemoryFirst(scene, pending.keys(), kind === 'translations' && now.levelOffsetsBeforePending !== null, preserve);
        const lifts = new Map<Float32Array, number>();
        const keep = (mesh: MeshData) => {
          preserve(mesh);
          if (now.levelOffsetsBeforePending !== null && !lifts.has(mesh.positions)) lifts.set(mesh.positions, heldLift(mesh));
        };
        try {
          moved = kind === 'translations'
            ? moveShapes(scene, pending, keep, (write) => translateMeshes(scene, pending, write))
            : moveShapes(scene, null, keep, (write) => rotateMeshes(scene, pending, write));
        } catch (error) {
          for (const [positions, lift] of lifts) noteHeldLift(positions, lift);
          throw error;
        }
        needsGpuRetry.current = true;
      }
      // New edits must merge only unapplied deltas, even if this upload fails.
      clearPending();
      // Raycast and snap caches cannot detect an in-place move.
      if (moved > 0) renderer.clearCaches();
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
