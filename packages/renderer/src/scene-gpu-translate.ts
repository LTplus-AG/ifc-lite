/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Per-batch span metadata and GPU-side in-place vertex translation for
 * GPU-tessellated `BatchedMesh` instances (exploded levels, gizmo moves, and
 * edit-card translations without CPU readback or re-tessellation).
 */

import type { EntityMove } from './entity-move.js';
import type { ModelTranslations } from './model-translation.js';
import type { BoundingBox } from './scene-raycaster.js';
import { unionOfBoxes } from './scene-geometry.js';
import type { BatchedMesh } from './types.js';

export function sameBox(a: BoundingBox, b: BoundingBox): boolean {
  return a.min.x === b.min.x && a.min.y === b.min.y && a.min.z === b.min.z
    && a.max.x === b.max.x && a.max.y === b.max.y && a.max.z === b.max.z;
}

export function mergeBox(a: BoundingBox, b: BoundingBox): BoundingBox {
  return {
    min: { x: Math.min(a.min.x, b.min.x), y: Math.min(a.min.y, b.min.y), z: Math.min(a.min.z, b.min.z) },
    max: { x: Math.max(a.max.x, b.max.x), y: Math.max(a.max.y, b.max.y), z: Math.max(a.max.z, b.max.z) },
  };
}

export function cloneBox(b: BoundingBox, dx = 0, dy = 0, dz = 0): BoundingBox {
  return {
    min: { x: b.min.x + dx, y: b.min.y + dy, z: b.min.z + dz },
    max: { x: b.max.x + dx, y: b.max.y + dy, z: b.max.z + dz },
  };
}

export interface GpuBatchSpanRange {
  readonly vertexOffset: number;
  readonly vertexCount: number;
  readonly indexOffset: number;
  readonly indexCount: number;
}

export interface GpuBatchSpanMeta {
  device: GPUDevice;
  spans: Map<number, GpuBatchSpanRange[]>;
  spanBounds: ReadonlyMap<number, readonly BoundingBox[]>;
}

const ZERO_INDICES = new Uint32Array(16384);
const batchSpanMeta = new WeakMap<BatchedMesh, GpuBatchSpanMeta>();

/** Internal hook called by `createGpuTessellatedBatchedMesh` to register per-entity GPU vertex/index spans and per-span analytical bounds. */
export function registerGpuBatchSpanMeta(
  batch: BatchedMesh,
  device: GPUDevice,
  spans: Map<number, GpuBatchSpanRange[]>,
  spanBounds: ReadonlyMap<number, readonly BoundingBox[]>,
): void {
  batchSpanMeta.set(batch, { device, spans, spanBounds });
}

export function getGpuBatchSpanMeta(batch: BatchedMesh): GpuBatchSpanMeta | undefined {
  return batchSpanMeta.get(batch);
}

export function deleteGpuBatchSpanMeta(batch: BatchedMesh): void {
  batchSpanMeta.delete(batch);
}

export function zeroIndexSpan(device: GPUDevice, buffer: GPUBuffer, indexOffset: number, indexCount: number): void {
  let pos = indexOffset;
  let rem = indexCount;
  while (rem > 0) {
    const chunk = Math.min(rem, ZERO_INDICES.length);
    const view = chunk === ZERO_INDICES.length ? ZERO_INDICES : ZERO_INDICES.subarray(0, chunk);
    device.queue.writeBuffer(buffer, pos * 4, view);
    pos += chunk;
    rem -= chunk;
  }
}

const TRANSLATE_WGSL = /* wgsl */ `
struct TranslateParams {
  vertexOffset: u32,
  vertexCount: u32,
  _pad0: u32,
  _pad1: u32,
  delta: vec3<f32>,
  _pad2: f32,
}
@group(0) @binding(0) var<uniform> params: TranslateParams;
@group(0) @binding(1) var<storage, read_write> verts: array<f32>;

@compute @workgroup_size(64)
fn main(@builtin(global_invocation_id) gid: vec3<u32>) {
  let idx = gid.x;
  if (idx >= params.vertexCount) { return; }
  let base = (params.vertexOffset + idx) * 7u;
  verts[base + 0u] = verts[base + 0u] + params.delta.x;
  verts[base + 1u] = verts[base + 1u] + params.delta.y;
  verts[base + 2u] = verts[base + 2u] + params.delta.z;
}
`;

interface TranslatePipeline {
  pipeline: GPUComputePipeline;
  bindGroupLayout: GPUBindGroupLayout;
}

const translatePipelines = new WeakMap<GPUDevice, TranslatePipeline>();
const MAX_VERTS_PER_DISPATCH = 65535 * 64;
const GPU_USAGE_STORAGE = 0x80;
const GPU_USAGE_UNIFORM = 0x40;
const GPU_USAGE_COPY_DST = 0x08;

function getTranslatePipeline(device: GPUDevice): TranslatePipeline | null {
  const cached = translatePipelines.get(device);
  if (cached) return cached;
  if (
    typeof device.createShaderModule !== 'function'
    || typeof device.createComputePipeline !== 'function'
    || typeof device.createBindGroupLayout !== 'function'
    || typeof device.createPipelineLayout !== 'function'
    || typeof device.createCommandEncoder !== 'function'
  ) {
    return null;
  }
  const module = device.createShaderModule({ label: 'gpu-tess-translate-vertices', code: TRANSLATE_WGSL });
  const bindGroupLayout = device.createBindGroupLayout({
    label: 'gpu-tess-translate-bgl',
    entries: [
      { binding: 0, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'uniform' } },
      { binding: 1, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'storage' } },
    ],
  });
  const pipeline = device.createComputePipeline({
    label: 'gpu-tess-translate-pipeline',
    layout: device.createPipelineLayout({ bindGroupLayouts: [bindGroupLayout] }),
    compute: { module, entryPoint: 'main' },
  });
  const entry = { pipeline, bindGroupLayout };
  translatePipelines.set(device, entry);
  return entry;
}

/** Shift vertex positions of one entity's GPU-tessellated spans in place without CPU readback. */
function translateGpuVertexSpans(
  device: GPUDevice,
  vertexBuffer: GPUBuffer,
  spans: readonly GpuBatchSpanRange[],
  delta: readonly [number, number, number],
  edit?: EntityMove,
): void {
  if (spans.length === 0 || (delta[0] === 0 && delta[1] === 0 && delta[2] === 0)) return;
  if (typeof vertexBuffer.usage === 'number' && (vertexBuffer.usage & GPU_USAGE_STORAGE) === 0) return;
  const tp = getTranslatePipeline(device);
  if (!tp) return;
  const temps: GPUBuffer[] = [];
  const encoder = device.createCommandEncoder({ label: 'gpu-tess-translate-enc' });
  const pass = encoder.beginComputePass({ label: 'gpu-tess-translate-pass' });
  pass.setPipeline(tp.pipeline);
  try {
    for (const sp of spans) {
      let off = sp.vertexOffset;
      let rem = sp.vertexCount;
      while (rem > 0) {
        const cnt = Math.min(rem, MAX_VERTS_PER_DISPATCH);
        const paramBuf = device.createBuffer({
          label: 'gpu-tess-translate-params',
          size: 32,
          usage: GPU_USAGE_UNIFORM | GPU_USAGE_COPY_DST,
        });
        temps.push(paramBuf);
        const raw = new ArrayBuffer(32);
        const u32 = new Uint32Array(raw);
        const f32 = new Float32Array(raw);
        u32[0] = off;
        u32[1] = cnt;
        f32[4] = delta[0];
        f32[5] = delta[1];
        f32[6] = delta[2];
        device.queue.writeBuffer(paramBuf, 0, raw);
        const bg = device.createBindGroup({
          layout: tp.bindGroupLayout,
          entries: [
            { binding: 0, resource: { buffer: paramBuf } },
            { binding: 1, resource: { buffer: vertexBuffer } },
          ],
        });
        pass.setBindGroup(0, bg);
        pass.dispatchWorkgroups(Math.ceil(cnt / 64));
        off += cnt;
        rem -= cnt;
      }
    }
    pass.end();
    if (edit) {
      edit.stage(device.queue, encoder.finish(), temps);
      temps.length = 0; // owned until submission
    } else device.queue.submit([encoder.finish()]);
  } finally {
    for (const buf of temps) buf.destroy();
  }
}

/** Translate one entity inside a single GPU-tessellated batch (GPU vertex buffer + analytical bounds + drawable bounds). */
export function translateEntityInGpuBatch(
  batch: BatchedMesh,
  expressId: number,
  delta: readonly [number, number, number],
  batchEntityBoxes: Map<BatchedMesh, Map<number, BoundingBox[]>>,
  cachedRaycastLayers: WeakMap<BatchedMesh, Map<number, BoundingBox>[]>,
  translations?: ModelTranslations,
): boolean {
  if (!batch.expressIds.includes(expressId)) return false;
  const [dx, dy, dz] = delta;
  if (dx === 0 && dy === 0 && dz === 0) return true;
  const bBoxes = batchEntityBoxes.get(batch), list = bBoxes?.get(expressId);
  const { origin, bounds } = batch;
  translations?.edit?.onFailure(() => {
    batch.origin = origin;
    batch.bounds = bounds;
    if (list) bBoxes!.set(expressId, list);
    cachedRaycastLayers.delete(batch);
  });
  const meta = batchSpanMeta.get(batch);
  const spans = meta?.spans.get(expressId);
  if (meta && spans && spans.length > 0) {
    translateGpuVertexSpans(meta.device, batch.vertexBuffer, spans, delta, translations?.edit);
  } else if (batch.expressIds.length === 1) {
    // Single-entity batch with no registered span metadata: shift its drawable origin so GPU rendering stays in sync with bounds.
    batch.origin = batch.origin
      ? [batch.origin[0] + dx, batch.origin[1] + dy, batch.origin[2] + dz]
      : [dx, dy, dz];
  } else {
    // Multi-entity batch without span metadata cannot move one entity's GPU vertices; refuse without mutating bounds.
    return false;
  }
  if (bBoxes && list) {
    bBoxes.set(expressId, list.map((box) => cloneBox(box, dx, dy, dz)));
    cachedRaycastLayers.delete(batch);
    const allBoxes: BoundingBox[] = [];
    for (const entityList of bBoxes.values()) {
      for (const box of entityList) allBoxes.push(box);
    }
    const u = unionOfBoxes(allBoxes);
    if (u) {
      batch.bounds = { min: [u.min.x, u.min.y, u.min.z], max: [u.max.x, u.max.y, u.max.z] };
    }
  } else if (batch.bounds && batch.expressIds.length === 1) {
    batch.bounds = {
      min: [batch.bounds.min[0] + dx, batch.bounds.min[1] + dy, batch.bounds.min[2] + dz],
      max: [batch.bounds.max[0] + dx, batch.bounds.max[1] + dy, batch.bounds.max[2] + dz],
    };
  }
  translations?.registerDrawable(batch, batch.modelIndices?.[0] ?? 0);
  return true;
}

// Keep the model-space edges. Undoing a large offset by subtraction can erase a whole span.
const sourceBoxes = new WeakMap<BoundingBox, BoundingBox>();
export function placedBox(source: BoundingBox, dx: number, dy: number, dz: number): BoundingBox {
  const placed = cloneBox(source, dx, dy, dz);
  sourceBoxes.set(placed, cloneBox(source, 0, 0, 0));
  return placed;
}

/** Stage every analytical entity box from its baseline before publishing any of them. */
export function stageModelBoxesInGpuBatches(
  batches: readonly BatchedMesh[],
  modelIndex: number,
  from: readonly [number, number, number],
  to: readonly [number, number, number],
  batchEntityBoxes: Map<BatchedMesh, Map<number, BoundingBox[]>>,
  cachedRaycastLayers: WeakMap<BatchedMesh, Map<number, BoundingBox>[]>,
): () => boolean {
  if (to.every((v, i) => v === from[i])) return () => false;
  const place = (box: BoundingBox) => placedBox(sourceBoxes.get(box) ?? cloneBox(box, -from[0], -from[1], -from[2]), ...to);
  const staged: { batch: BatchedMesh; map: Map<number, BoundingBox[]>; boxes: Map<number, BoundingBox[]> }[] = [];
  for (const b of batches) {
    if ((b.modelIndices?.[0] ?? 0) !== modelIndex) continue;
    const map = batchEntityBoxes.get(b);
    if (!map) continue;
    staged.push({ batch: b, map, boxes: new Map([...map].map(([id, list]) => [id, list.map(place)])) });
  }
  return () => {
    for (const { batch, map, boxes } of staged) {
      for (const [id, list] of boxes) map.set(id, list);
      cachedRaycastLayers.delete(batch);
    }
    return staged.length > 0;
  };
}

/** Merge analytical bounds for `expressId` across batches belonging to `modelIndex`. */
export function getEntityBoundsForModelInGpuBatches(
  batches: readonly BatchedMesh[],
  expressId: number,
  modelIndex: number,
  batchEntityBoxes: Map<BatchedMesh, Map<number, BoundingBox[]>>,
): BoundingBox | null {
  let acc: BoundingBox | null = null;
  for (const b of batches) {
    if ((b.modelIndices?.[0] ?? 0) !== modelIndex) continue;
    const list = batchEntityBoxes.get(b)?.get(expressId);
    if (!list) continue;
    for (const box of list) acc = acc ? mergeBox(acc, box) : cloneBox(box);
  }
  return acc;
}
