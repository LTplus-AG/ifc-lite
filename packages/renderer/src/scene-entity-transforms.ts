/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { MeshData } from '@ifc-lite/geometry';
import { BATCH_CONSTANTS } from './constants.js';
import type { SpatialChunkingConfig } from './chunk-grid.js';
import { foldOccurrenceWorldBox } from './instanced-render.js';
import { invalidateInstancedRteDeltas } from './instanced-rte.js';
import { hostsOtherEntities } from './mesh-entity-hosting.js';
import type { ModelTranslations } from './model-translation.js';
import type { PrecisionBucket } from './scene-bucket-routing.js';
import type { SceneCompact } from './scene-compact.js';
import type { SceneGpuBatches } from './scene-gpu-batches.js';
import type { SceneInstancePool } from './scene-gpu-instancing.js';
import type { InstanceSuppression } from './scene-instance-suppression.js';
import { translateInstanceRecord } from './scene-instance-translation.js';
import type { InstancedOccurrence, InstancedTemplateCpu, InstancedTemplateGPU } from './scene-instance-types.js';
import { refreshTexturedBounds } from './scene-model-translation.js';
import { originPreservesTriangleTopology } from './scene-precision.js';
import type { BoundingBox } from './scene-raycaster.js';
import type { SceneSnapshotLifecycle } from './scene-snapshot-lifecycle.js';
import type { StreamAssembly } from './scene-stream-assembly.js';
import { hasRenderableTexture } from './scene-textured-upload.js';
import type { TexturedMesh } from './textured-drawable.js';
import { interleaveTexturedVertices } from './textured-vertices.js';
import type { BatchedMesh, Mesh } from './types.js';

export interface SceneEntityTransformHost {
  readonly compact: Pick<SceneCompact, 'demote'> | null;
  readonly appearanceController?: { cancelFor(expressId: number): void };
  readonly gpuBatches: Pick<SceneGpuBatches, 'translateEntity' | 'appendTo' | 'translateModelBounds'>;
  readonly modelTranslations: ModelTranslations;
  readonly meshDataBucket: Map<MeshData, PrecisionBucket>;
  readonly spatialChunking: SpatialChunkingConfig | null;
  readonly buckets: Map<string, PrecisionBucket>;
  readonly streamWork: Pick<StreamAssembly, 'invalidate' | 'forgetVerdicts'>;
  readonly meshDataMap: Map<number, MeshData[]>;
  readonly texturedDevice?: GPUDevice;
  readonly texturedMeshes: TexturedMesh[];
  readonly boundingBoxes: Map<number, BoundingBox>;
  readonly pendingBatchKeys: Set<string>;
  readonly instancedEntityMap: Map<number, InstancedOccurrence[]>;
  readonly instancedDevice?: GPUDevice;
  readonly instancedTemplateCpu: (InstancedTemplateCpu | undefined)[];
  readonly instancedTemplates: (InstancedTemplateGPU | undefined)[];
  readonly instancePool: Pick<SceneInstancePool, 'refreshOccurrences'>;
  readonly instanceSuppression: Pick<InstanceSuppression, 'has' | 'suppressedIds'>;
  readonly finalizeInProgress: boolean;
  readonly batchedMeshes: BatchedMesh[];
  readonly snapshots: Pick<SceneSnapshotLifecycle, 'withAllSnapshotBatches'>;
  readonly meshes: Mesh[];
  markBucketDirty(key: string): void;
  bucketBaseKey(meshData: MeshData): string;
  baseColorKey(key: string): string;
  resolveActiveBucket(baseKey: string, meshData: MeshData): string;
  bumpPickGeometryRevision(): void;
  evictHighlightMeshes(expressId: number, hydratedOnly?: boolean): void;
  dropAllPartialCaches(): void;
  refreshPoolTemplates(slots: Iterable<number>): void;
  sealKeyedInstancing(modelIndex: number): void;
  translateInstancedEntity(expressId: number, delta: [number, number, number]): boolean;
  translateMeshesForEntity(expressId: number, delta: [number, number, number], beforeWrite?: (mesh: MeshData) => void): boolean;
  rotateMeshesForEntity(expressId: number, angleRad: number, pivot: [number, number, number], beforeWrite?: (mesh: MeshData) => void): boolean;
  unionInstancedWorldAabb(
    expressId: number, view: DataView, offset: number, anchors: Float64Array,
    minX: number, minY: number, minZ: number,
    maxX: number, maxY: number, maxZ: number,
  ): { minX: number; minY: number; minZ: number; maxX: number; maxY: number; maxZ: number };
}

function reuploadTexturedMeshes(host: SceneEntityTransformHost, expressId: number, meshDataList: readonly MeshData[]): void {
  // #961: a textured mesh's GPU vertex buffer lives outside the colour buckets,
  // so the in-place position/normal mutation won't reach the GPU on its own —
  // re-interleave + re-upload the moved/rotated textured parts (paired by expressId,
  // in creation order). Without this a moved/rotated textured entity renders stale.
  if (!host.texturedDevice || host.texturedMeshes.length === 0) return;
  const texturedData = meshDataList.filter((md) => hasRenderableTexture(md));
  if (texturedData.length === 0) return;
  const entries = host.texturedMeshes.filter((tm) => tm.expressId === expressId);
  for (let i = 0; i < entries.length && i < texturedData.length; i++) {
    const interleaved = interleaveTexturedVertices(texturedData[i]);
    if (interleaved) {
      host.texturedDevice.queue.writeBuffer(entries[i].vertexBuffer, 0, interleaved);
      refreshTexturedBounds(host.modelTranslations, entries[i], texturedData[i]);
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
function rebucketMovedMesh(host: SceneEntityTransformHost, meshData: MeshData, affectedKeys: Set<string>): void {
  const bucket = host.meshDataBucket.get(meshData);
  if (!bucket) return;
  affectedKeys.add(bucket.key);
  // Moved geometry diverges from the cache entry — see markBucketDirty.
  host.markBucketDirty(bucket.key);
  const frame = bucket.frameOrigin ?? bucket.batchedMesh?.origin;
  const stranded = frame !== undefined && !originPreservesTriangleTopology([meshData], frame);
  if (!host.spatialChunking && !stranded) return;

  const newBaseKey = host.bucketBaseKey(meshData);
  if (!stranded && host.baseColorKey(bucket.key) === newBaseKey) return;

  const newBucketKey = host.resolveActiveBucket(newBaseKey, meshData);
  if (newBucketKey === bucket.key) {
    // Routing kept it where it is (it fits the bucket's active frame after all): undo its byte count.
    bucket.vertexBytes -= (meshData.positions.length / 3) * BATCH_CONSTANTS.BYTES_PER_VERTEX;
    return;
  }
  host.markBucketDirty(newBucketKey);
  // Swap-remove from the old bucket + decrement its byte accounting
  const idx = bucket.meshData.indexOf(meshData);
  if (idx >= 0) {
    const last = bucket.meshData.length - 1;
    if (idx !== last) bucket.meshData[idx] = bucket.meshData[last];
    bucket.meshData.pop();
  }
  const meshBytes = (meshData.positions.length / 3) * BATCH_CONSTANTS.BYTES_PER_VERTEX;
  bucket.vertexBytes = Math.max(0, bucket.vertexBytes - meshBytes);
  // Deliberately KEEP an emptied bucket in the map: rebuildPendingBatches
  // destroys its batchedMesh and deletes the shell. Removing it here would
  // orphan the live GPU buffers (rebuild skips keys it can't find).

  // resolveActiveBucket already created the target bucket + tracked bytes
  const newBucket = host.buckets.get(newBucketKey)!;
  newBucket.meshData.push(meshData);
  host.meshDataBucket.set(meshData, newBucket);
  affectedKeys.add(newBucketKey);
}

function translateFlatMeshesForEntity(host: SceneEntityTransformHost, expressId: number, delta: [number, number, number], beforeWrite?: (mesh: MeshData) => void): boolean {
  host.streamWork.invalidate(); // positions move in place below
  const meshDataList = host.meshDataMap.get(expressId);
  if (!meshDataList || meshDataList.length === 0) return false;
  const [dx, dy, dz] = delta;
  if (dx === 0 && dy === 0 && dz === 0) return false;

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
    beforeWrite?.(meshData);
    const pos = meshData.positions;
    for (let i = 0; i < pos.length; i += 3) {
      pos[i] += dx;
      pos[i + 1] += dy;
      pos[i + 2] += dz;
    }
    rebucketMovedMesh(host, meshData, affectedKeys);
    anyMoved = true;
  }
  if (!anyMoved) return false;
  host.bumpPickGeometryRevision();
  reuploadTexturedMeshes(host, expressId, meshDataList);
  host.boundingBoxes.delete(expressId);
  // The per-entity selection-highlight meshes in `this.meshes` are frozen
  // position copies made at selection time and are otherwise only cleared by
  // clear() — so a moved-while-selected entity (the gizmo holds the selection
  // through the drag) keeps drawing its highlight at the OLD position: a ghost.
  // Evict them so the highlight re-extracts from the moved geometry next frame.
  host.evictHighlightMeshes(expressId);
  for (const key of affectedKeys) {
    host.pendingBatchKeys.add(key);
  }
  return true;
}

/** Recompute an instanced entity's cached world AABB by unioning the transformed
 *  template AABB across its occurrences (using their CURRENT matrices). Used after
 *  a translate so bounds reflect the moved geometry. No-op for a non-instanced id. */
export function recomputeInstancedBoundsIn(host: SceneEntityTransformHost, expressId: number): void {
  const occurrences = host.instancedEntityMap.get(expressId);
  if (!occurrences || occurrences.length === 0) return;
  host.boundingBoxes.delete(expressId);
  for (const occ of occurrences) {
    const cpu = host.instancedTemplateCpu[occ.templateIndex];
    if (!cpu) continue;
    const dv = new DataView(cpu.instanceData);
    const w = host.unionInstancedWorldAabb(
      expressId, dv, occ.byteOffset, cpu.canonicalAnchors,
      cpu.localMin[0], cpu.localMin[1], cpu.localMin[2],
      cpu.localMax[0], cpu.localMax[1], cpu.localMax[2],
    );
    // GROW the template's cull union so a moved occurrence (Exploded mode,
    // #1289) can't be frustum/contribution-culled by its pre-move bounds.
    // The pre-move region stays in the union — monotonic growth only ever
    // culls LESS — and translation never changes an occurrence's size, so
    // maxOccRadius needs no update.
    const template = host.instancedTemplates[occ.templateIndex];
    if (template) foldOccurrenceWorldBox(template, w);
  }
  if (host.instanceSuppression.has(expressId)) host.boundingBoxes.delete(expressId);
}

/** Translate every GPU-instanced occurrence of `expressId` by `delta` (CPU record + GPU buffer + bounds, #1289). */
export function translateInstancedEntityIn(host: SceneEntityTransformHost, expressId: number, delta: [number, number, number]): boolean {
  const occurrences = host.instancedEntityMap.get(expressId);
  if (!occurrences || occurrences.length === 0) return false;
  const [dx, dy, dz] = delta;
  if (dx === 0 && dy === 0 && dz === 0) return false;

  const device = host.instancedDevice;
  let moved = false;
  for (const occ of occurrences) {
    const cpu = host.instancedTemplateCpu[occ.templateIndex];
    if (!cpu) continue;
    const b = occ.byteOffset;
    const translation = translateInstanceRecord(cpu, b, [dx, dy, dz]);
    // Push only the 12 translation bytes to the GPU buffer (in place), and
    // repack the moved anchors' delta stream on the next upload. Guarded on
    // the cached device so CPU-only tests still exercise the matrix math.
    const gpu = host.instancedTemplates[occ.templateIndex];
    if (gpu) invalidateInstancedRteDeltas(gpu.rteDeltas);
    if (device && gpu && gpu.instanceBuffer.size >= b + 60) device.queue.writeBuffer(gpu.instanceBuffer, b + 48, translation);
    moved = true;
  }
  if (!moved) return false;
  host.bumpPickGeometryRevision();
  host.instancePool.refreshOccurrences(occurrences, host.instancedTemplateCpu);

  // Rebuild the cached world AABB from the moved occurrence matrices so pick /
  // measure / section bounds stay correct. A simple in-place shift is unsafe for
  // an entity that has BOTH flat meshes and instanced occurrences: the flat
  // translate path deletes this same cache entry, which would strand the shift
  // (a later getInstancedEntityBounds would return null). Recomputing fresh is
  // robust regardless of the flat path and the upload-time bounds.
  recomputeInstancedBoundsIn(host, expressId);
  return true;
}

/** Translate flat, instanced, and GPU-tessellated geometry for `expressId` by `delta`. */
export function translateMeshesForEntityIn(host: SceneEntityTransformHost, expressId: number, delta: [number, number, number], beforeWrite?: (mesh: MeshData) => void): boolean {
  host.compact?.demote({ ids: [expressId] }); // pages cannot follow this: its meshes draw from buckets first
  host.appearanceController?.cancelFor(expressId);
  // An entity can have flat meshes, GPU-instanced occurrences, or both. The
  // instanced occurrences live in the per-template instance buffers, NOT in
  // meshDataMap, so the flat path below can't reach them — without this they
  // are "left behind" when a storey lifts in Exploded mode (#1289).
  //
  // Flat runs FIRST because it deletes the entity's cached world AABB; the
  // instanced pass runs last and rebuilds that AABB from the moved occurrence
  // matrices, so a mixed flat+instanced entity never ends up with stranded
  // (null) instanced bounds.
  const flatMoved = translateFlatMeshesForEntity(host, expressId, delta, beforeWrite);
  const instancedMoved = host.translateInstancedEntity(expressId, delta);
  const gpuMoved = host.gpuBatches.translateEntity(expressId, delta, host.modelTranslations);
  if (gpuMoved && !flatMoved && !instancedMoved && (delta[0] !== 0 || delta[1] !== 0 || delta[2] !== 0)) host.bumpPickGeometryRevision();
  return flatMoved || instancedMoved || gpuMoved;
}

/** Bulk variant of `translateMeshesForEntityIn`. */
export function translateMeshesForEntitiesIn(host: SceneEntityTransformHost, updates: Map<number, [number, number, number]>, beforeWrite?: (mesh: MeshData) => void): number {
  host.compact?.demote({ ids: updates.keys() }); // pages cannot follow this: these draw from buckets first
  let count = 0;
  for (const [id, delta] of updates) {
    if (host.translateMeshesForEntity(id, delta, beforeWrite)) count++;
  }
  return count;
}

/** Rotate every dedicated flat mesh for `expressId` by `angleRad` about +Y through `pivot`. */
export function rotateMeshesForEntityIn(host: SceneEntityTransformHost, expressId: number, angleRad: number, pivot: [number, number, number], beforeWrite?: (mesh: MeshData) => void): boolean {
  host.compact?.demote({ ids: [expressId] }); // pages cannot follow this: its meshes draw from buckets first
  host.appearanceController?.cancelFor(expressId);
  host.streamWork.invalidate(); // positions rotate in place below
  const meshDataList = host.meshDataMap.get(expressId);
  if (!meshDataList || meshDataList.length === 0) return false;
  if (angleRad === 0) return false;
  const cos = Math.cos(angleRad);
  const sin = Math.sin(angleRad);

  const affectedKeys = new Set<string>();
  let anyMoved = false;
  for (const meshData of meshDataList) {
    // Skip a genuinely shared color-merged mesh (see translateFlatMeshesForEntity).
    if (hostsOtherEntities(meshData.expressId === expressId ? meshData : { expressId, entityIds: meshData.entityIds })) continue;
    // Fold the per-element local-frame origin into the pivot (world = origin + pos).
    const px = pivot[0] - (meshData.origin?.[0] ?? 0);
    const pz = pivot[2] - (meshData.origin?.[2] ?? 0);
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
    rebucketMovedMesh(host, meshData, affectedKeys);
    anyMoved = true;
  }
  if (!anyMoved) return false;
  host.bumpPickGeometryRevision();
  reuploadTexturedMeshes(host, expressId, meshDataList);
  host.boundingBoxes.delete(expressId);
  // Selection-highlight meshes are frozen copies — evict so the highlight
  // re-extracts from the rotated geometry next frame (same as translate).
  host.evictHighlightMeshes(expressId);
  for (const key of affectedKeys) {
    host.pendingBatchKeys.add(key);
  }
  return true;
}

/** Bulk variant of `rotateMeshesForEntityIn`. */
export function rotateMeshesForEntitiesIn(host: SceneEntityTransformHost, updates: Map<number, { angle: number; pivot: [number, number, number] }>, beforeWrite?: (mesh: MeshData) => void): number {
  host.compact?.demote({ ids: updates.keys() }); // pages cannot follow this: these draw from buckets first
  let count = 0;
  for (const [id, { angle, pivot }] of updates) {
    if (host.rotateMeshesForEntity(id, angle, pivot, beforeWrite)) count++;
  }
  return count;
}
