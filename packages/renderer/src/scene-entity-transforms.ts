/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { MeshData } from '@ifc-lite/geometry';
import { BATCH_CONSTANTS } from './constants.js';
import type { SpatialChunkingConfig } from './chunk-grid.js';
import type { foldOccurrenceWorldBox } from './instanced-render.js';
import { invalidateInstancedRteDeltas } from './instanced-rte.js';
import type { assertModelTranslation, assertModelYaw, ModelTranslations, ModelYaw, yawEqual } from './model-translation.js';
import type { bucketModelIndex } from './scene-batch-rebuild.js';
import type { PrecisionBucket } from './scene-bucket-routing.js';
import type { SceneCompact } from './scene-compact.js';
import type { SceneGpuBatches } from './scene-gpu-batches.js';
import type { SceneInstancePool } from './scene-gpu-instancing.js';
import type { InstanceSuppression } from './scene-instance-suppression.js';
import type { translateInstanceRecord } from './scene-instance-translation.js';
import type { InstancedOccurrence, InstancedTemplateCpu, InstancedTemplateGPU } from './scene-instance-types.js';
import type { refreshTexturedBounds, rotateSceneModelInstances, translateSceneModel } from './scene-model-translation.js';
import type { originPreservesTriangleTopology } from './scene-precision.js';
import type { BoundingBox } from './scene-raycaster.js';
import type { SceneSnapshotLifecycle } from './scene-snapshot-lifecycle.js';
import type { StreamAssembly } from './scene-stream-assembly.js';
import { hasRenderableTexture } from './scene-textured-upload.js';
import type { TexturedMesh } from './textured-drawable.js';
import { interleaveTexturedVertices } from './textured-vertices.js';
import type { BatchedMesh, Mesh } from './types.js';

export interface SceneEntityTransformDeps {
  originPreservesTriangleTopology: typeof originPreservesTriangleTopology;
  translateSceneModel: typeof translateSceneModel;
  rotateSceneModelInstances: typeof rotateSceneModelInstances;
  refreshTexturedBounds: typeof refreshTexturedBounds;
  assertModelTranslation: typeof assertModelTranslation;
  assertModelYaw: typeof assertModelYaw;
  yawEqual: typeof yawEqual;
  bucketModelIndex: typeof bucketModelIndex;
  foldOccurrenceWorldBox: typeof foldOccurrenceWorldBox;
  translateInstanceRecord: typeof translateInstanceRecord;
}

export interface SceneEntityTransformHost {
  readonly deps: SceneEntityTransformDeps;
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

function hasForeignEntityId(meshData: MeshData, expressId: number): boolean {
  if (!meshData.entityIds || meshData.entityIds.length === 0) return false;
  for (let i = 0; i < meshData.entityIds.length; i++) {
    if (meshData.entityIds[i] !== expressId) return true;
  }
  return false;
}

function reuploadTexturedMeshes(host: SceneEntityTransformHost, expressId: number, meshDataList: readonly MeshData[]): void {
  if (!host.texturedDevice || host.texturedMeshes.length === 0) return;
  const texturedData = meshDataList.filter((md) => hasRenderableTexture(md));
  if (texturedData.length === 0) return;
  const entries = host.texturedMeshes.filter((tm) => tm.expressId === expressId);
  for (let i = 0; i < entries.length && i < texturedData.length; i++) {
    const interleaved = interleaveTexturedVertices(texturedData[i]);
    if (interleaved) {
      host.texturedDevice.queue.writeBuffer(entries[i].vertexBuffer, 0, interleaved);
      host.deps.refreshTexturedBounds(host.modelTranslations, entries[i], texturedData[i]);
    }
  }
}

/** Mark a moved/rotated mesh's bucket dirty and migrate it when chunking or f32 precision requires a new bucket. */
function rebucketMovedMesh(host: SceneEntityTransformHost, meshData: MeshData, affectedKeys: Set<string>): void {
  const bucket = host.meshDataBucket.get(meshData);
  if (!bucket) return;
  affectedKeys.add(bucket.key);
  host.markBucketDirty(bucket.key);
  const frame = bucket.frameOrigin ?? bucket.batchedMesh?.origin;
  const stranded = frame !== undefined && !host.deps.originPreservesTriangleTopology([meshData], frame);
  if (!host.spatialChunking && !stranded) return;

  const newBaseKey = host.bucketBaseKey(meshData);
  if (!stranded && host.baseColorKey(bucket.key) === newBaseKey) return;

  const newBucketKey = host.resolveActiveBucket(newBaseKey, meshData);
  if (newBucketKey === bucket.key) {
    // Routing kept it in the same bucket: undo the byte count added by resolveActiveBucket.
    bucket.vertexBytes -= (meshData.positions.length / 3) * BATCH_CONSTANTS.BYTES_PER_VERTEX;
    return;
  }
  host.markBucketDirty(newBucketKey);
  const idx = bucket.meshData.indexOf(meshData);
  if (idx >= 0) {
    const last = bucket.meshData.length - 1;
    if (idx !== last) bucket.meshData[idx] = bucket.meshData[last];
    bucket.meshData.pop();
  }
  const meshBytes = (meshData.positions.length / 3) * BATCH_CONSTANTS.BYTES_PER_VERTEX;
  bucket.vertexBytes = Math.max(0, bucket.vertexBytes - meshBytes);
  // Keep emptied buckets in `host.buckets` so rebuildPendingBatches destroys their live GPU buffers.
  const newBucket = host.buckets.get(newBucketKey)!;
  newBucket.meshData.push(meshData);
  host.meshDataBucket.set(meshData, newBucket);
  affectedKeys.add(newBucketKey);
}

function translateFlatMeshesForEntity(
  host: SceneEntityTransformHost,
  expressId: number,
  delta: [number, number, number],
  beforeWrite?: (mesh: MeshData) => void,
): boolean {
  host.streamWork.invalidate();
  const meshDataList = host.meshDataMap.get(expressId);
  if (!meshDataList || meshDataList.length === 0) return false;
  const [dx, dy, dz] = delta;
  if (dx === 0 && dy === 0 && dz === 0) return false;

  const affectedKeys = new Set<string>();
  let anyMoved = false;
  for (const meshData of meshDataList) {
    if (hasForeignEntityId(meshData, expressId)) continue;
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
  host.evictHighlightMeshes(expressId);
  for (const key of affectedKeys) {
    host.pendingBatchKeys.add(key);
  }
  return true;
}

/** Recompute an instanced entity's cached world AABB from its current occurrence matrices. */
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
    const template = host.instancedTemplates[occ.templateIndex];
    if (template) host.deps.foldOccurrenceWorldBox(template, w);
  }
  if (host.instanceSuppression.has(expressId)) host.boundingBoxes.delete(expressId);
}

/** Translate every GPU-instanced occurrence of `expressId` by `delta` (CPU record + GPU buffer + bounds). */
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
    const translation = host.deps.translateInstanceRecord(cpu, b, [dx, dy, dz]);
    const gpu = host.instancedTemplates[occ.templateIndex];
    if (gpu) invalidateInstancedRteDeltas(gpu.rteDeltas);
    if (device && gpu && gpu.instanceBuffer.size >= b + 60) device.queue.writeBuffer(gpu.instanceBuffer, b + 48, translation);
    moved = true;
  }
  if (!moved) return false;
  host.bumpPickGeometryRevision();
  host.instancePool.refreshOccurrences(occurrences, host.instancedTemplateCpu);
  recomputeInstancedBoundsIn(host, expressId);
  return true;
}

/** Translate flat, instanced, and GPU-tessellated geometry for `expressId` by `delta`. */
export function translateMeshesForEntityIn(
  host: SceneEntityTransformHost,
  expressId: number,
  delta: [number, number, number],
  beforeWrite?: (mesh: MeshData) => void,
): boolean {
  host.compact?.demote({ ids: [expressId] });
  host.appearanceController?.cancelFor(expressId);
  // Flat runs first (deletes cached AABB); instanced runs next and rebuilds bounds for mixed entities.
  const flatMoved = translateFlatMeshesForEntity(host, expressId, delta, beforeWrite);
  const instancedMoved = host.translateInstancedEntity(expressId, delta);
  const gpuMoved = host.gpuBatches.translateEntity(expressId, delta, host.modelTranslations);
  if (gpuMoved && !flatMoved && !instancedMoved && (delta[0] !== 0 || delta[1] !== 0 || delta[2] !== 0)) host.bumpPickGeometryRevision();
  return flatMoved || instancedMoved || gpuMoved;
}

/** Bulk variant of `translateMeshesForEntityIn`. */
export function translateMeshesForEntitiesIn(
  host: SceneEntityTransformHost,
  updates: Map<number, [number, number, number]>,
  beforeWrite?: (mesh: MeshData) => void,
): number {
  host.compact?.demote({ ids: updates.keys() });
  let count = 0;
  for (const [id, delta] of updates) {
    if (host.translateMeshesForEntity(id, delta, beforeWrite)) count++;
  }
  return count;
}

/** Rotate every dedicated flat mesh for `expressId` by `angleRad` about +Y through `pivot`. */
export function rotateMeshesForEntityIn(
  host: SceneEntityTransformHost,
  expressId: number,
  angleRad: number,
  pivot: [number, number, number],
  beforeWrite?: (mesh: MeshData) => void,
): boolean {
  host.compact?.demote({ ids: [expressId] });
  host.appearanceController?.cancelFor(expressId);
  host.streamWork.invalidate();
  const meshDataList = host.meshDataMap.get(expressId);
  if (!meshDataList || meshDataList.length === 0) return false;
  if (angleRad === 0) return false;
  const cos = Math.cos(angleRad);
  const sin = Math.sin(angleRad);

  const affectedKeys = new Set<string>();
  let anyMoved = false;
  for (const meshData of meshDataList) {
    if (hasForeignEntityId(meshData, expressId)) continue;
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
  host.evictHighlightMeshes(expressId);
  for (const key of affectedKeys) {
    host.pendingBatchKeys.add(key);
  }
  return true;
}

/** Bulk variant of `rotateMeshesForEntityIn`. */
export function rotateMeshesForEntitiesIn(
  host: SceneEntityTransformHost,
  updates: Map<number, { angle: number; pivot: [number, number, number] }>,
  beforeWrite?: (mesh: MeshData) => void,
): number {
  host.compact?.demote({ ids: updates.keys() });
  let count = 0;
  for (const [id, { angle, pivot }] of updates) {
    if (host.rotateMeshesForEntity(id, angle, pivot, beforeWrite)) count++;
  }
  return count;
}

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

function moveBucketFrames(
  host: SceneEntityTransformHost,
  modelIndex: number,
  from: readonly [number, number, number],
  to: readonly [number, number, number],
): void {
  const delta = [to[0] - from[0], to[1] - from[1], to[2] - from[2]] as const;
  for (const bucket of host.buckets.values()) {
    if (!bucket.frameOrigin || host.deps.bucketModelIndex(bucket.key) !== modelIndex) continue;
    const [x, y, z] = bucket.frameOrigin;
    bucket.frameOrigin = [x + delta[0], y + delta[1], z + delta[2]];
  }
  host.streamWork.forgetVerdicts();
}

/** Apply an absolute workspace translation for `modelIndex` (#4226). */
export function setModelTranslationIn(host: SceneEntityTransformHost, modelIndex: number, translation: readonly [number, number, number]): boolean {
  host.deps.assertModelTranslation(modelIndex, translation);
  if (translation.some((v, i) => v !== host.modelTranslations.get(modelIndex)[i])) {
    host.compact?.demote({ modelIndex });
    host.sealKeyedInstancing(modelIndex);
  }
  const previous = host.modelTranslations.get(modelIndex);
  const changed = host.deps.translateSceneModel(translationScope(host), modelIndex, translation);
  if (changed) {
    moveBucketFrames(host, modelIndex, previous, translation);
    host.gpuBatches.translateModelBounds(modelIndex, previous, translation);
  }
  dropOrphanedSuppressedBounds(host);
  if (changed) host.bumpPickGeometryRevision();
  return changed;
}

/** Apply an absolute workspace yaw rotation for `modelIndex`'s instanced occurrences (#4890). */
export function setModelRotationIn(
  host: SceneEntityTransformHost,
  modelIndex: number,
  angle: number,
  pivot: readonly [number, number, number],
): boolean {
  const yaw: ModelYaw | null = angle === 0 ? null : { angle, px: pivot[0], pz: pivot[2] };
  host.deps.assertModelYaw(yaw);
  if (!host.deps.yawEqual(host.modelTranslations.getYaw(modelIndex), yaw)) {
    host.compact?.demote({ modelIndex });
    host.sealKeyedInstancing(modelIndex);
  }
  const changed = host.deps.rotateSceneModelInstances(translationScope(host), modelIndex, yaw);
  dropOrphanedSuppressedBounds(host);
  if (changed) host.bumpPickGeometryRevision();
  return changed;
}
