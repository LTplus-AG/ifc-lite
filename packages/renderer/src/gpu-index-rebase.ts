/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * GPU-side index concatenation and vertex-base rebasing for `StreamAssembly`.
 *
 * Copies zero-base fragment runs directly with `copyBufferToBuffer` and
 * rebases subsequent runs via a tiny compute pass, avoiding CPU re-upload of
 * streaming fragment indices during finalize.
 */

const WORKGROUP_SIZE = 64;
const MAX_WORKGROUPS_X = 65535;

const INDEX_REBASE_WGSL = /* wgsl */ `
struct Params {
  dstOffset: u32,
  count: u32,
  baseVertex: u32,
  strideX: u32,
}
@group(0) @binding(0) var<uniform> params: Params;
@group(0) @binding(1) var<storage, read> src: array<u32>;
@group(0) @binding(2) var<storage, read_write> dst: array<u32>;

@compute @workgroup_size(64)
fn main(@builtin(global_invocation_id) gid: vec3<u32>) {
  let i = gid.y * params.strideX + gid.x;
  if (i < params.count) {
    dst[params.dstOffset + i] = src[i] + params.baseVertex;
  }
}
`;

export interface IndexRebaseRun {
  readonly buffer: GPUBuffer;
  readonly indexCount: number;
  readonly dstOffset: number;
  readonly baseVertex: number;
}

interface RebasePipelineState {
  readonly layout: GPUBindGroupLayout;
  readonly pipeline: GPUComputePipeline;
}

const devicePipelines = new WeakMap<GPUDevice, RebasePipelineState>();

/** True when `device` exposes the WebGPU compute API needed for GPU index rebasing. */
export function canUseGpuCompute(device: GPUDevice): boolean {
  return (
    typeof device.createComputePipeline === 'function' &&
    typeof device.createShaderModule === 'function' &&
    typeof device.createCommandEncoder === 'function' &&
    typeof device.createBindGroup === 'function' &&
    typeof device.createBindGroupLayout === 'function' &&
    typeof device.createPipelineLayout === 'function'
  );
}

function getRebasePipeline(device: GPUDevice): RebasePipelineState {
  let state = devicePipelines.get(device);
  if (state) return state;
  const layout = device.createBindGroupLayout({
    label: 'index-rebase-bgl',
    entries: [
      { binding: 0, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'uniform', hasDynamicOffset: true, minBindingSize: 16 } },
      { binding: 1, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'read-only-storage' } },
      { binding: 2, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'storage' } },
    ],
  });
  const pipeline = device.createComputePipeline({
    label: 'index-rebase-pipeline',
    layout: device.createPipelineLayout({ bindGroupLayouts: [layout] }),
    compute: {
      module: device.createShaderModule({ label: 'index-rebase-wgsl', code: INDEX_REBASE_WGSL }),
      entryPoint: 'main',
    },
  });
  state = { layout, pipeline };
  devicePipelines.set(device, state);
  return state;
}

/** Whether every run's source buffer can be assembled into `dstBytes` on `device`. */
export function canAssembleIndicesOnGpu(
  device: GPUDevice,
  runs: readonly IndexRebaseRun[],
  dstBytes: number,
): boolean {
  if (runs.length === 0 || dstBytes === 0) return false;
  const maxStorage = device.limits?.maxStorageBufferBindingSize ?? 128 * 1024 * 1024;
  let needsCompute = false;
  for (const run of runs) {
    if (run.indexCount === 0) continue;
    const usage = run.buffer.usage;
    if (typeof usage !== 'number') return false;
    if (run.baseVertex === 0) {
      if ((usage & GPUBufferUsage.COPY_SRC) === 0) return false;
    } else {
      needsCompute = true;
      if ((usage & GPUBufferUsage.STORAGE) === 0) return false;
      if (run.buffer.size > maxStorage) return false;
    }
  }
  if (needsCompute) {
    if (!canUseGpuCompute(device) || dstBytes > maxStorage) return false;
  }
  return true;
}

/**
 * Record GPU copy / compute-rebase commands into `encoder` to populate
 * `dstBuffer` (which must carry `COPY_DST` and, when any run has `baseVertex > 0`,
 * `STORAGE`). Any transient uniform buffer allocated for compute params is pushed
 * to `transientBuffers` so the caller destroys it right after `queue.submit()`.
 */
export function encodeAssembleIndicesOnGpu(
  device: GPUDevice,
  encoder: GPUCommandEncoder,
  runs: readonly IndexRebaseRun[],
  dstBuffer: GPUBuffer,
  transientBuffers: GPUBuffer[],
): void {
  const rebased: IndexRebaseRun[] = [];
  for (const run of runs) {
    if (run.indexCount === 0) continue;
    if (run.baseVertex === 0) {
      encoder.copyBufferToBuffer(run.buffer, 0, dstBuffer, run.dstOffset * 4, run.indexCount * 4);
    } else {
      rebased.push(run);
    }
  }
  if (rebased.length === 0) return;

  const { layout, pipeline } = getRebasePipeline(device);
  const align = Math.max(16, device.limits?.minUniformBufferOffsetAlignment ?? 256);
  const paramBuf = device.createBuffer({
    label: 'index-rebase-params',
    size: rebased.length * align,
    usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
  });
  transientBuffers.push(paramBuf);

  const paramWords = new Uint32Array((rebased.length * align) / 4);
  const dispatches: Array<{ wx: number; wy: number; offset: number; run: IndexRebaseRun }> = [];
  for (let r = 0; r < rebased.length; r++) {
    const run = rebased[r];
    const workgroups = Math.ceil(run.indexCount / WORKGROUP_SIZE);
    const wx = Math.min(MAX_WORKGROUPS_X, workgroups);
    const wy = Math.ceil(workgroups / MAX_WORKGROUPS_X);
    const byteOff = r * align;
    const wordOff = byteOff / 4;
    paramWords[wordOff] = run.dstOffset;
    paramWords[wordOff + 1] = run.indexCount;
    paramWords[wordOff + 2] = run.baseVertex;
    paramWords[wordOff + 3] = wx * WORKGROUP_SIZE;
    dispatches.push({ wx, wy, offset: byteOff, run });
  }
  device.queue.writeBuffer(paramBuf, 0, paramWords);

  const pass = encoder.beginComputePass({ label: 'index-rebase-pass' });
  pass.setPipeline(pipeline);
  for (const d of dispatches) {
    const bg = device.createBindGroup({
      layout,
      entries: [
        { binding: 0, resource: { buffer: paramBuf, offset: 0, size: 16 } },
        { binding: 1, resource: { buffer: d.run.buffer } },
        { binding: 2, resource: { buffer: dstBuffer } },
      ],
    });
    pass.setBindGroup(0, bg, [d.offset]);
    pass.dispatchWorkgroups(d.wx, d.wy, 1);
  }
  pass.end();
}
