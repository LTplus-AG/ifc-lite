/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * GPU-side index assembly for `StreamAssembly` when the batch's meshes are drawn
 * in another order than its fragments hold them (#14934): each fragment's
 * indices are rebased as in `gpu-index-rebase.ts` and every mesh's go to its own
 * place. One dispatch per fragment; an index finds its mesh by binary search.
 */

import type { MeshData } from '@ifc-lite/geometry';
import { computeDispatch2D, hasGpuCompute } from './gpu-geometry-codec-shaders.js';
import type { IndexRebaseRun } from './gpu-index-rebase.js';

/** `pieces`: per mesh its first index in the fragment, then in the batch. The last piece at or before an index holds it. */
export const INDEX_ORDER_WGSL = /* wgsl */ `
struct Params {
  firstPiece: u32,
  pieceCount: u32,
  count: u32,
  baseVertex: u32,
  strideX: u32,
}
@group(0) @binding(0) var<uniform> params: Params;
@group(0) @binding(1) var<storage, read> src: array<u32>;
@group(0) @binding(2) var<storage, read_write> dst: array<u32>;
@group(0) @binding(3) var<storage, read> pieces: array<vec2<u32>>;

@compute @workgroup_size(64)
fn main(@builtin(global_invocation_id) gid: vec3<u32>) {
  let i = gid.y * params.strideX + gid.x;
  if (i >= params.count) { return; }
  var lo = params.firstPiece;
  var hi = params.firstPiece + params.pieceCount;
  while (hi - lo > 1u) {
    let mid = (lo + hi) / 2u;
    if (pieces[mid].x <= i) { lo = mid; } else { hi = mid; }
  }
  dst[pieces[lo].y + i - pieces[lo].x] = src[i] + params.baseVertex;
}
`;

const PARAM_BYTES = 32;

export interface OrderedPieces {
  /** `[first index in the fragment, first index in the batch]` per mesh that has indices, fragment after fragment. */
  readonly words: Uint32Array;
  /** Pieces of each run. */
  readonly counts: readonly number[];
}

/** Where each mesh of `runs` starts, and where it goes when the meshes are written in `order`. */
export function orderedPieces(runs: readonly { readonly meshes: readonly Pick<MeshData, 'indices'>[] }[], order: Uint32Array): OrderedPieces {
  const meshes = runs.flatMap((run) => run.meshes);
  const target = new Uint32Array(meshes.length);
  let at = 0;
  for (let n = 0; n < order.length; n++) { target[order[n]!] = at; at += meshes[order[n]!]!.indices.length; }
  const words = new Uint32Array(meshes.length * 2);
  let used = 0, m = 0;
  const counts = runs.map((run) => {
    const before = used;
    let start = 0;
    for (const mesh of run.meshes) {
      if (mesh.indices.length > 0) { words[used++] = start; words[used++] = target[m]!; }
      start += mesh.indices.length;
      m++;
    }
    return (used - before) / 2;
  });
  return { words: words.subarray(0, used), counts };
}

/** Whether `device` can write the runs in order, for fewer uploaded bytes than the indices themselves. */
export function canOrderIndicesOnGpu(device: GPUDevice, runs: readonly IndexRebaseRun[], pieces: OrderedPieces, dstBytes: number): boolean {
  if (!hasGpuCompute(device) || pieces.words.length === 0) return false;
  const maxStorage = device.limits?.maxStorageBufferBindingSize ?? 128 * 1024 * 1024;
  if (dstBytes > maxStorage) return false;
  for (const { buffer, indexCount } of runs) {
    if (indexCount === 0) continue;
    if (typeof buffer.usage !== 'number' || (buffer.usage & GPUBufferUsage.STORAGE) === 0 || buffer.size > maxStorage) return false;
  }
  return runs.length * paramStride(device) + pieces.words.byteLength < dstBytes;
}

function paramStride(device: GPUDevice): number {
  return Math.max(PARAM_BYTES, device.limits?.minUniformBufferOffsetAlignment ?? 256);
}

interface OrderPipeline { readonly layout: GPUBindGroupLayout; readonly pipeline: GPUComputePipeline }
const pipelines = new WeakMap<GPUDevice, OrderPipeline>();

function orderPipeline(device: GPUDevice): OrderPipeline {
  let state = pipelines.get(device);
  if (state) return state;
  const layout = device.createBindGroupLayout({
    label: 'index-order-bgl',
    entries: [
      { binding: 0, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'uniform', hasDynamicOffset: true, minBindingSize: PARAM_BYTES } },
      { binding: 1, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'read-only-storage' } },
      { binding: 2, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'storage' } },
      { binding: 3, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'read-only-storage' } },
    ],
  });
  const pipeline = device.createComputePipeline({
    label: 'index-order-pipeline',
    layout: device.createPipelineLayout({ bindGroupLayouts: [layout] }),
    compute: { module: device.createShaderModule({ label: 'index-order-wgsl', code: INDEX_ORDER_WGSL }), entryPoint: 'main' },
  });
  state = { layout, pipeline };
  pipelines.set(device, state);
  return state;
}

/**
 * Record the ordered assembly of `runs` into `dstBuffer` (`STORAGE`). The buffers
 * it allocates go to `transientBuffers`, to be destroyed after `queue.submit()`.
 */
export function encodeOrderedIndicesOnGpu(
  device: GPUDevice, encoder: GPUCommandEncoder, runs: readonly IndexRebaseRun[], pieces: OrderedPieces,
  dstBuffer: GPUBuffer, transientBuffers: GPUBuffer[],
): void {
  const { layout, pipeline } = orderPipeline(device), stride = paramStride(device);
  const params = new Uint32Array((runs.length * stride) / 4);
  let firstPiece = 0;
  const sizes = runs.map((run, r) => {
    const size = computeDispatch2D(run.indexCount);
    params.set([firstPiece, pieces.counts[r]!, run.indexCount, run.baseVertex, size.strideX], (r * stride) / 4);
    firstPiece += pieces.counts[r]!;
    return size;
  });
  const upload = (label: string, data: Uint32Array, usage: number): GPUBuffer => {
    const buffer = device.createBuffer({ label, size: data.byteLength, usage: usage | GPUBufferUsage.COPY_DST });
    transientBuffers.push(buffer);
    device.queue.writeBuffer(buffer, 0, data as Uint32Array<ArrayBuffer>);
    return buffer;
  };
  const paramBuffer = upload('index-order-params', params, GPUBufferUsage.UNIFORM);
  const pieceBuffer = upload('index-order-pieces', pieces.words, GPUBufferUsage.STORAGE);
  const pass = encoder.beginComputePass({ label: 'index-order-pass' });
  pass.setPipeline(pipeline);
  for (let r = 0; r < runs.length; r++) {
    if (runs[r]!.indexCount === 0) continue;
    pass.setBindGroup(0, device.createBindGroup({
      layout,
      entries: [
        { binding: 0, resource: { buffer: paramBuffer, offset: 0, size: PARAM_BYTES } },
        { binding: 1, resource: { buffer: runs[r]!.buffer } },
        { binding: 2, resource: { buffer: dstBuffer } },
        { binding: 3, resource: { buffer: pieceBuffer } },
      ],
    }), [r * stride]);
    pass.dispatchWorkgroups(sizes[r]!.wx, sizes[r]!.wy, 1);
  }
  pass.end();
}
