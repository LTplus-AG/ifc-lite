/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { MeshData } from '@ifc-lite/geometry';
import { BATCH_CONSTANTS } from './constants.js';
import { foldOccurrenceWorldBox } from './instanced-render.js';
import { invalidateInstancedRteDeltas } from './instanced-rte.js';
import { hostsOtherEntities } from './mesh-entity-hosting.js';
import type { SceneGpuBatches } from './scene-gpu-batches.js';
import { translateInstanceRecord } from './scene-instance-translation.js';
import { refreshTexturedBounds } from './scene-model-translation.js';
import { coldFlatBoundsOf, mergeOptionalBoxes, unionBox } from './released-entity-bounds.js';
import { originPreservesTriangleTopology } from './scene-precision.js';
import { hasRenderableTexture } from './scene-textured-upload.js';
import { interleaveTexturedVertices } from './textured-vertices.js';
import type { SceneEntityLayer } from './scene-entity-layer.js';

export interface SceneEntityTransformBridge {
  gpuBatches(scene: SceneEntityLayer): SceneGpuBatches;
  markBucketDirty(scene: SceneEntityLayer, key: string): void;
}

function reuploadTexturedMeshes(scene: SceneEntityLayer, expressId: number, meshDataList: readonly MeshData[]): void {
  // #961: a textured mesh's GPU vertex buffer lives outside the colour buckets,
  // so the in-place position/normal mutation won't reach the GPU on its own —
  // re-interleave + re-upload the moved/rotated textured parts (paired by expressId,
  // in creation order). Without this a moved/rotated textured entity renders stale.
  if (!scene.texturedDevice || scene.texturedMeshes.length === 0) return;
  const texturedData = meshDataList.filter((md) => hasRenderableTexture(md));
  if (texturedData.length === 0) return;
  const entries = scene.texturedMeshes.filter((tm) => tm.expressId === expressId);
  for (let i = 0; i < entries.length && i < texturedData.length; i++) {
    const interleaved = interleaveTexturedVertices(texturedData[i]);
    if (interleaved) {
      scene.texturedDevice.queue.writeBuffer(entries[i].vertexBuffer, 0, interleaved);
      const entry = entries[i], bounds = entry.bounds;
      scene.modelTranslations.edit?.onFailure(() => { entry.bounds = bounds; });
      refreshTexturedBounds(scene.modelTranslations, entry, texturedData[i]);
    }
  }
}

/**
 * Mark a mesh's bucket for rebuild after its positions were mutated in
 * place (move/rotate), migrating it to a new bucket when spatial chunking
 * is on and the mesh crossed a grid-cell boundary. Without the migration
 * the mesh would keep its stale cell key, so the partial-batch piece
 * filter (which re-derives keys from CURRENT positions) would silently
 * drop it under hide/isolate. Same move mechanics as updateMeshColors.
 *
 * Also when the move took the mesh out of its bucket's f32 frame: routing
 * admitted it there for where it was, and left in place the bucket's next
 * rebuild finds no frame holding every member and throws "Unable to resolve
 * a topology-safe GPU frame". Routed again, it joins a bucket that holds it.
 */
function rebucketMovedMesh(scene: SceneEntityLayer, bridge: SceneEntityTransformBridge, meshData: MeshData, affectedKeys: Set<string>): void {
  const bucket = scene.meshDataBucket.get(meshData);
  if (!bucket) return;
  affectedKeys.add(bucket.key);
  // Moved geometry diverges from the cache entry — see markBucketDirty.
  bridge.markBucketDirty(scene, bucket.key);
  const frame = bucket.frameOrigin ?? bucket.batchedMesh?.origin;
  const stranded = frame !== undefined && !originPreservesTriangleTopology([meshData], frame);
  if (!scene.spatialChunking && !stranded) return;

  const newBaseKey = scene.bucketBaseKey(meshData);
  if (!stranded && scene.baseColorKey(bucket.key) === newBaseKey) return;

  const active = scene.activeBucketKey.get(newBaseKey), previous = scene.buckets.get(active ?? newBaseKey);
  const newBucketKey = scene.resolveActiveBucket(newBaseKey, meshData);
  if (newBucketKey === bucket.key) {
    // Routing kept it where it is (it fits the bucket's active frame after all): undo its byte count.
    bucket.vertexBytes -= (meshData.positions.length / 3) * BATCH_CONSTANTS.BYTES_PER_VERTEX;
    return;
  }
  const idx = bucket.meshData.indexOf(meshData);
  const newBucket = scene.buckets.get(newBucketKey)!;
  const meshBytes = (meshData.positions.length / 3) * BATCH_CONSTANTS.BYTES_PER_VERTEX;
  // A later upload can fail after this mesh crossed a cell boundary. Restore
  // the original order and routing as well as its coordinates, in reverse order.
  scene.modelTranslations.edit?.onFailure(() => {
    newBucket.meshData.pop();
    newBucket.vertexBytes -= meshBytes;
    if (previous !== newBucket) scene.buckets.delete(newBucketKey);
    if (active === undefined) scene.activeBucketKey.delete(newBaseKey); else scene.activeBucketKey.set(newBaseKey, active);
    if (idx >= 0) {
      if (idx < bucket.meshData.length) bucket.meshData.push(bucket.meshData[idx]);
      bucket.meshData[idx] = meshData;
    }
    bucket.vertexBytes += meshBytes;
    scene.meshDataBucket.set(meshData, bucket);
  });
  // Swap-remove from the old bucket + decrement its byte accounting
  if (idx >= 0) {
    const last = bucket.meshData.length - 1;
    if (idx !== last) bucket.meshData[idx] = bucket.meshData[last];
    bucket.meshData.pop();
  }
  bucket.vertexBytes = Math.max(0, bucket.vertexBytes - meshBytes);
  // Deliberately KEEP an emptied bucket in the map: rebuildPendingBatches
  // destroys its batchedMesh and deletes the shell. Removing it here would
  // orphan the live GPU buffers (rebuild skips keys it can't find).

  // resolveActiveBucket already created the target bucket + tracked bytes
  newBucket.meshData.push(meshData);
  scene.meshDataBucket.set(meshData, newBucket);
  bridge.markBucketDirty(scene, newBucketKey);
  affectedKeys.add(newBucketKey);
}

function translateFlatMeshesForEntity(scene: SceneEntityLayer, bridge: SceneEntityTransformBridge, expressId: number, delta: [number, number, number], beforeWrite?: (mesh: MeshData) => void): boolean {
  scene.streamWork.invalidate(); // positions move in place below
  const meshDataList = scene.meshDataMap.get(expressId);
  if (!meshDataList || meshDataList.length === 0) return false;
  const [dx, dy, dz] = delta;
  if (dx === 0 && dy === 0 && dz === 0) return false;

  scene.modelTranslations.edit?.saveBounds(scene, expressId);
  const affectedKeys = new Set<string>();
  let anyMoved = false;
  for (const meshData of meshDataList) {
    // Skip a genuinely shared color-merged mesh — one whose vertices belong to
    // MORE than this entity — because translating it would drag the others too.
    // An authored single-entity mesh (slab/space/wall added in-session) tags
    // EVERY vertex with its own id for picking; all-same-id is safe to move, so
    // only bail when a foreign id is present (was: skip on any entityIds at all,
    // which froze authored elements under the gizmo even though their placement
    // and bbox resolved fine).
    if (hostsOtherEntities(meshData.expressId === expressId ? meshData : { expressId, entityIds: meshData.entityIds })) continue;
    scene.modelTranslations.edit?.saveMesh(meshData, false);
    beforeWrite?.(meshData);
    const pos = meshData.positions;
    for (let i = 0; i < pos.length; i += 3) {
      pos[i] += dx;
      pos[i + 1] += dy;
      pos[i + 2] += dz;
    }
    rebucketMovedMesh(scene, bridge, meshData, affectedKeys);
    anyMoved = true;
  }
  if (!anyMoved) return false;
  scene.bumpPickGeometryRevision();
  reuploadTexturedMeshes(scene, expressId, meshDataList);
  scene.boundingBoxes.delete(expressId);
  scene.flatBoundsUnfolded.delete(expressId);
  // The per-entity selection-highlight meshes in `this.meshes` are frozen
  // position copies made at selection time and are otherwise only cleared by
  // clear() — so a moved-while-selected entity (the gizmo holds the selection
  // through the drag) keeps drawing its highlight at the OLD position: a ghost.
  // Evict them so the highlight re-extracts from the moved geometry next frame.
  scene.evictHighlightMeshes(expressId);
  for (const key of affectedKeys) {
    scene.pendingBatchKeys.add(key);
  }
  return true;
}

/** Recompute an instanced entity's cached world AABB by unioning the transformed
 *  template points across its occurrences (using their CURRENT matrices). Used after
 *  a translate so bounds reflect the moved geometry. No-op for a non-instanced id. */
export function recomputeInstancedBoundsIn(scene: SceneEntityLayer, expressId: number): void {
  const occurrences = scene.instancedEntityMap.get(expressId);
  if (!occurrences || occurrences.length === 0) return;
  scene.boundingBoxes.delete(expressId);
  scene.flatBoundsUnfolded.delete(expressId);
  const foldNonWarmFlat = () => {
    const flat = mergeOptionalBoxes(
      scene.modelTranslations.releasedEntityBounds(expressId),
      coldFlatBoundsOf(scene.buckets, scene.coldBuckets, expressId, (m) => scene.modelTranslations.get(m)),
    );
    if (!flat) return;
    const existing = scene.boundingBoxes.get(expressId);
    if (!existing && scene.meshDataMap.has(expressId)) scene.flatBoundsUnfolded.add(expressId);
    scene.boundingBoxes.set(expressId, existing ? unionBox(existing, flat) : flat);
  };
  for (const occ of occurrences) {
    const cpu = scene.instancedTemplateCpu[occ.templateIndex];
    if (!cpu) continue;
    const w = scene.unionInstancedWorldAabb(expressId, cpu, occ.byteOffset);
    // GROW the template's cull union so a moved occurrence (Exploded mode,
    // #1289) can't be frustum/contribution-culled by its pre-move bounds.
    // The pre-move region stays in the union — monotonic growth only ever
    // culls LESS — and translation never changes an occurrence's size, so
    // maxOccRadius needs no update.
    const template = scene.instancedTemplates[occ.templateIndex];
    if (template) foldOccurrenceWorldBox(template, w);
  }
  foldNonWarmFlat();
  if (!scene.meshDataMap.has(expressId)) scene.flatBoundsUnfolded.delete(expressId);
  if (scene.instanceSuppression.has(expressId)) {
    scene.boundingBoxes.delete(expressId);
    scene.flatBoundsUnfolded.delete(expressId);
    if (!scene.meshDataMap.has(expressId)) foldNonWarmFlat();
  }
}

/** Translate every GPU-instanced occurrence of `expressId` by `delta` (CPU record + GPU buffer + bounds, #1289). */
export function translateInstancedEntityIn(scene: SceneEntityLayer, expressId: number, delta: [number, number, number]): boolean {
  const occurrences = scene.instancedEntityMap.get(expressId);
  if (!occurrences || occurrences.length === 0) return false;
  const [dx, dy, dz] = delta;
  if (dx === 0 && dy === 0 && dz === 0) return false;

  scene.modelTranslations.edit?.saveBounds(scene, expressId);
  const device = scene.instancedDevice;
  let moved = false;
  for (const occ of occurrences) {
    const cpu = scene.instancedTemplateCpu[occ.templateIndex];
    if (!cpu) continue;
    const b = occ.byteOffset;
    scene.modelTranslations.edit?.saveInstance(cpu, scene.instancedTemplates[occ.templateIndex], b);
    const translation = translateInstanceRecord(cpu, b, [dx, dy, dz]);
    // Push only the 12 translation bytes to the GPU buffer (in place), and
    // repack the moved anchors' delta stream on the next upload. Guarded on
    // the cached device so CPU-only tests still exercise the matrix math.
    const gpu = scene.instancedTemplates[occ.templateIndex];
    if (gpu) invalidateInstancedRteDeltas(gpu.rteDeltas);
    if (device && gpu && gpu.instanceBuffer.size >= b + 60) device.queue.writeBuffer(gpu.instanceBuffer, b + 48, translation);
    moved = true;
  }
  if (!moved) return false;
  scene.bumpPickGeometryRevision();
  scene.instancePool.refreshOccurrences(occurrences, scene.instancedTemplateCpu);

  // Rebuild the cached world AABB from the moved occurrence matrices so pick /
  // measure / section bounds stay correct. A simple in-place shift is unsafe for
  // an entity that has BOTH flat meshes and instanced occurrences: the flat
  // translate path deletes this same cache entry, which would strand the shift
  // (a later getInstancedEntityBounds would return null). Recomputing fresh is
  // robust regardless of the flat path and the upload-time bounds.
  recomputeInstancedBoundsIn(scene, expressId);
  return true;
}

/** Translate flat, instanced, and GPU-tessellated geometry for `expressId` by `delta`. */
export function translateMeshesForEntityIn(scene: SceneEntityLayer, bridge: SceneEntityTransformBridge, expressId: number, delta: [number, number, number], beforeWrite?: (mesh: MeshData) => void): boolean {
  scene.compact?.demote({ ids: [expressId] }); // pages cannot follow this: its meshes draw from buckets first
  scene.appearanceController?.cancelFor(expressId);
  // An entity can have flat meshes, GPU-instanced occurrences, or both. The
  // instanced occurrences live in the per-template instance buffers, NOT in
  // meshDataMap, so the flat path below can't reach them — without this they
  // are "left behind" when a storey lifts in Exploded mode (#1289).
  //
  // Flat runs FIRST because it deletes the entity's cached world AABB; the
  // instanced pass runs last and rebuilds that AABB from the moved occurrence
  // matrices, so a mixed flat+instanced entity never ends up with stranded
  // (null) instanced bounds.
  const flatMoved = translateFlatMeshesForEntity(scene, bridge, expressId, delta, beforeWrite);
  const instancedMoved = scene.translateInstancedEntity(expressId, delta);
  const gpuMoved = bridge.gpuBatches(scene).translateEntity(expressId, delta, scene.modelTranslations);
  if (gpuMoved && !flatMoved && !instancedMoved && (delta[0] !== 0 || delta[1] !== 0 || delta[2] !== 0)) scene.bumpPickGeometryRevision();
  return flatMoved || instancedMoved || gpuMoved;
}

/** Bulk variant of `translateMeshesForEntityIn`. */
export function translateMeshesForEntitiesIn(scene: Pick<SceneEntityLayer, 'compact' | 'translateMeshesForEntity'>, updates: Map<number, [number, number, number]>, beforeWrite?: (mesh: MeshData) => void): number {
  scene.compact?.demote({ ids: updates.keys() }); // pages cannot follow this: these draw from buckets first
  let count = 0;
  for (const [id, delta] of updates) {
    if (scene.translateMeshesForEntity(id, delta, beforeWrite)) count++;
  }
  return count;
}

/** Rotate every dedicated flat mesh for `expressId` by `angleRad` about +Y through `pivot`. */
export function rotateMeshesForEntityIn(scene: SceneEntityLayer, bridge: SceneEntityTransformBridge, expressId: number, angleRad: number, pivot: [number, number, number], beforeWrite?: (mesh: MeshData) => void): boolean {
  scene.compact?.demote({ ids: [expressId] }); // pages cannot follow this: its meshes draw from buckets first
  scene.appearanceController?.cancelFor(expressId);
  scene.streamWork.invalidate(); // positions rotate in place below
  const meshDataList = scene.meshDataMap.get(expressId);
  if (!meshDataList || meshDataList.length === 0) return false;
  if (angleRad === 0) return false;
  const cos = Math.cos(angleRad);
  const sin = Math.sin(angleRad);

  scene.modelTranslations.edit?.saveBounds(scene, expressId);
  const affectedKeys = new Set<string>();
  let anyMoved = false;
  for (const meshData of meshDataList) {
    // Skip a genuinely shared color-merged mesh (see translateFlatMeshesForEntity).
    if (hostsOtherEntities(meshData.expressId === expressId ? meshData : { expressId, entityIds: meshData.entityIds })) continue;
    // Fold the per-element local-frame origin into the pivot (world = origin + pos).
    const px = pivot[0] - (meshData.origin?.[0] ?? 0);
    const pz = pivot[2] - (meshData.origin?.[2] ?? 0);
    scene.modelTranslations.edit?.saveMesh(meshData, true);
    beforeWrite?.(meshData);
    const pos = meshData.positions;
    for (let i = 0; i < pos.length; i += 3) {
      const dx = pos[i] - px;
      const dz = pos[i + 2] - pz;
      pos[i] = px + dx * cos + dz * sin;
      pos[i + 2] = pz - dx * sin + dz * cos;
    }
    const nrm = meshData.normals;
    if (nrm) {
      for (let i = 0; i < nrm.length; i += 3) {
        const nx = nrm[i];
        const nz = nrm[i + 2];
        nrm[i] = nx * cos + nz * sin;
        nrm[i + 2] = -nx * sin + nz * cos;
      }
    }
    rebucketMovedMesh(scene, bridge, meshData, affectedKeys);
    anyMoved = true;
  }
  if (!anyMoved) return false;
  scene.bumpPickGeometryRevision();
  reuploadTexturedMeshes(scene, expressId, meshDataList);
  scene.boundingBoxes.delete(expressId);
  scene.flatBoundsUnfolded.delete(expressId);
  if (scene.instancedEntityMap.has(expressId) && !scene.instanceSuppression.has(expressId)) recomputeInstancedBoundsIn(scene, expressId);
  // Selection-highlight meshes are frozen copies — evict so the highlight
  // re-extracts from the rotated geometry next frame (same as translate).
  scene.evictHighlightMeshes(expressId);
  for (const key of affectedKeys) {
    scene.pendingBatchKeys.add(key);
  }
  return true;
}

/** Bulk variant of `rotateMeshesForEntityIn`. */
export function rotateMeshesForEntitiesIn(scene: Pick<SceneEntityLayer, 'compact' | 'rotateMeshesForEntity'>, updates: Map<number, { angle: number; pivot: [number, number, number] }>, beforeWrite?: (mesh: MeshData) => void): number {
  scene.compact?.demote({ ids: updates.keys() }); // pages cannot follow this: these draw from buckets first
  let count = 0;
  for (const [id, { angle, pivot }] of updates) {
    if (scene.rotateMeshesForEntity(id, angle, pivot, beforeWrite)) count++;
  }
  return count;
}
