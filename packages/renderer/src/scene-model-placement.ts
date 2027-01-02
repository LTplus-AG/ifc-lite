/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { InstancedTemplateCpu } from './scene-instance-types.js';
import { assertModelTranslation, assertModelYaw, type ModelYaw, yawEqual } from './model-translation.js';
import { bucketModelIndex } from './scene-batch-rebuild.js';
import type { SceneEntityTransformBridge } from './scene-entity-transforms.js';
import type { InstanceExtent, InstanceFrame, InstancePointMap } from './instance-frame.js';
import { frameSceneModelInstances, measureSceneModelInstances, rotateSceneModelInstances, translateSceneModel } from './scene-model-translation.js';
import { coldFlatBoundsOf, coldFlatEntityIds } from './released-entity-bounds.js';
import type { SceneEntityLayer } from './scene-entity-layer.js';

/** Shared `TranslationScene` view for `setModelTranslation`/`setModelRotation`
 *  (#4890) — the placement helpers in scene-model-translation.ts read scene
 *  state through this narrow interface instead of the full `Scene`. */
function translationScope(scene: SceneEntityLayer, bridge: SceneEntityTransformBridge) {
  const baseBatches = scene.finalizeInProgress
    ? [...new Set([...scene.batchedMeshes, ...[...scene.buckets.values()].flatMap((bucket) => (bucket.batchedMesh ? [bucket.batchedMesh] : []))])]
    : scene.batchedMeshes;
  const batches = bridge.gpuBatches(scene).appendTo(scene.snapshots.withAllSnapshotBatches(baseBatches));
  return {
    translations: scene.modelTranslations, pieces: scene.meshDataMap, bounds: scene.boundingBoxes,
    batches, meshes: scene.meshes, textured: scene.texturedMeshes,
    templates: scene.instancedTemplates, cpu: scene.instancedTemplateCpu, occurrences: scene.instancedEntityMap,
    device: scene.instancedDevice, evictHighlight: (id: number) => scene.evictHighlightMeshes(id, true),
    clearPartial: () => scene.dropAllPartialCaches(),
    placedTemplate: (slot: number) => scene.refreshPoolTemplates([slot]),
    unionBounds: (id: number, cpu: InstancedTemplateCpu, offset: number) => scene.unionInstancedWorldAabb(id, cpu, offset),
    clearUnfolded: (id: number) => { scene.flatBoundsUnfolded.delete(id); },
    isSuppressed: (id: number) => scene.instanceSuppression.has(id),
    coldFlatBounds: (id: number) => coldFlatBoundsOf(scene.buckets, scene.coldBuckets, id, (m) => scene.modelTranslations.get(m)),
    coldFlatEntityIds: (modelIndex: number) => coldFlatEntityIds(scene.buckets, scene.coldBuckets, modelIndex),
  };
}

function dropOrphanedSuppressedBounds(scene: SceneEntityLayer): void {
  for (const id of scene.instanceSuppression.suppressedIds()) {
    if (
      !scene.meshDataMap.has(id)
      && !scene.modelTranslations.releasedEntityBounds(id)
      && !coldFlatBoundsOf(scene.buckets, scene.coldBuckets, id, (m) => scene.modelTranslations.get(m))
    ) {
      scene.boundingBoxes.delete(id);
      scene.flatBoundsUnfolded.delete(id);
    }
  }
}

// Rebuilds replace the frame tuple. A new tuple starts a new baseline.
type Frame = [number, number, number];
const frameSources = new WeakMap<Frame, Frame>();

/**
 * A bucket's routing frame is a placed (world) point, like its batch origin, so it moves with its
 * model. Left behind, routing judged later arrivals against a frame the bucket no longer draws in:
 * a mesh admitted there could share no frame with the meshes already in the bucket, and the next
 * rebuild threw "Unable to resolve a topology-safe GPU frame". The stream's topology verdicts
 * were taken against the old placement too.
 */
function stageBucketFrames(scene: SceneEntityLayer, modelIndex: number, from: readonly [number, number, number], to: readonly [number, number, number]): () => void {
  const moved: { bucket: { frameOrigin?: [number, number, number] }; frame: [number, number, number] }[] = [];
  for (const bucket of scene.buckets.values()) {
    if (!bucket.frameOrigin || bucketModelIndex(bucket.key) !== modelIndex) continue;
    const [x, y, z] = bucket.frameOrigin;
    const base: Frame = frameSources.get(bucket.frameOrigin) ?? [x - from[0], y - from[1], z - from[2]];
    const frame: Frame = [base[0] + to[0], base[1] + to[1], base[2] + to[2]];
    frameSources.set(frame, base);
    moved.push({ bucket, frame });
  }
  return () => {
    for (const { bucket, frame } of moved) bucket.frameOrigin = frame;
    scene.streamWork.forgetVerdicts();
  };
}

/** Apply an absolute workspace translation for `modelIndex` (#4226). */
export function setModelTranslationIn(scene: SceneEntityLayer, bridge: SceneEntityTransformBridge, modelIndex: number, translation: readonly [number, number, number]): boolean {
  assertModelTranslation(modelIndex, translation); // a refused placement moves nothing, not even pages
  // The viewer re-sends every model's placement on each geometry update: an unchanged one moves nothing, so its pages stay.
  if (translation.some((v, i) => v !== scene.modelTranslations.get(modelIndex)[i])) {
    scene.compact?.demote({ modelIndex }); // pages cannot follow this: the model draws from buckets first
    scene.keyedInstancing.seal(scene, modelIndex); // placement sizes records from instanceData
  }
  const changed = translateSceneModel(translationScope(scene, bridge), modelIndex, translation, (from, to) => {
    const frames = stageBucketFrames(scene, modelIndex, from, to), boxes = bridge.gpuBatches(scene).stageModelBounds(modelIndex, from, to);
    return () => { frames(); boxes(); };
  });
  dropOrphanedSuppressedBounds(scene);
  if (changed) scene.bumpPickGeometryRevision();
  return changed;
}

/** Apply an absolute workspace yaw rotation for `modelIndex`'s instanced occurrences (#4890). */
export function setModelRotationIn(scene: SceneEntityLayer, bridge: SceneEntityTransformBridge, modelIndex: number, angle: number, pivot: readonly [number, number, number]): boolean {
  const yaw: ModelYaw | null = angle === 0 ? null : { angle, px: pivot[0], pz: pivot[2] };
  assertModelYaw(yaw); // a refused heading turns nothing, not even pages
  if (!yawEqual(scene.modelTranslations.getYaw(modelIndex), yaw)) { // unchanged: nothing turns, its pages stay
    scene.compact?.demote({ modelIndex }); // pages cannot follow this: the model draws from buckets first
    scene.keyedInstancing.seal(scene, modelIndex);
  }
  const changed = rotateSceneModelInstances(translationScope(scene, bridge), modelIndex, yaw);
  dropOrphanedSuppressedBounds(scene);
  if (changed) scene.bumpPickGeometryRevision();
  return changed;
}

/** Show `modelIndex`'s instanced occurrences in the frame its flat meshes were aligned into (#14862). */
export function setModelInstanceFrameIn(scene: SceneEntityLayer, bridge: SceneEntityTransformBridge, modelIndex: number, frame: InstanceFrame | null): boolean {
  if (scene.modelTranslations.getInstanceFrame(modelIndex) === frame && !scene.modelTranslations.instancesPending(modelIndex)) return false;
  scene.keyedInstancing.seal(scene, modelIndex);
  frameSceneModelInstances(translationScope(scene, bridge), modelIndex, frame);
  dropOrphanedSuppressedBounds(scene);
  scene.bumpPickGeometryRevision();
  return true;
}

export function measureModelInstancesIn(scene: SceneEntityLayer, modelIndex: number, map: InstancePointMap, toleranceM: number): InstanceExtent {
  return measureSceneModelInstances({ translations: scene.modelTranslations, templates: scene.instancedTemplates,
    cpu: scene.instancedTemplateCpu, occurrences: scene.instancedEntityMap }, modelIndex, map, toleranceM);
}
