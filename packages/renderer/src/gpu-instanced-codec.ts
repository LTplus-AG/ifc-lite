/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * GPU-side compute expansion for instanced templates and occurrence records.
 *
 * Compresses CPU→GPU instanced uploads without changing the renderer's draw
 * buffer formats (28-byte slot-0 template VB, u32 IB, 88-byte slot-1 instance
 * buffer):
 *  - Template vertices upload at 16B/vertex (f32x3 pos + 16×2-bit oct normal)
 *    and expand on the GPU to 28B (with entityId = 0).
 *  - Template indices expand via the shared device u16 topology dictionary.
 *  - Occurrence records upload at 32B/occurrence (axis-aligned signed
 *    permutation code + translation + entityId + unorm16x4 RGBA + flags) when
 *    every upper 3×3 column is an exact `{0, ±1}` basis vector, or
 *    64B/occurrence (3×4 affine) otherwise, preserving every matrix float
 *    bit-for-bit.
 *  - An `InstancedUploadBatch` batches an entire shard's expansions into a
 *    single `GPUCommandEncoder` / `queue.submit()`.
 */

import { computeDispatch2D, hasGpuCompute, INSTANCED_EXPAND_WGSL, packOct16x2 } from './gpu-geometry-codec-shaders.js';
import { encodeExpandSingleIndexArray, releaseTopologyDict } from './gpu-topology-dict.js';

const INSTANCE_STRIDE_BYTES = 88;

interface InstancedCodecPipelines {
  readonly layout: GPUBindGroupLayout;
  readonly pipelineLayout: GPUPipelineLayout;
  readonly module: GPUShaderModule;
  tplVerts?: GPUComputePipeline;
  instPerm?: GPUComputePipeline;
  instAffine?: GPUComputePipeline;
}

const devicePipelines = new WeakMap<GPUDevice, InstancedCodecPipelines>();

function getPipelines(device: GPUDevice): InstancedCodecPipelines {
  let state = devicePipelines.get(device);
  if (state) return state;
  const module = device.createShaderModule({ label: 'instanced-expand-wgsl', code: INSTANCED_EXPAND_WGSL });
  const layout = device.createBindGroupLayout({
    label: 'instanced-expand-bgl',
    entries: [
      { binding: 0, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'uniform', minBindingSize: 16 } },
      { binding: 1, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'read-only-storage' } },
      { binding: 2, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'storage' } },
    ],
  });
  state = { layout, pipelineLayout: device.createPipelineLayout({ bindGroupLayouts: [layout] }), module };
  devicePipelines.set(device, state);
  return state;
}

/** Shared command encoder for batching all expansions within one `addInstancedShard`. */
export class InstancedUploadBatch {
  private encoder: GPUCommandEncoder | null = null;
  readonly transient: GPUBuffer[] = [];
  readonly retired: GPUBuffer[] = [];
  readonly onCommitted: Array<() => void> = [];
  readonly onSubmitFailed: Array<() => void> = [];
  readonly onGpuConfirmed: Array<() => void> = [];
  readonly onGpuRejected: Array<() => void> = [];
  private encoded = false;
  private scopesOpen = false;

  constructor(readonly device: GPUDevice) {
    if (typeof device.pushErrorScope === 'function' && typeof device.popErrorScope === 'function') {
      device.pushErrorScope('out-of-memory');
      try { device.pushErrorScope('validation'); this.scopesOpen = true; }
      catch (err) { void device.popErrorScope().catch(() => { /* swallow-ok: balance OOM scope */ }); throw err; }
    }
  }

  private popScopes(): Promise<GPUError | null> | null {
    if (!this.scopesOpen) return null;
    this.scopesOpen = false;
    const val = this.device.popErrorScope(), oom = this.device.popErrorScope();
    return Promise.all([val, oom]).then(([v, o]) => v ?? o);
  }

  getEncoder(): GPUCommandEncoder {
    this.encoded = true;
    return (this.encoder ??= this.device.createCommandEncoder({ label: 'instanced-shard-expand' }));
  }

  /** Submit all recorded expansions in one queue submit and verify GPU error scopes before freeing replaced backings. */
  finish(): void {
    try {
      if (this.encoder && this.encoded) this.device.queue.submit([this.encoder.finish()]);
    } catch (err) {
      void this.popScopes()?.catch(() => { /* swallow-ok: sync throw already rolled back */ });
      releaseTopologyDict(this.device);
      this.disposeStaging(false, true, null);
      throw err;
    }
    this.disposeStaging(true, true, this.popScopes());
  }

  /** Flush already-encoded templates/prefix copies before disposing staging on shard error. */
  abort(): void {
    let submitted = true;
    try {
      if (this.encoder && this.encoded) this.device.queue.submit([this.encoder.finish()]);
    } catch {
      // swallow-ok: original upload error is rethrown by caller; reset dict & restore live slots
      submitted = false;
      releaseTopologyDict(this.device);
    } finally {
      const scopes = this.popScopes();
      if (!submitted) void scopes?.catch(() => { /* swallow-ok: sync submit failure rolled back */ });
      this.disposeStaging(submitted, false, submitted ? scopes : null);
    }
  }

  private disposeStaging(submitted: boolean, rethrow: boolean, scopes: Promise<GPUError | null> | null): void {
    const transient = this.transient.splice(0), retired = this.retired.splice(0);
    const committed = this.onCommitted.splice(0), failed = this.onSubmitFailed.splice(0);
    const confirmed = this.onGpuConfirmed.splice(0), rejected = this.onGpuRejected.splice(0);
    this.encoder = null;
    this.encoded = false;
    for (const b of transient) b.destroy();
    for (const b of retired) b.destroy();
    let firstErr: unknown;
    let hasErr = false;
    const runAll = (fns: Array<() => void>, reverse = false): void => {
      for (let i = reverse ? fns.length - 1 : 0; reverse ? i >= 0 : i < fns.length; i += reverse ? -1 : 1) {
        try { fns[i]!(); } catch (err) { if (!hasErr) { firstErr = err; hasErr = true; } }
      }
    };
    if (submitted) {
      runAll(committed);
      if (scopes) {
        const rejectGpu = (): void => { releaseTopologyDict(this.device); runAll(rejected, true); };
        void scopes.then((gpuErr) => { if (gpuErr) rejectGpu(); else runAll(confirmed); }, rejectGpu);
      } else {
        runAll(confirmed);
      }
    } else {
      runAll(failed, true);
    }
    if (hasErr && rethrow) throw firstErr;
  }
}

function dispatchSimple(
  device: GPUDevice,
  encoder: GPUCommandEncoder,
  pipeline: GPUComputePipeline,
  layout: GPUBindGroupLayout,
  srcData: ArrayBuffer,
  srcLabel: string,
  dstBuffer: GPUBuffer,
  count: number,
  dstOffset: number,
  transient: GPUBuffer[],
): void {
  const { wx, wy, strideX } = computeDispatch2D(count);
  const paramBuf = device.createBuffer({ label: 'inst-expand-params', size: 16, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
  const srcBuf = device.createBuffer({ label: srcLabel, size: Math.max(16, srcData.byteLength), usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST });
  transient.push(paramBuf, srcBuf);
  device.queue.writeBuffer(paramBuf, 0, new Uint32Array([count, dstOffset, strideX, 0]));
  device.queue.writeBuffer(srcBuf, 0, srcData);

  const bg = device.createBindGroup({
    layout,
    entries: [
      { binding: 0, resource: { buffer: paramBuf } },
      { binding: 1, resource: { buffer: srcBuf } },
      { binding: 2, resource: { buffer: dstBuffer } },
    ],
  });
  const pass = encoder.beginComputePass({ label: srcLabel });
  pass.setPipeline(pipeline);
  pass.setBindGroup(0, bg);
  pass.dispatchWorkgroups(wx, wy, 1);
  pass.end();
}

/** Expand a template's positions+normals into a 28-byte GPU `VERTEX` buffer via 16B compact upload. */
export function createExpandedTemplateVertexBuffer(
  device: GPUDevice,
  positions: Float32Array,
  normals: Float32Array,
  batch?: InstancedUploadBatch,
): GPUBuffer | null {
  const vcount = Math.floor(positions.length / 3);
  if (!hasGpuCompute(device) || vcount === 0) return null;
  const maxStorage = device.limits?.maxStorageBufferBindingSize ?? 128 * 1024 * 1024;
  if (vcount * 28 > maxStorage) return null;

  const compact = new ArrayBuffer(vcount * 16);
  const cf = new Float32Array(compact), cu = new Uint32Array(compact);
  const hasN = normals.length >= vcount * 3;
  for (let i = 0; i < vcount; i++) {
    const s = i * 3, o = i * 4;
    cf[o] = positions[s]; cf[o + 1] = positions[s + 1]; cf[o + 2] = positions[s + 2];
    cu[o + 3] = hasN ? packOct16x2(normals[s], normals[s + 1], normals[s + 2]) : 0xffffffff;
  }

  const dst = device.createBuffer({
    label: 'inst-tpl-vb',
    size: Math.max(4, vcount * 28),
    usage: GPUBufferUsage.VERTEX | GPUBufferUsage.STORAGE,
  });
  const ownBatch = !batch;
  const active = batch ?? new InstancedUploadBatch(device);
  try {
    const pipes = getPipelines(device);
    const tplVerts = (pipes.tplVerts ??= device.createComputePipeline({ label: 'inst-tpl-verts-expand', layout: pipes.pipelineLayout, compute: { module: pipes.module, entryPoint: 'expand_tpl_verts' } }));
    dispatchSimple(device, active.getEncoder(), tplVerts, pipes.layout, compact, 'inst-tpl-16b', dst, vcount, 0, active.transient);
    if (ownBatch) active.finish();
    return dst;
  } catch (err) {
    if (batch) batch.retired.push(dst);
    else { dst.destroy(); active.abort(); }
    throw err;
  }
}

/** Expand a template's indices into a u32 GPU `INDEX` buffer via the shared u16 topology dictionary. */
export function createExpandedTemplateIndexBuffer(
  device: GPUDevice,
  indices: Uint32Array,
  batch?: InstancedUploadBatch,
): GPUBuffer | null {
  if (!hasGpuCompute(device) || indices.length === 0) return null;
  const maxStorage = device.limits?.maxStorageBufferBindingSize ?? 128 * 1024 * 1024;
  if (indices.length * 4 > maxStorage) return null;
  for (let i = 0; i < indices.length; i++) if (indices[i] > 65535) return null;
  const dst = device.createBuffer({
    label: 'inst-tpl-ib',
    size: Math.max(4, indices.length * 4),
    usage: GPUBufferUsage.INDEX | GPUBufferUsage.STORAGE,
  });
  const ownBatch = !batch;
  const active = batch ?? new InstancedUploadBatch(device);
  try {
    const ok = encodeExpandSingleIndexArray(device, active.getEncoder(), indices, dst, active.transient, active.retired, true);
    if (!ok) {
      dst.destroy();
      if (ownBatch) active.abort();
      return null;
    }
    if (ownBatch) active.finish();
    return dst;
  } catch (err) {
    if (batch) batch.retired.push(dst);
    else { dst.destroy(); active.abort(); }
    throw err;
  }
}

/** Encode an exact `{0, ±1}` basis column as 3 bits `(row | (neg << 2))`, or -1 if non-basis. */
function colAxisCode(a: number, b: number, c: number): number {
  if ((a === 1 || a === -1) && Object.is(b, 0) && Object.is(c, 0)) return a < 0 ? 4 : 0;
  if (Object.is(a, 0) && (b === 1 || b === -1) && Object.is(c, 0)) return b < 0 ? 5 : 1;
  if (Object.is(a, 0) && Object.is(b, 0) && (c === 1 || c === -1)) return c < 0 ? 6 : 2;
  return -1;
}

/** Encode an upper 3×3 column-major matrix as a 9-bit signed axis-permutation code, or -1 if not bit-exact. */
function tryMat3ToAxisPerm(
  m00: number, m10: number, m20: number,
  m01: number, m11: number, m21: number,
  m02: number, m12: number, m22: number,
): number {
  const c0 = colAxisCode(m00, m10, m20);
  if (c0 < 0) return -1;
  const c1 = colAxisCode(m01, m11, m21);
  if (c1 < 0) return -1;
  const c2 = colAxisCode(m02, m12, m22);
  if (c2 < 0) return -1;
  return c0 | (c1 << 3) | (c2 << 6);
}

function packUnorm16Pair(a: number, b: number): number {
  const ua = Math.round(a * 65535) & 0xffff;
  const ub = Math.round(b * 65535) & 0xffff;
  return (ua | (ub << 16)) >>> 0;
}

/**
 * Expand `count` 88-byte instance records from `srcRecords` into `dstBuffer` at
 * `dstInstanceOffset` via 32B axis-aligned or 64B affine compact upload
 * (both reproduce every matrix float bit-for-bit). Returns false if any record
 * cannot be represented or GPU compute is unavailable.
 */
export function encodeExpandInstanceRecords(
  device: GPUDevice,
  srcRecords: ArrayBuffer,
  count: number,
  dstBuffer: GPUBuffer,
  dstInstanceOffset: number,
  batch?: InstancedUploadBatch,
): boolean {
  if (!hasGpuCompute(device) || count <= 0) return false;
  const maxStorage = device.limits?.maxStorageBufferBindingSize ?? 128 * 1024 * 1024;
  if (dstBuffer.size > maxStorage || count * 64 > maxStorage) return false;

  const sf = new Float32Array(srcRecords, 0, count * 22);
  const su = new Uint32Array(srcRecords, 0, count * 22);

  // Verify affine row-3 `[0,0,0,1]` and `[0,1]` RGBA across all occurrences; also test exact axis permutation.
  let allPerm = true;
  const perms = new Uint32Array(count);
  for (let i = 0; i < count; i++) {
    const o = i * 22;
    if (!Object.is(sf[o + 3], 0) || !Object.is(sf[o + 7], 0) || !Object.is(sf[o + 11], 0) || sf[o + 15] !== 1) return false;
    const r = sf[o + 17], g = sf[o + 18], b = sf[o + 19], a = sf[o + 20];
    if (!(r >= 0 && r <= 1 && g >= 0 && g <= 1 && b >= 0 && b <= 1 && a >= 0 && a <= 1)) return false;
    const ua = Math.round(a * 65535);
    if ((a > 0 && ua === 0) || (a < 1 && ua === 65535)) return false;
    if (allPerm) {
      const p = tryMat3ToAxisPerm(sf[o], sf[o + 1], sf[o + 2], sf[o + 4], sf[o + 5], sf[o + 6], sf[o + 8], sf[o + 9], sf[o + 10]);
      if (p >= 0) perms[i] = p;
      else allPerm = false;
    }
  }

  const compact = new ArrayBuffer(count * (allPerm ? 32 : 64));
  const cf = new Float32Array(compact), cu = new Uint32Array(compact);
  if (allPerm) {
    for (let i = 0; i < count; i++) {
      const o = i * 22, c = i * 8;
      cu[c] = perms[i];
      cf[c + 1] = sf[o + 12]; cf[c + 2] = sf[o + 13]; cf[c + 3] = sf[o + 14];
      cu[c + 4] = su[o + 16];
      cu[c + 5] = packUnorm16Pair(sf[o + 17], sf[o + 18]);
      cu[c + 6] = packUnorm16Pair(sf[o + 19], sf[o + 20]);
      cu[c + 7] = su[o + 21];
    }
  } else {
    for (let i = 0; i < count; i++) {
      const o = i * 22, c = i * 16;
      cf[c] = sf[o]; cf[c + 1] = sf[o + 1]; cf[c + 2] = sf[o + 2];
      cf[c + 3] = sf[o + 4]; cf[c + 4] = sf[o + 5]; cf[c + 5] = sf[o + 6];
      cf[c + 6] = sf[o + 8]; cf[c + 7] = sf[o + 9]; cf[c + 8] = sf[o + 10];
      cf[c + 9] = sf[o + 12]; cf[c + 10] = sf[o + 13]; cf[c + 11] = sf[o + 14];
      cu[c + 12] = su[o + 16];
      cu[c + 13] = packUnorm16Pair(sf[o + 17], sf[o + 18]);
      cu[c + 14] = packUnorm16Pair(sf[o + 19], sf[o + 20]);
      cu[c + 15] = su[o + 21];
    }
  }

  const ownBatch = !batch;
  const active = batch ?? new InstancedUploadBatch(device);
  try {
    const pipes = getPipelines(device);
    const pipe = allPerm
      ? (pipes.instPerm ??= device.createComputePipeline({ label: 'inst-perm-expand', layout: pipes.pipelineLayout, compute: { module: pipes.module, entryPoint: 'expand_inst_perm' } }))
      : (pipes.instAffine ??= device.createComputePipeline({ label: 'inst-affine-expand', layout: pipes.pipelineLayout, compute: { module: pipes.module, entryPoint: 'expand_inst_affine' } }));
    dispatchSimple(
      device, active.getEncoder(),
      pipe, pipes.layout,
      compact, allPerm ? 'inst-rec-32b' : 'inst-rec-64b',
      dstBuffer, count, dstInstanceOffset, active.transient,
    );
    if (ownBatch) active.finish();
    return true;
  } catch (err) {
    if (ownBatch) active.abort();
    throw err;
  }
}

/** Check whether every occurrence's f64 canonical anchor matches `instanceBuffer` col3 bit-for-bit. */
export function canonicalAnchorsMatchInstanceCol3(
  instanceBuffer: ArrayBuffer,
  canonicalAnchors: Float64Array,
  count: number,
): boolean {
  const sf = new Float32Array(instanceBuffer, 0, count * (INSTANCE_STRIDE_BYTES / 4));
  for (let i = 0; i < count; i++) {
    const o = i * 22 + 12, a = i * 3;
    if (canonicalAnchors[a] !== sf[o] || canonicalAnchors[a + 1] !== sf[o + 1] || canonicalAnchors[a + 2] !== sf[o + 2]) {
      return false;
    }
  }
  return true;
}
