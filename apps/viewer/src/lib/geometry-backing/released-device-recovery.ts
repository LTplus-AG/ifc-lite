/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The viewer's rebuild for a GPU device loss after CPU geometry was released
 * (#10264), registered with `Renderer.setReleasedSceneRebuild`. The renderer
 * has replaced the device and reset the scene (placements kept); this puts back
 * exactly what the scene drew, without restoring any CPU geometry:
 *
 * - flat: the list the scene last drew (`currentSceneGeometry`), resident
 *   meshes as they are and released ones from their model's acknowledged
 *   backing, in bounded batches through `replayReleasedGeometry`, each placed
 *   at the current Exploded lift as an arriving mesh would be;
 * - instanced: every model's backed shards (ids already in the federated id
 *   space), at the lift the scene held, uploaded with `Scene.addInstancedShard` under
 *   the model's current index.
 *
 * Fail closed: a model whose instancing is lost (its occurrences may have moved
 * since they were backed) or has no acknowledged backing makes the rebuild
 * incomplete, so the renderer reports a failed recovery instead of drawing a
 * stale or partial scene. Every step checks the recovery fence.
 */

import { getOpfsAnalysisBacking } from '@/services/opfs-cache/opfs-analysis-backing';
import type { MeshData } from '@ifc-lite/geometry';
import { replayReleasedGeometry, type ReleasedSceneRebuild } from '@ifc-lite/renderer/core';
import { captureLevelLift, captureSceneLift } from '@/lib/level-lift-fence';
import { publishPlacementBounds } from '@/lib/model-placement/bounds-revision';
import { modelIndices } from '@/lib/model-placement/model-indices';
import { getViewerState } from '@/store/viewerStoreHandle';
import { hasInstancedShards } from '@/store/instancedShardModels';
import { activeGeometryBackingTap } from './backing-debug-hook';
import { releasedReplayEpoch, supersedeReleasedReplays } from './released-scene-replay';
import { currentSceneGeometry } from '@/lib/released-mesh-provenance';
import { liftedShardCopy, placedReleasedBatches } from './released-scene-replay-run';
import { collectInstanceLifts, noteInstancesLifted, type Move } from './moved-shapes';
import { StaleGeometryGenerationError } from './backing-reader';

/** What the rebuild was taken from: any change while it awaits the backing makes it stale. */
function viewerSource(state: ReturnType<typeof getViewerState>): unknown[] {
  // Lengths too: a list grown in place keeps its identity but not its membership.
  const drawn = currentSceneGeometry();
  // The Exploded lift too: it is captured once and applied to every replayed and restaged piece.
  return [releasedReplayEpoch(), state.geometryContentVersion, state.appliedEntityLevelOffsets, drawn, drawn?.length,
    ...[...state.models].flatMap(([id, model]) => [id, model.geometryResult, model.geometryResult?.meshes, model.geometryResult?.meshes.length, model.idOffset])];
}

/** The same members in the same order as `snapshot`: an in-place replacement keeps a list's identity and length. */
function sameMembers(list: readonly MeshData[] | undefined, snapshot: readonly MeshData[] | undefined): boolean {
  if (!list || !snapshot) return list === snapshot;
  return list.length === snapshot.length && list.every((mesh, i) => mesh === snapshot[i]);
}

export const rebuildReleasedScene: ReleasedSceneRebuild = async ({ device, pipeline, scene, instancedModelIndices, isCurrent: deviceCurrent, requestRender }) => {
  // The renderer reset the scene: every released replay queued, running or parked before the loss
  // belongs to the old scene and must never resume into the rebuilt one (#10264).
  supersedeReleasedReplays();
  const tap = activeGeometryBackingTap();
  if (!tap) return false;
  const state = getViewerState();
  // Fenced by the renderer (device, generation) AND by the viewer: a model replaced, a content
  // version moved or a new drawn list while a chunk was read must not publish the old source.
  const source = viewerSource(state);
  // Immutable membership the rebuild is taken from: the replay uploads exactly this, and the fence compares it.
  const drawnAt = currentSceneGeometry()?.slice();
  const membersAt = new Map([...state.models].map(([id, model]) => [id, model.geometryResult?.meshes.slice()]));
  // Per restaged model, the drawn shard revision its backing was read at: a shard ingested,
  // withheld or unattested during any await (or before the final publish) makes it stale.
  const attested = new Map<string, number>();
  const isCurrent = () => {
    if (!deviceCurrent()) return false;
    for (const [modelId, revision] of attested) if (tap.drawnShardRevision(modelId) !== revision || !tap.holdsDrawnShards(modelId)) return false;
    const live = getViewerState(), now = viewerSource(live);
    if (!level.current(live) || !sceneLevel.current(live)) return false;
    if (now.length !== source.length || !now.every((value, i) => value === source[i]) || !sameMembers(currentSceneGeometry(), drawnAt)) return false;
    return [...live.models].every(([id, model]) => sameMembers(model.geometryResult?.meshes, membersAt.get(id)));
  };
  // Captured once for every replayed and restaged piece; the offset Maps may be mutated in place, so the
  // fence compares the recomputed lift entry by entry, never their identity.
  // A switch made while the device was away waits as a move. It reaches instances and resident meshes after this, so
  // they go back to the height the scene held; it cannot reach released meshes, so they go to the new one.
  const level = captureLevelLift(state), sceneLevel = captureSceneLift(state);
  const statuses = new Map(tap.status().map((row) => [row.modelId, row]));
  for (const [modelId, model] of state.models) {
    const flatEvidence = model.ifcDataStore && getOpfsAnalysisBacking(model.ifcDataStore)?.flatEvidence;
    if (!model.geometryResult?.meshes.length && flatEvidence && !flatEvidence[Symbol.iterator]().next().done) {
      console.warn('[GeometryBacking] released replay does not own the OPFS flat snapshot:', modelId);
      return false;
    }
    if (statuses.get(modelId)?.instancedLost) {
      console.warn(`[GeometryBacking] ${modelId}: instancing is lost; a released device recovery would draw stale occurrences`);
      return false;
    }
  }
  // An UNRECORDED drawn list would rebuild an empty scene and call it whole: fail closed. A recorded
  // empty list (every flat type hidden, instancing only) is a real answer and recovers.
  const drawn = drawnAt;
  if (drawn === undefined && [...state.models.values()].some((model) => model.visible !== false && (model.geometryResult?.meshes.length ?? 0) > 0)) {
    console.warn('[GeometryBacking] no drawn list was recorded for a scene with flat geometry; refusing a released device recovery');
    return false;
  }
  const placed = placedReleasedBatches((drawn ?? []).slice(), level.lift, sceneLevel.lift); // the captured membership, never the live list
  const replayed = await replayReleasedGeometry({ getScene: () => scene, getGPUDevice: () => (isCurrent() ? device : null),
    getPipeline: () => pipeline, requestRender }, placed, { isCurrent });
  if (replayed.status !== 'complete') return false;
  const indices = modelIndices(state.models);
  for (const modelId of state.models.keys()) {
    const source = tap.replaySource(modelId);
    const modelIndex = indices.get(modelId);
    // Exactly the templates the scene held before the loss: a hidden or removed model stays out.
    if (modelIndex === undefined || !instancedModelIndices.has(modelIndex)) continue;
    // The scene held this model's templates, but none came through the shard supply the backing observes
    // (added directly, `Scene.addInstancedShard`): no verified backing can put them back (r4648052532).
    if (!hasInstancedShards(modelId)) return false;
    // The scene drew this model's instances: only its own complete backing can put them back.
    // And exactly the set it drew: a shard ingested after the seal (a pending successor), one
    // withheld since, or one still queued means the acknowledged copy is not that set.
    if (!source?.backing?.isCurrent || !source.backing.isComplete || !tap.holdsDrawnShards(modelId)) return false;
    attested.set(modelId, tap.drawnShardRevision(modelId));
    // The reader puts moved instances where the scene had them, lift included; only the others still need it.
    const moves = source.backing.placement?.instanceMoves, unmoved = new Map([...sceneLevel.lift].filter(([id]) => !moves?.has(id)));
    const lifts = new Map<number, Move>(), frame = state.models.get(modelId)?.instanceAlignment?.frame ?? null;
    try {
      scene.setModelInstanceFrame?.(modelIndex, frame);
      for await (const shard of source.backing.reader.instancedShards()) {
        if (!isCurrent()) return false;
        scene.addInstancedShard(device, liftedShardCopy(shard, unmoved, frame), modelIndex);
        collectInstanceLifts(shard, unmoved, frame, lifts);
      }
      // Told once all are read: from then on the reader puts them there itself.
      noteInstancesLifted(modelId, lifts);
    } catch (error) {
      // The store or the queue replaced this generation while it was read (a shard drawn meanwhile supersedes
      // it at once): the drawn set moved, so this rebuild is stale, not a failure to report.
      if (error instanceof StaleGeometryGenerationError) return false;
      throw error;
    }
  }
  requestRender();
  if (!isCurrent()) return false;
  publishPlacementBounds();
  return true;
};
