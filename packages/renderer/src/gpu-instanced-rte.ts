/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * GPU-side compute kernel for camera-relative instanced RTE deltas (vertex slot 2).
 *
 * Replaces per-camera-move CPU repacking and `writeBuffer` uploads of every
 * visible instanced template (~311 KiB per frame on Snowdon, ~4.6 MiB over an
 * orbit) with ONE 32-byte camera uniform write + one compute submission across
 * all dirty templates. Each template caches its static 16-byte params buffer,
 * anchor source, and bind group once, so subsequent camera moves allocate zero
 * buffers/bind groups and upload only 32 bytes total. Uses full Shewchuk/Dekker
 * double-float subtraction fenced by a runtime `1.0` multiplier (mirroring
 * `gpu-instance-cull.ts`) so 5,000 km georeferenced models stay sub-millimetre.
 */

import { computeDispatch2D, hasGpuCompute } from './gpu-geometry-codec-shaders.js';
import type { WorldPoint } from './relative-to-eye.js';
import type { InstanceRun, InstancedRteDeltaStream, InstancedRteTemplate } from './instanced-rte.js';

const INSTANCED_RTE_WGSL = /* wgsl */ `
struct CameraUniform {
  eyeHi: vec4<f32>, // xyz = fround(camera), w = 1.0 (runtime reassociation fence)
  eyeLo: vec4<f32>, // xyz = fround(camera - eyeHi), w = 0.0
}
struct TplParams {
  count: u32,
  strideWords: u32, // 22 = instanceBuffer col3 (no lo), 3 = packed hi-only, 6 = packed hi+lo
  offsetWords: u32, // 12 = instanceBuffer col3, 0 = packed anchor buffer
  strideX: u32,
}
@group(0) @binding(0) var<uniform> cam: CameraUniform;
@group(0) @binding(1) var<uniform> tpl: TplParams;
@group(0) @binding(2) var<storage, read> anchors: array<u32>;
@group(0) @binding(3) var<storage, read_write> outDeltas: array<vec4<f32>>;

fn twoSum(a0: vec3<f32>, b0: vec3<f32>, k: f32) -> array<vec3<f32>, 2> {
  let a = a0 * k;
  let b = b0 * k;
  let s = (a + b) * k;
  let bb = (s - a) * k;
  let av = (s - bb) * k;
  let e = ((a - av) * k) + ((b - bb) * k);
  return array<vec3<f32>, 2>(s, e);
}

fn dfSub(aHi: vec3<f32>, aLo: vec3<f32>, bHi: vec3<f32>, bLo: vec3<f32>, k: f32) -> array<vec3<f32>, 2> {
  let s = twoSum(aHi, -bHi, k);
  let t = twoSum(aLo, -bLo, k);
  let c = (s[1] + t[0]) * k;
  let v = twoSum(s[0], c, k);
  let w = (t[1] + v[1]) * k;
  return twoSum(v[0], w, k);
}

@compute @workgroup_size(64)
fn main(@builtin(global_invocation_id) gid: vec3<u32>) {
  let i = gid.y * tpl.strideX + gid.x;
  if (i >= tpl.count) { return; }
  let base = i * tpl.strideWords + tpl.offsetWords;
  let aHi = vec3<f32>(
    bitcast<f32>(anchors[base]),
    bitcast<f32>(anchors[base + 1u]),
    bitcast<f32>(anchors[base + 2u]),
  );
  var aLo = vec3<f32>(0.0, 0.0, 0.0);
  if (tpl.strideWords == 6u) {
    aLo = vec3<f32>(
      bitcast<f32>(anchors[base + 3u]),
      bitcast<f32>(anchors[base + 4u]),
      bitcast<f32>(anchors[base + 5u]),
    );
  }
  let res = dfSub(aHi, aLo, cam.eyeHi.xyz, cam.eyeLo.xyz, cam.eyeHi.w);
  outDeltas[i * 2u] = vec4<f32>(res[0], 0.0);
  outDeltas[i * 2u + 1u] = vec4<f32>(res[1], 0.0);
}
`;

/** Static GPU anchor source + cached bind group attached to an `InstancedRteDeltaStream`. */
export interface GpuRteStreamCache {
  readonly device: GPUDevice;
  readonly anchorBuffer: GPUBuffer;
  readonly ownsAnchorBuffer: boolean;
  readonly paramBuffer: GPUBuffer;
  readonly bindGroup: GPUBindGroup;
  readonly capacity: number;
  readonly strideWords: 3 | 6 | 22;
  count: number;
  wx: number;
  wy: number;
}

interface RteComputeState {
  readonly layout: GPUBindGroupLayout;
  readonly pipeline: GPUComputePipeline;
  readonly cameraBuffer: GPUBuffer;
  readonly cameraScratch: Float32Array;
}

const deviceRteStates = new WeakMap<GPUDevice, RteComputeState>();

function getRteComputeState(device: GPUDevice): RteComputeState {
  let state = deviceRteStates.get(device);
  if (state) return state;
  const layout = device.createBindGroupLayout({
    label: 'inst-rte-compute-bgl',
    entries: [
      { binding: 0, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'uniform', minBindingSize: 32 } },
      { binding: 1, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'uniform', minBindingSize: 16 } },
      { binding: 2, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'read-only-storage' } },
      { binding: 3, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'storage' } },
    ],
  });
  const pipeline = device.createComputePipeline({
    label: 'inst-rte-compute-pipeline',
    layout: device.createPipelineLayout({ bindGroupLayouts: [layout] }),
    compute: {
      module: device.createShaderModule({ label: 'inst-rte-compute-wgsl', code: INSTANCED_RTE_WGSL }),
      entryPoint: 'main',
    },
  });
  const cameraBuffer = device.createBuffer({
    label: 'inst-rte-camera-uniform',
    size: 32,
    usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
  });
  state = { layout, pipeline, cameraBuffer, cameraScratch: new Float32Array(8) };
  deviceRteStates.set(device, state);
  return state;
}

/** True when `device` and `dstBuffer` support GPU-side RTE delta computation. */
function canComputeRteDeltasOnGpu(device: GPUDevice, dstBuffer: GPUBuffer): boolean {
  if (!hasGpuCompute(device)) return false;
  const usage = dstBuffer.usage;
  if (typeof usage !== 'number' || (usage & GPUBufferUsage.STORAGE) === 0) return false;
  const maxStorage = device.limits?.maxStorageBufferBindingSize ?? 128 * 1024 * 1024;
  return dstBuffer.size <= maxStorage;
}

/** Destroy any GPU resources owned by a cached per-template RTE compute state. */
export function destroyGpuRteStreamCache(cache: GpuRteStreamCache | undefined): void {
  if (!cache) return;
  cache.paramBuffer.destroy();
  if (cache.ownsAnchorBuffer) cache.anchorBuffer.destroy();
}

/**
 * Build and cache static GPU resources for one template's RTE delta stream.
 * Reuses `sourceInstanceBuffer` (0 bytes uploaded!) when `sourceMatchesAnchors`
 * is true and the buffer carries `STORAGE`; otherwise uploads static packed
 * anchors (12B/occ when exact f32, or 24B/occ split hi+lo for georeferenced models).
 */
function createGpuRteStreamCache(
  device: GPUDevice,
  canonicalAnchors: Float64Array,
  count: number,
  dstBuffer: GPUBuffer,
  sourceInstanceBuffer?: GPUBuffer,
  sourceMatchesAnchors?: boolean,
  capacity = count,
): GpuRteStreamCache | null {
  if (count <= 0 || !canComputeRteDeltasOnGpu(device, dstBuffer)) return null;
  const maxStorage = device.limits?.maxStorageBufferBindingSize ?? 128 * 1024 * 1024;
  const state = getRteComputeState(device);
  const allocCapacity = Math.max(count, capacity);
  const growable = allocCapacity > count;

  let anchorBuffer: GPUBuffer;
  let ownsAnchorBuffer = false;
  let strideWords: 3 | 6 | 22;
  let offsetWords: 0 | 12;

  const canReuseInstance =
    !growable &&
    sourceMatchesAnchors === true &&
    sourceInstanceBuffer !== undefined &&
    typeof sourceInstanceBuffer.usage === 'number' &&
    (sourceInstanceBuffer.usage & GPUBufferUsage.STORAGE) !== 0 &&
    sourceInstanceBuffer.size <= maxStorage &&
    sourceInstanceBuffer.size >= count * 88;

  if (canReuseInstance) {
    anchorBuffer = sourceInstanceBuffer;
    strideWords = 22;
    offsetWords = 12;
  } else {
    let hasLo = growable;
    if (!hasLo) {
      for (let i = 0; i < count * 3; i++) {
        const v = canonicalAnchors[i];
        if (Math.fround(v) !== v) { hasLo = true; break; }
      }
    }
    strideWords = hasLo ? 6 : 3;
    offsetWords = 0;
    const allocBytes = allocCapacity * strideWords * 4;
    if (allocBytes > maxStorage) return null;
    const data = new Float32Array(count * strideWords);
    if (hasLo) {
      for (let i = 0; i < count; i++) {
        const a = i * 3, o = i * 6;
        const hx = Math.fround(canonicalAnchors[a]), hy = Math.fround(canonicalAnchors[a + 1]), hz = Math.fround(canonicalAnchors[a + 2]);
        data[o] = hx; data[o + 1] = hy; data[o + 2] = hz;
        data[o + 3] = Math.fround(canonicalAnchors[a] - hx);
        data[o + 4] = Math.fround(canonicalAnchors[a + 1] - hy);
        data[o + 5] = Math.fround(canonicalAnchors[a + 2] - hz);
      }
    } else {
      for (let i = 0; i < count * 3; i++) data[i] = canonicalAnchors[i];
    }
    anchorBuffer = device.createBuffer({
      label: hasLo ? 'inst-rte-anchors-24b' : 'inst-rte-anchors-12b',
      size: Math.max(16, allocBytes),
      usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST,
    });
    ownsAnchorBuffer = true;
    try { device.queue.writeBuffer(anchorBuffer, 0, data); } catch (err) { anchorBuffer.destroy(); throw err; }
  }

  const { wx, wy, strideX } = computeDispatch2D(count);
  let paramBuffer: GPUBuffer | null = null;
  try {
    paramBuffer = device.createBuffer({ label: 'inst-rte-tpl-param', size: 16, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
    device.queue.writeBuffer(paramBuffer, 0, new Uint32Array([count, strideWords, offsetWords, strideX]));
    const bindGroup = device.createBindGroup({
      layout: state.layout,
      entries: [
        { binding: 0, resource: { buffer: state.cameraBuffer } },
        { binding: 1, resource: { buffer: paramBuffer } },
        { binding: 2, resource: { buffer: anchorBuffer } },
        { binding: 3, resource: { buffer: dstBuffer } },
      ],
    });
    return { device, anchorBuffer, ownsAnchorBuffer, paramBuffer, bindGroup, capacity: allocCapacity, strideWords, count, wx, wy };
  } catch (err) {
    paramBuffer?.destroy();
    if (ownsAnchorBuffer) anchorBuffer.destroy();
    throw err;
  }
}

/** Append `[first, first + appended)` anchors into a capacity-sized GPU cache in O(appended). */
function extendGpuRteStreamCache(
  device: GPUDevice,
  cache: GpuRteStreamCache,
  canonicalAnchors: Float64Array,
  first: number,
  appended: number,
): boolean {
  const nextCount = first + appended;
  if (appended <= 0 || first !== cache.count || cache.device !== device || !cache.ownsAnchorBuffer || cache.strideWords !== 6 || nextCount > cache.capacity) {
    return false;
  }
  const tail = new Float32Array(appended * 6);
  for (let i = 0; i < appended; i++) {
    const a = (first + i) * 3, o = i * 6;
    const hx = Math.fround(canonicalAnchors[a]);
    const hy = Math.fround(canonicalAnchors[a + 1]);
    const hz = Math.fround(canonicalAnchors[a + 2]);
    tail[o] = hx; tail[o + 1] = hy; tail[o + 2] = hz;
    tail[o + 3] = Math.fround(canonicalAnchors[a] - hx);
    tail[o + 4] = Math.fround(canonicalAnchors[a + 1] - hy);
    tail[o + 5] = Math.fround(canonicalAnchors[a + 2] - hz);
  }
  device.queue.writeBuffer(cache.anchorBuffer, first * 24, tail);
  const { wx, wy, strideX } = computeDispatch2D(nextCount);
  cache.count = nextCount;
  cache.wx = wx;
  cache.wy = wy;
  device.queue.writeBuffer(cache.paramBuffer, 0, new Uint32Array([nextCount, 6, 0, strideX]));
  return true;
}

/**
 * Compute camera-relative RTE deltas on the GPU for all dirty `caches` in ONE
 * command encoder submission and ONE 32-byte camera uniform write.
 */
function dispatchGpuRteDeltas(
  device: GPUDevice,
  camera: WorldPoint,
  caches: readonly GpuRteStreamCache[],
): void {
  if (caches.length === 0) return;
  const state = getRteComputeState(device);
  const [cx, cy, cz] = camera;
  const ex = Math.fround(cx), ey = Math.fround(cy), ez = Math.fround(cz);
  const cs = state.cameraScratch;
  cs[0] = ex; cs[1] = ey; cs[2] = ez; cs[3] = 1.0; // runtime 1.0 fence
  cs[4] = Math.fround(cx - ex); cs[5] = Math.fround(cy - ey); cs[6] = Math.fround(cz - ez); cs[7] = 0;
  device.queue.writeBuffer(state.cameraBuffer, 0, cs);

  const encoder = device.createCommandEncoder({ label: 'inst-rte-deltas-compute' });
  const pass = encoder.beginComputePass({ label: 'inst-rte-deltas-pass' });
  pass.setPipeline(state.pipeline);
  for (let i = 0; i < caches.length; i++) {
    const c = caches[i];
    pass.setBindGroup(0, c.bindGroup);
    pass.dispatchWorkgroups(c.wx, c.wy, 1);
  }
  pass.end();
  device.queue.submit([encoder.finish()]);
}

const INSTANCED_RTE_STRIDE = 32;
const MAX_SOURCE_ABS = 1e9;
const MAX_EYE_REL = 1e6;
const failedRteStreams = new WeakSet<InstancedRteDeltaStream>();
/** Streams that failed inside a multi-template batch and probe solo once to isolate the offender. */
const isolatedRteStreams = new WeakSet<InstancedRteDeltaStream>();

function collectDrawableRunsOnly(
  anchors: Float64Array, count: number, camera: WorldPoint, checkAxis: (v: number) => void,
): InstanceRun[] {
  const [cx, cy, cz] = camera;
  if (count === 0) return [];
  checkAxis(cx); checkAxis(cy); checkAxis(cz);
  const runs: InstanceRun[] = [];
  let start = -1;
  for (let i = 0; i < count; i++) {
    const s = i * 3, ax = anchors[s]!, ay = anchors[s + 1]!, az = anchors[s + 2]!;
    const ok = Math.abs(ax) <= MAX_SOURCE_ABS && Math.abs(ay) <= MAX_SOURCE_ABS
      && Math.abs(az) <= MAX_SOURCE_ABS && Math.abs(ax - cx) <= MAX_EYE_REL
      && Math.abs(ay - cy) <= MAX_EYE_REL && Math.abs(az - cz) <= MAX_EYE_REL;
    if (ok) { if (start < 0) start = i; } else if (start >= 0) { runs.push({ first: start, count: i - start }); start = -1; }
  }
  if (start >= 0) runs.push({ first: start, count: count - start });
  return runs;
}

/** Upload dirty RTE streams via GPU compute, falling back per template via `cpuFallback` when ineligible. */
export function uploadInstancedRteDeltasGpu(
  device: GPUDevice,
  templates: readonly InstancedRteTemplate[],
  camera: WorldPoint,
  checkAxis: (v: number) => void,
  cpuFallback: (template: InstancedRteTemplate) => readonly InstanceRun[],
): (readonly InstanceRun[])[] {
  const batched: Array<{ stream: InstancedRteDeltaStream; runs: readonly InstanceRun[]; cache: GpuRteStreamCache }> = [];
  const isolated: Array<{ stream: InstancedRteDeltaStream; runs: readonly InstanceRun[]; cache: GpuRteStreamCache }> = [];
  const results = templates.map((template) => {
    if (template.canonicalAnchors.length !== template.instanceCount * 3) {
      throw new RangeError('Instanced RTE anchors do not match the instance-buffer record count.');
    }
    const stream = template.rteDeltas, cam = stream.camera;
    if (cam !== null && cam[0] === camera[0] && cam[1] === camera[1] && cam[2] === camera[2]) return stream.runs;
    if (template.instanceCount > 0 && !failedRteStreams.has(stream) && canComputeRteDeltasOnGpu(device, stream.buffer)) {
      const runs = collectDrawableRunsOnly(template.canonicalAnchors, template.instanceCount, camera, checkAxis);
      if (runs.length === 0) { stream.camera = [camera[0], camera[1], camera[2]]; stream.runs = runs; return runs; }
      let cache = stream.gpu;
      if (!cache || cache.device !== device || cache.count !== template.instanceCount) {
        destroyGpuRteStreamCache(cache);
        const cap = Math.max(template.instanceCount, Math.floor(stream.buffer.size / INSTANCED_RTE_STRIDE));
        cache = createGpuRteStreamCache(device, template.canonicalAnchors, template.instanceCount, stream.buffer,
          stream.srcBuf, Boolean(stream.srcBuf), cap) ?? undefined;
        stream.gpu = cache;
      }
      if (cache) {
        const entry = { stream, runs, cache };
        if (isolatedRteStreams.has(stream)) isolated.push(entry); else batched.push(entry);
        return runs;
      }
    }
    return cpuFallback(template);
  });
  const submitGroup = (group: typeof batched): void => {
    const scoped = typeof device.pushErrorScope === 'function' && typeof device.popErrorScope === 'function';
    if (scoped) device.pushErrorScope('validation');
    let submitted = false;
    try { dispatchGpuRteDeltas(device, camera, group.map((c) => c.cache)); submitted = true; } finally {
      if (scoped) {
        const solo = group.length === 1;
        const fail = () => { for (const { stream, cache } of group) if (stream.gpu === cache) { destroyGpuRteStreamCache(cache); stream.gpu = undefined; stream.camera = null; if (solo) { isolatedRteStreams.delete(stream); failedRteStreams.add(stream); } else isolatedRteStreams.add(stream); } };
        void device.popErrorScope().then((err) => {
          if (err) fail();
          else if (submitted && solo && group[0]!.stream.gpu === group[0]!.cache) isolatedRteStreams.delete(group[0]!.stream);
        }, fail);
      }
    }
    if (submitted) for (const { stream, runs } of group) { stream.camera = [camera[0], camera[1], camera[2]]; stream.runs = runs; }
  };
  if (batched.length > 0) submitGroup(batched);
  for (const item of isolated) submitGroup([item]);
  return results;
}

/** Extend a GPU-cached RTE delta stream in O(appended), or invalidate when full/ineligible. */
export function extendInstancedRteDeltasGpu(
  device: GPUDevice, stream: InstancedRteDeltaStream, anchors: Float64Array, first: number, count: number,
): boolean {
  if (failedRteStreams.has(stream) || (!stream.gpu && !canComputeRteDeltasOnGpu(device, stream.buffer))) return false;
  if (stream.gpu && extendGpuRteStreamCache(device, stream.gpu, anchors, first, count)) { stream.camera = null; return true; }
  destroyGpuRteStreamCache(stream.gpu);
  stream.gpu = stream.srcBuf = undefined;
  stream.camera = null;
  return true;
}
