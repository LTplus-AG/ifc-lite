/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Between a finished scene and its snapshot: capture on the way out, GPU
 * staging and piece assignment on the way back in. Scene owns the state; these
 * read what it hands them and publish nothing.
 */

import type { MeshData } from '@ifc-lite/geometry';
import { compactRow } from '@ifc-lite/geometry/compact';
import type { BatchedMesh } from './types.js';
import type { BoundingBox } from './scene-raycaster.js';
import type { InstancedOccurrence, InstancedTemplateCpu, InstancedTemplateGPU } from './scene-instance-types.js';
import { instanceWorldBox } from './scene-instance-bounds.js';
import type { RenderPipeline } from './pipeline.js';
import { entityIdAnchor, pinBatchEntityIdAnchor } from './entity-color-table.js';
import type { SceneCaptureCallback, SceneCaptureDrop, SceneSnapshot, SceneSnapshotBatch, SceneSnapshotCompactPage } from './scene-snapshot.js';
import { createStaticGpuBuffer } from './gpu-static-upload.js';
import { meshUniformArena, type MeshUniformSlot } from './mesh-uniform-arena.js';
import { destroyGpuResources, worldAabbFromPieces } from './scene-geometry.js';

export interface MergedBatchBytes {
  vertexData: ArrayBuffer | Float32Array;
  indices: Uint32Array;
  lod1Indices?: Uint32Array;
}

/** What the capture needs to read off Scene once finalize has swapped. */
export interface FinishedSceneView {
  policy: string;
  pristine: boolean;
  /** The compact meshes on pages at the swap; the snapshot records who they are, so a reopen with any other set is refused. */
  paged: Iterable<MeshData>;
  nextSplitId: number;
  /** The queued piece a bucket's placed copy came from. */
  sourceOf: (piece: MeshData) => MeshData;
  sharedFrameOrigins: Iterable<[number, [number, number, number]]>;
  activeBuckets: Iterable<[string, string]>;
  buckets: Iterable<{ key: string; meshData: MeshData[]; batchedMesh: BatchedMesh | null; vertexBytes: number }>;
}

/**
 * Keeps the arrays one finalize already merged, until the swap proves they are
 * what the scene draws. Holds them by reference: nothing is copied or read back.
 */
export class FinishedBatchCapture {
  private readonly ordinals = new Map<MeshData, number>();
  private readonly merged = new Map<string, { batchId: number; bytes: MergedBatchBytes }>();
  /** The mesh each piece was split from, by ordinal; a mesh's pieces are consecutive. */
  readonly sources: MeshData[] = [];

  constructor(readonly onCaptured: SceneCaptureCallback, readonly onDropped?: (reason: SceneCaptureDrop) => void) {}

  get hasPieces(): boolean { return this.ordinals.size > 0; }

  notePiece(piece: MeshData, source: MeshData): void {
    this.ordinals.set(piece, this.ordinals.size);
    this.sources.push(source);
  }

  noteMerged(key: string, batchId: number, bytes: MergedBatchBytes): void { this.merged.set(key, { batchId, bytes }); }

  /** The snapshot, or null when the scene is not exactly the captured pieces merged once. */
  build(scene: FinishedSceneView): SceneSnapshot | null {
    if (!scene.pristine || this.ordinals.size === 0) return null;
    const batches: SceneSnapshotBatch[] = [];
    let pieces = 0;
    for (const bucket of scene.buckets) {
      const batch = bucket.batchedMesh;
      if (!batch || bucket.meshData.length === 0) {
        if (batch || bucket.meshData.length > 0) return null;
        continue;
      }
      const merged = this.merged.get(bucket.key);
      if (!merged || merged.batchId !== batch.id || batch.expressIds.length !== bucket.meshData.length) return null;
      const ordinals = new Uint32Array(bucket.meshData.length), pieceIndexCounts = new Uint32Array(ordinals.length);
      for (let i = 0; i < ordinals.length; i++) {
        pieceIndexCounts[i] = bucket.meshData[i].indices.length;
        const ordinal = this.ordinals.get(scene.sourceOf(bucket.meshData[i]));
        if (ordinal === undefined || bucket.meshData[i].modelIndex) return null;
        ordinals[i] = ordinal;
      }
      pieces += ordinals.length;
      const { vertexData, indices, lod1Indices } = merged.bytes;
      batches.push({
        key: bucket.key, color: batch.color,
        ...(batch.finish ? { finish: batch.finish } : {}),
        ...(batch.origin ? { origin: batch.origin } : {}),
        ...(batch.bounds ? { bounds: batch.bounds } : {}),
        ...(batch.quantized ? { quantized: batch.quantized } : {}),
        ...(batch.modelIndices?.[0] !== undefined ? { modelIndex: batch.modelIndices[0] } : {}),
        vertexBytes: bucket.vertexBytes,
        expressIds: Uint32Array.from(batch.expressIds),
        ...(batch.laneIds ? { laneIds: Uint32Array.from(batch.laneIds) } : {}),
        ordinals, pieceIndexCounts,
        vertexData: vertexData instanceof ArrayBuffer ? new Uint8Array(vertexData) : new Uint8Array(vertexData.buffer, vertexData.byteOffset, vertexData.byteLength),
        indices,
        ...(lod1Indices ? { lod1Indices } : {}),
      });
    }
    if (pieces !== this.ordinals.size) return null;
    const paged = pagedIdentities(scene.paged);
    if (!paged) return null;
    return { policy: scene.policy, pieceCount: pieces, paged, nextSplitId: scene.nextSplitId,
      sharedFrameOrigins: [...scene.sharedFrameOrigins], activeBuckets: [...scene.activeBuckets], batches };
  }
}

/** Create GPU buffers for snapshot batches and optional compact pages; atomic rollback on throw. */
export function stageSnapshotBatches(snapshot: SceneSnapshot, device: GPUDevice, pipeline: RenderPipeline, firstBatchId: number, arenaCopySource = false): BatchedMesh[] {
  return stageBatchesCore(snapshot.batches, undefined, device, pipeline, firstBatchId, arenaCopySource);
}

/** Create GPU buffers for compact snapshot pages; atomic rollback on throw. */
export function stageSnapshotCompactPages(pages: readonly SceneSnapshotCompactPage[], device: GPUDevice, pipeline: RenderPipeline, firstBatchId: number, arenaCopySource = false): BatchedMesh[] {
  return stageBatchesCore(undefined, pages, device, pipeline, firstBatchId, arenaCopySource);
}

function stageBatchesCore(
  flat: readonly SceneSnapshotBatch[] | undefined,
  compact: readonly SceneSnapshotCompactPage[] | undefined,
  device: GPUDevice,
  pipeline: RenderPipeline,
  firstBatchId: number,
  arenaCopySource: boolean,
): BatchedMesh[] {
  const copy = arenaCopySource ? GPUBufferUsage.COPY_SRC : 0;
  const staged: BatchedMesh[] = [];
  let loose: GPUBuffer[] = [];
  let looseSlot: MeshUniformSlot | undefined;
  const track = (buffer: GPUBuffer): GPUBuffer => { loose.push(buffer); return buffer; };
  const allocUniform = () => {
    const uniformSlot = looseSlot = meshUniformArena(device, pipeline.getUniformBufferSize()).allocate();
    const bindGroup = device.createBindGroup({
      layout: pipeline.getBindGroupLayout(),
      entries: [{ binding: 0, resource: { buffer: uniformSlot.buffer, offset: uniformSlot.offset, size: uniformSlot.size } }],
    });
    return { uniformSlot, bindGroup };
  };
  try {
    if (flat) {
      for (const source of flat) {
        loose = []; looseSlot = undefined;
        const vertexBuffer = track(createStaticGpuBuffer(device, source.vertexData, GPUBufferUsage.VERTEX | copy));
        const indexBuffer = track(createStaticGpuBuffer(device, source.indices, GPUBufferUsage.INDEX | copy));
        const lod1IndexBuffer = source.lod1Indices ? track(createStaticGpuBuffer(device, source.lod1Indices, GPUBufferUsage.INDEX | copy)) : undefined;
        const { uniformSlot, bindGroup } = allocUniform();
        const expressIds = Array.from(source.expressIds);
        staged.push({
          id: firstBatchId + staged.length, colorKey: source.key, vertexBuffer, indexBuffer,
          indexCount: source.indices.length, color: source.color,
          ...(source.finish ? { finish: source.finish } : {}),
          expressIds, bindGroup, uniformSlot,
          ...(source.bounds ? { bounds: source.bounds } : {}),
          modelIndices: expressIds.map(() => source.modelIndex),
          ...(source.laneIds ? { laneIds: Array.from(source.laneIds) } : {}),
          ...(source.origin ? { origin: source.origin } : {}),
          ...(lod1IndexBuffer ? { lod1IndexBuffer, lod1IndexCount: source.lod1Indices!.length } : {}),
          ...(source.quantized ? { quantized: source.quantized } : {}),
        });
        loose = []; looseSlot = undefined;
      }
    }
    if (compact) {
      for (const page of compact) {
        loose = []; looseSlot = undefined;
        const vertexBuffer = track(createStaticGpuBuffer(device, page.vertexData, GPUBufferUsage.VERTEX | copy));
        const indexBuffer = track(createStaticGpuBuffer(device, page.indices, GPUBufferUsage.INDEX | copy));
        const hasLod1 = Boolean(page.lod1Indices?.length && page.lod1VertexData?.byteLength);
        const lod1IndexBuffer = hasLod1 ? track(createStaticGpuBuffer(device, page.lod1Indices!, GPUBufferUsage.INDEX | copy)) : undefined;
        const lod1VertexBuffer = hasLod1 ? track(createStaticGpuBuffer(device, page.lod1VertexData!, GPUBufferUsage.VERTEX | copy)) : undefined;
        const lod1IndexCount = hasLod1 ? page.lod1Indices!.length - (page.lod1Indices!.length % 3) : 0;
        const { uniformSlot, bindGroup } = allocUniform();
        const expressIds = Array.from(page.expressIds);
        const batch: BatchedMesh = {
          id: firstBatchId + staged.length, colorKey: page.colorKey, vertexBuffer, indexBuffer,
          indexCount: page.indices.length - (page.indices.length % 3), indexFormat: 'uint16', color: page.color,
          ...(page.finish ? { finish: page.finish } : {}),
          expressIds, entryRevision: 0, modelIndices: expressIds.map(() => page.modelIndex),
          bindGroup, uniformSlot, bounds: page.bounds, origin: page.origin, quantized: page.quantized,
          ...(page.normalModes ? { normalModes: true as const } : {}),
          ...(page.lodParts ? { lodParts: page.lodParts } : {}),
          ...(lod1IndexBuffer && lod1VertexBuffer ? { lod1IndexBuffer, lod1VertexBuffer, lod1IndexCount } : {}),
        };
        const anchor = entityIdAnchor(expressIds);
        if (anchor !== null) pinBatchEntityIdAnchor(batch, anchor);
        staged.push(batch);
        loose = []; looseSlot = undefined;
      }
    }
    return staged;
  } catch (error) {
    looseSlot?.release();
    for (const buffer of loose) buffer.destroy();
    for (const batch of staged) destroyGpuResources(batch);
    throw error;
  }
}

/**
 * Who `meshes` (compact, on pages or bound for them) are: sorted `[expressId, vertexCount, indexCount]` triples, read
 * from their compact rows without decoding one. A structural identity (entities and row sizes), not their contents:
 * those agree because a snapshot is attached only to the cache write it was captured with, and a reopen decodes its
 * meshes from that same record. Null for a mesh that is not compact or carries a model (pieces with one are not captured either).
 */
export function pagedIdentities(meshes: Iterable<MeshData>): Uint32Array | null {
  const rows: Array<[number, number, number]> = [];
  for (const mesh of meshes) {
    if (!mesh.compact || mesh.modelIndex) return null;
    const { vertexCount, indexCount } = compactRow(mesh.compact);
    rows.push([mesh.expressId, vertexCount, indexCount]);
  }
  rows.sort((a, b) => a[0] - b[0] || a[1] - b[1] || a[2] - b[2]);
  return Uint32Array.from(rows.flat());
}

/** Whether two {@link pagedIdentities} results name the same meshes. */
export function samePagedIdentities(a: Uint32Array | null, b: Uint32Array): boolean {
  return a !== null && a.length === b.length && a.every((value, i) => value === b[i]);
}

/**
 * Each batch's pieces in merge order, from the load's own pieces. Null when
 * they do not match it structurally: count, entity at each ordinal, each piece's
 * index count and each batch's total. Contents are not compared; they come from
 * the same cache write as the snapshot (see {@link pagedIdentities}).
 */
export function assignSnapshotPieces(snapshot: SceneSnapshot, pieces: readonly MeshData[]): Map<string, MeshData[]> | null {
  if (pieces.length !== snapshot.pieceCount) return null;
  const seen = new Uint8Array(pieces.length);
  const assigned = new Map<string, MeshData[]>();
  for (const batch of snapshot.batches) {
    const parts: MeshData[] = [];
    let indexCount = 0;
    for (let i = 0; i < batch.ordinals.length; i++) {
      const ordinal = batch.ordinals[i];
      const piece = pieces[ordinal];
      if (!piece || seen[ordinal] || piece.expressId !== batch.expressIds[i] || piece.indices.length !== batch.pieceIndexCounts[i]) return null;
      seen[ordinal] = 1;
      indexCount += piece.indices.length;
      parts.push(piece);
    }
    if (indexCount !== batch.indices.length) return null;
    assigned.set(batch.key, parts);
  }
  return assigned;
}

/**
 * The snapshot with its piece ordinals moved from the order the pieces were
 * queued in to the order `target` lists their meshes, which is the order a
 * reopen decodes and hydrates them in. `sources[ordinal]` is each piece's mesh,
 * as the capture reported it. Meshes of `target` that were never queued (a
 * hidden type) are skipped, as a hydrating reopen skips them. Null when
 * `target` is missing a queued mesh, so hydration could only refuse the result.
 */
export function reorderSnapshotPieces(snapshot: SceneSnapshot, sources: readonly MeshData[], target: readonly MeshData[]): SceneSnapshot | null {
  if (sources.length !== snapshot.pieceCount) return null;
  const firstOrdinal = new Map<MeshData, number>();
  for (let i = 0; i < sources.length; i++) {
    const known = firstOrdinal.get(sources[i]);
    if (known === undefined) firstOrdinal.set(sources[i], i);
    else if (sources[i - 1] !== sources[i]) return null; // a mesh queued twice
  }
  const moved = new Map<MeshData, number>();
  let next = 0;
  for (const mesh of target) {
    const first = firstOrdinal.get(mesh);
    if (first === undefined || moved.has(mesh)) continue;
    moved.set(mesh, next);
    let end = first;
    while (end < sources.length && sources[end] === mesh) end++;
    next += end - first;
  }
  if (next !== sources.length) return null;
  const remap = new Uint32Array(sources.length);
  for (let i = 0; i < sources.length; i++) remap[i] = moved.get(sources[i])! + (i - firstOrdinal.get(sources[i])!);
  return { ...snapshot, batches: snapshot.batches.map((batch) => ({ ...batch, ordinals: batch.ordinals.map((o) => remap[o]) })) };
}

/** Filter CPU selection bounding boxes to exclude occurrences belonging to hidden direct-snapshot models (before and after release). */
export function filterVisibleSelectionBoxes(
  boxes: Map<number, BoundingBox>,
  hiddenModels: ReadonlySet<number>,
  meshDataMap: ReadonlyMap<number, MeshData[]>,
  instancedEntityMap: ReadonlyMap<number, readonly InstancedOccurrence[]>,
  templates: readonly (InstancedTemplateGPU | undefined)[],
  cpuTemplates: readonly (InstancedTemplateCpu | undefined)[],
  releasedFlat?: (id: number) => BoundingBox | undefined,
): Map<number, BoundingBox> {
  const out = new Map<number, BoundingBox>();
  for (const [eid, box] of boxes) {
    const occ = instancedEntityMap.get(eid);
    const warmPieces = meshDataMap.get(eid);
    const hasHiddenOcc = occ?.some((o) => hiddenModels.has(templates[o.templateIndex]?.modelIndex ?? -1)) ?? false;
    const hasHiddenWarm = warmPieces?.some((p) => hiddenModels.has(p.modelIndex ?? 0)) ?? false;
    if (!hasHiddenOcc && !hasHiddenWarm) { out.set(eid, box); continue; }
    const warmBox = warmPieces ? worldAabbFromPieces(warmPieces.filter((p) => !hiddenModels.has(p.modelIndex ?? 0)), eid) : null;
    const releasedBox = releasedFlat?.(eid);
    const flatBox = warmBox && releasedBox
      ? {
        min: { x: Math.min(warmBox.min.x, releasedBox.min.x), y: Math.min(warmBox.min.y, releasedBox.min.y), z: Math.min(warmBox.min.z, releasedBox.min.z) },
        max: { x: Math.max(warmBox.max.x, releasedBox.max.x), y: Math.max(warmBox.max.y, releasedBox.max.y), z: Math.max(warmBox.max.z, releasedBox.max.z) },
      }
      : (warmBox ?? releasedBox);
    if (flatBox) out.set(eid, flatBox);
    if (occ) {
      for (const o of occ) {
        if (hiddenModels.has(templates[o.templateIndex]?.modelIndex ?? -1)) continue;
        const cpu = cpuTemplates[o.templateIndex];
        if (!cpu) continue;
        instanceWorldBox(cpu, new DataView(cpu.instanceData), o.byteOffset, cpu.canonicalAnchors, out, eid);
      }
    }
  }
  return out;
}

/**
 * Yield visible `[expressId, box]` entries for CPU raycast/rect selection when a
 * direct-snapshot model is hidden, keeping each surviving flat piece and visible
 * instanced occurrence as its own box so disjoint models or pieces sharing an
 * expressId do not form a single void-spanning AABB.
 */
export function* filterVisibleSelectionBoxEntries(
  boxes: Map<number, BoundingBox>,
  hiddenModels: ReadonlySet<number>,
  meshDataMap: ReadonlyMap<number, MeshData[]>,
  instancedEntityMap: ReadonlyMap<number, readonly InstancedOccurrence[]>,
  templates: readonly (InstancedTemplateGPU | undefined)[],
  cpuTemplates: readonly (InstancedTemplateCpu | undefined)[],
  retainedFlatBoxes?: (id: number) => readonly BoundingBox[] | undefined,
): IterableIterator<readonly [number, BoundingBox]> {
  const scratch = new Map<number, BoundingBox>();
  for (const [eid, box] of boxes) {
    const warmPieces = meshDataMap.get(eid);
    const retainedFlat = retainedFlatBoxes?.(eid);
    const occ = instancedEntityMap.get(eid);
    const warmCount = warmPieces?.length ?? 0;
    const occCount = occ?.length ?? 0;
    if (warmCount === 0 && retainedFlat === undefined && occCount === 0) { yield [eid, box]; continue; }
    if (warmPieces && warmPieces.length === 1 && retainedFlat === undefined && occCount === 0 && !hiddenModels.has(warmPieces[0].modelIndex ?? 0)) {
      yield [eid, box];
      continue;
    }
    if (warmCount === 0 && retainedFlat === undefined && occ && occ.length === 1 && !hiddenModels.has(templates[occ[0].templateIndex]?.modelIndex ?? -1)) {
      yield [eid, box];
      continue;
    }
    if (warmPieces) {
      for (const piece of warmPieces) {
        if (hiddenModels.has(piece.modelIndex ?? 0)) continue;
        const pieceBox = worldAabbFromPieces([piece], eid);
        if (pieceBox) yield [eid, pieceBox];
      }
    }
    if (retainedFlat) {
      for (const flatBox of retainedFlat) yield [eid, flatBox];
    }
    if (occ) {
      for (const o of occ) {
        if (hiddenModels.has(templates[o.templateIndex]?.modelIndex ?? -1)) continue;
        const cpu = cpuTemplates[o.templateIndex];
        if (!cpu) continue;
        scratch.clear();
        instanceWorldBox(cpu, new DataView(cpu.instanceData), o.byteOffset, cpu.canonicalAnchors, scratch, eid);
        const occBox = scratch.get(eid);
        if (occBox) yield [eid, occBox];
      }
    }
  }
}
