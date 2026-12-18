/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { assertModelTranslation, assertModelYaw, type ModelYaw, yawEqual } from './model-translation.js';
import { bucketModelIndex } from './scene-batch-rebuild.js';
import type { SceneEntityTransformHost } from './scene-entity-transforms.js';
import { rotateSceneModelInstances, translateSceneModel } from './scene-model-translation.js';

/** Shared `TranslationScene` view for `setModelTranslation`/`setModelRotation`
 *  (#4890) — the placement helpers in scene-model-translation.ts read scene
 *  state through this narrow interface instead of the full `Scene`. */
function translationScope(host: SceneEntityTransformHost) {
  const baseBatches = host.finalizeInProgress
    ? [...new Set([...host.batchedMeshes, ...[...host.buckets.values()].flatMap((bucket) => (bucket.batchedMesh ? [bucket.batchedMesh] : []))])]
    : host.batchedMeshes;
  const batches = host.gpuBatches.appendTo(host.snapshots.withAllSnapshotBatches(baseBatches));
  return {
    translations: host.modelTranslations, pieces: host.meshDataMap, bounds: host.boundingBoxes,
    batches, meshes: host.meshes, textured: host.texturedMeshes,
    templates: host.instancedTemplates, cpu: host.instancedTemplateCpu, occurrences: host.instancedEntityMap,
    device: host.instancedDevice, evictHighlight: (id: number) => host.evictHighlightMeshes(id, true),
    clearPartial: () => host.dropAllPartialCaches(),
    placedTemplate: (slot: number) => host.refreshPoolTemplates([slot]),
    unionBounds: (id: number, view: DataView, offset: number, anchors: Float64Array, min: [number, number, number], max: [number, number, number]) =>
      host.unionInstancedWorldAabb(id, view, offset, anchors, ...min, ...max),
  };
}

function dropOrphanedSuppressedBounds(host: SceneEntityTransformHost): void {
  for (const id of host.instanceSuppression.suppressedIds()) if (!host.meshDataMap.has(id)) host.boundingBoxes.delete(id);
}

/**
 * A bucket's routing frame is a placed (world) point, like its batch origin, so it moves with its
 * model. Left behind, routing judged later arrivals against a frame the bucket no longer draws in:
 * a mesh admitted there could share no frame with the meshes already in the bucket, and the next
 * rebuild threw "Unable to resolve a topology-safe GPU frame". The stream's topology verdicts
 * were taken against the old placement too.
 */
function moveBucketFrames(host: SceneEntityTransformHost, modelIndex: number, from: readonly [number, number, number], to: readonly [number, number, number]): void {
  const delta = [to[0] - from[0], to[1] - from[1], to[2] - from[2]] as const;
  for (const bucket of host.buckets.values()) {
    if (!bucket.frameOrigin || bucketModelIndex(bucket.key) !== modelIndex) continue;
    const [x, y, z] = bucket.frameOrigin;
    bucket.frameOrigin = [x + delta[0], y + delta[1], z + delta[2]];
  }
  host.streamWork.forgetVerdicts();
}

/** Apply an absolute workspace translation for `modelIndex` (#4226). */
export function setModelTranslationIn(host: SceneEntityTransformHost, modelIndex: number, translation: readonly [number, number, number]): boolean {
  assertModelTranslation(modelIndex, translation); // a refused placement moves nothing, not even pages
  // The viewer re-sends every model's placement on each geometry update: an unchanged one moves nothing, so its pages stay.
  if (translation.some((v, i) => v !== host.modelTranslations.get(modelIndex)[i])) {
    host.compact?.demote({ modelIndex }); // pages cannot follow this: the model draws from buckets first
    host.sealKeyedInstancing(modelIndex); // placement sizes records from instanceData
  }
  const previous = host.modelTranslations.get(modelIndex);
  const changed = translateSceneModel(translationScope(host), modelIndex, translation);
  if (changed) {
    moveBucketFrames(host, modelIndex, previous, translation);
    host.gpuBatches.translateModelBounds(modelIndex, previous, translation);
  }
  dropOrphanedSuppressedBounds(host);
  if (changed) host.bumpPickGeometryRevision();
  return changed;
}

/** Apply an absolute workspace yaw rotation for `modelIndex`'s instanced occurrences (#4890). */
export function setModelRotationIn(host: SceneEntityTransformHost, modelIndex: number, angle: number, pivot: readonly [number, number, number]): boolean {
  const yaw: ModelYaw | null = angle === 0 ? null : { angle, px: pivot[0], pz: pivot[2] };
  assertModelYaw(yaw); // a refused heading turns nothing, not even pages
  if (!yawEqual(host.modelTranslations.getYaw(modelIndex), yaw)) { // unchanged: nothing turns, its pages stay
    host.compact?.demote({ modelIndex }); // pages cannot follow this: the model draws from buckets first
    host.sealKeyedInstancing(modelIndex);
  }
  const changed = rotateSceneModelInstances(translationScope(host), modelIndex, yaw);
  dropOrphanedSuppressedBounds(host);
  if (changed) host.bumpPickGeometryRevision();
  return changed;
}
