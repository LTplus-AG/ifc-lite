/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Camera-relative instance deltas shared by colour, pick, shadow and the
 * selection mask.
 *
 * Each instanced template owns an {@link InstancedRteDeltaStream}: a vertex
 * buffer (slot 2 of `INSTANCED_VERTEX_BUFFERS`) holding one split
 * `(drawable - camera)` high/low vec4 pair per occurrence, packed on the CPU
 * in f64 from `canonicalAnchors`. It is kept apart from the static instance
 * record so a camera move rewrites it with ONE `writeBuffer` per template
 * rather than one 32-byte write per occurrence per pass, which on a model
 * with ~45K instanced occurrences was tens of thousands of queue writes per
 * frame and most of the submit latency (#6393).
 *
 * QUEUE ORDERING. `writeBuffer` is ordered before the next `queue.submit`,
 * not before the individual pass that reads it, so a stream holds exactly one
 * camera's deltas per submission. Every pass that shares a submission must
 * therefore use the same camera: the colour pass, the shadow depth pre-pass
 * and the selection mask are all encoded into the frame's one encoder with
 * `relativeToEyeFrame.getCameraWorld()`, and the picker records and submits
 * its own encoder. The per-stream camera cache is what turns those three
 * same-frame calls into one upload; two different cameras inside ONE
 * submission would make the earlier pass read the later camera's deltas.
 */

import { MAX_RTE_EYE_RELATIVE_METRES, MAX_RTE_SOURCE_ABS_METRES, splitFloat64ForRte, type WorldPoint } from './relative-to-eye.js';
import { canUseGpuCompute, getGpuCodecRuntime, type GpuRteStreamCache } from './gpu-codec-loader.js';

/** Bytes per occurrence in a delta stream: high vec4 + low vec4. */
export const INSTANCED_RTE_DELTA_STRIDE_BYTES = 32;
const DELTA_FLOATS = INSTANCED_RTE_DELTA_STRIDE_BYTES / 4;

/** A contiguous `[first, first + count)` instance range, drawn via `firstInstance`. */
export interface InstanceRun {
  readonly first: number;
  readonly count: number;
}

/** One template's GPU delta stream plus the camera it currently holds. */
export interface InstancedRteDeltaStream {
  /** VERTEX | COPY_DST (| STORAGE on GPU-compute devices), `instanceCount * 32` bytes, bound at vertex slot 2. */
  readonly buffer: GPUBuffer;
  /** CPU staging, 8 floats per occurrence at `instance * 8` (allocated lazily on GPU-compute devices). */
  scratch: Float32Array;
  /** Camera whose deltas `buffer` holds, or null when it must be rewritten. */
  camera: WorldPoint | null;
  /** Drawable runs for `camera` (out-of-envelope occurrences excluded). */
  runs: readonly InstanceRun[];
  /** Cached static GPU resources for compute-based delta generation. */
  gpuCache?: GpuRteStreamCache;
  /** Optional static `instanceBuffer` whose col3 matches `canonicalAnchors` bit-for-bit. */
  sourceInstanceBuffer?: GPUBuffer;
  sourceMatchesAnchors?: boolean;
}

export interface InstancedRteTemplate {
  instanceCount: number;
  /** Canonical f64 Y-up drawable origins, xyz for each instance. */
  canonicalAnchors: Float64Array;
  rteDeltas: InstancedRteDeltaStream;
}

/** Allocate a template's delta stream; it holds no camera until first uploaded. */
export function createInstancedRteDeltaStream(
  device: GPUDevice,
  instanceCount: number,
  sourceInstanceBuffer?: GPUBuffer,
  sourceMatchesAnchors?: boolean,
): InstancedRteDeltaStream {
  const gpu = canUseGpuCompute(device);
  const buffer = device.createBuffer({
    label: 'instanced-rte-deltas',
    size: Math.max(1, instanceCount) * INSTANCED_RTE_DELTA_STRIDE_BYTES,
    usage: GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST | (gpu ? GPUBufferUsage.STORAGE : 0),
  });
  return {
    buffer,
    scratch: gpu ? new Float32Array(0) : new Float32Array(instanceCount * DELTA_FLOATS),
    camera: null,
    runs: [],
    ...(sourceInstanceBuffer ? { sourceInstanceBuffer, sourceMatchesAnchors } : {}),
  };
}

/** Release the GPU delta buffer and any cached GPU compute anchor/param buffers. */
export function destroyInstancedRteDeltaStream(stream: InstancedRteDeltaStream): void {
  getGpuCodecRuntime()?.destroyGpuRteStreamCache(stream.gpuCache);
  stream.gpuCache = undefined;
  stream.buffer.destroy();
}

/** Force the next upload to repack every occurrence (its canonical anchors changed). */
export function invalidateInstancedRteDeltas(stream: InstancedRteDeltaStream): void {
  getGpuCodecRuntime()?.destroyGpuRteStreamCache(stream.gpuCache);
  stream.gpuCache = undefined;
  stream.sourceInstanceBuffer = undefined;
  stream.sourceMatchesAnchors = false;
  stream.camera = null;
}

const sameCamera = (a: WorldPoint | null, b: WorldPoint): boolean =>
  a !== null && a[0] === b[0] && a[1] === b[1] && a[2] === b[2];

/**
 * Bring each template's delta stream to `camera` and return its drawable runs
 * (one list per template, in order).
 *
 * This is the sole writer of the delta streams. It applies the shared f64
 * boundary/envelope check before any f32 rounding, so a colour, picker,
 * shadow or mask pass cannot independently subtract two large rounded
 * origins on the GPU. An occurrence outside the source or camera-relative
 * envelope is left out of the runs and its lanes stay stale. Draw the returned
 * runs with `drawInstanceRuns` (#6128, #12490).
 *
 * A stream already holding `camera` (exact component equality) returns its
 * cached runs with no queue write; otherwise the packed span from the first
 * run's start to the last run's end is uploaded in one `writeBuffer` (#6393).
 * See the module comment for the one-camera-per-submission contract.
 */
export function uploadInstancedRteDeltas(
  device: GPUDevice,
  templates: readonly InstancedRteTemplate[],
  camera: WorldPoint,
): (readonly InstanceRun[])[] {
  const codec = getGpuCodecRuntime();
  const gpuDispatches: GpuRteStreamCache[] = [];
  const pendingCommits: Array<{ stream: InstancedRteDeltaStream; runs: readonly InstanceRun[] }> = [];
  const results = templates.map((template) => {
    if (template.canonicalAnchors.length !== template.instanceCount * 3) {
      throw new RangeError('Instanced RTE anchors do not match the instance-buffer record count.');
    }
    const stream = template.rteDeltas;
    if (sameCamera(stream.camera, camera)) return stream.runs;

    if (codec && template.instanceCount > 0 && codec.canComputeRteDeltasOnGpu(device, stream.buffer)) {
      const runs = collectDrawableRunsOnly(template.canonicalAnchors, template.instanceCount, camera);
      if (runs.length > 0) {
        let cache = stream.gpuCache;
        if (!cache || cache.device !== device || cache.count !== template.instanceCount) {
          codec.destroyGpuRteStreamCache(cache);
          const capacity = Math.max(template.instanceCount, Math.floor(stream.buffer.size / INSTANCED_RTE_DELTA_STRIDE_BYTES));
          cache = codec.createGpuRteStreamCache(
            device, template.canonicalAnchors, template.instanceCount, stream.buffer,
            stream.sourceInstanceBuffer, stream.sourceMatchesAnchors, capacity,
          ) ?? undefined;
          stream.gpuCache = cache;
        }
        if (cache) {
          gpuDispatches.push(cache);
          pendingCommits.push({ stream, runs });
          return runs;
        }
      } else {
        stream.camera = [camera[0], camera[1], camera[2]];
        stream.runs = runs;
        return runs;
      }
    }

    if (stream.scratch.length < template.instanceCount * DELTA_FLOATS) {
      stream.scratch = new Float32Array(template.instanceCount * DELTA_FLOATS);
    }
    const runs = packInstanceDeltas(template.canonicalAnchors, template.instanceCount, camera, stream.scratch);
    if (runs.length > 0) {
      const first = runs[0]!.first;
      const last = runs[runs.length - 1]!;
      const end = last.first + last.count;
      device.queue.writeBuffer(
        stream.buffer,
        first * INSTANCED_RTE_DELTA_STRIDE_BYTES,
        stream.scratch.subarray(first * DELTA_FLOATS, end * DELTA_FLOATS),
      );
    }
    stream.camera = [camera[0], camera[1], camera[2]];
    stream.runs = runs;
    return runs;
  });
  if (codec && gpuDispatches.length > 0) {
    codec.dispatchGpuRteDeltas(device, camera, gpuDispatches);
    for (const { stream, runs } of pendingCommits) {
      stream.camera = [camera[0], camera[1], camera[2]];
      stream.runs = runs;
    }
  }
  return results;
}

/**
 * Pack only `[first, first + count)` for the camera `stream` already
 * holds (instances appended to a model-wide keyed template), upload that span
 * and extend the drawable runs. A stream with no camera is left alone: its
 * next upload repacks everything anyway. Keeps a streaming append O(appended)
 * instead of invalidating, which repacked every occurrence on every frame.
 */
export function extendInstancedRteDeltas(
  device: GPUDevice,
  stream: InstancedRteDeltaStream,
  anchors: Float64Array,
  first: number,
  count: number,
): void {
  const codec = getGpuCodecRuntime();
  if (stream.gpuCache || (codec && codec.canComputeRteDeltasOnGpu(device, stream.buffer))) {
    if (codec && stream.gpuCache && codec.extendGpuRteStreamCache(device, stream.gpuCache, anchors, first, count)) {
      stream.camera = null;
      return;
    }
    invalidateInstancedRteDeltas(stream);
    return;
  }
  const camera = stream.camera;
  if (!camera || count <= 0) return;
  if (stream.scratch.length < (first + count) * DELTA_FLOATS) {
    const next = new Float32Array((first + count) * DELTA_FLOATS);
    next.set(stream.scratch);
    stream.scratch = next;
  }
  const tail = packInstanceDeltas(anchors.subarray(first * 3, (first + count) * 3), count, camera,
    stream.scratch.subarray(first * DELTA_FLOATS, (first + count) * DELTA_FLOATS));
  if (tail.length === 0) return;
  device.queue.writeBuffer(stream.buffer, first * INSTANCED_RTE_DELTA_STRIDE_BYTES,
    stream.scratch.subarray(first * DELTA_FLOATS, (first + count) * DELTA_FLOATS));
  const runs = stream.runs.slice();
  for (const run of tail) {
    const shifted = { first: run.first + first, count: run.count };
    const last = runs[runs.length - 1];
    if (last && last.first + last.count === shifted.first) runs[runs.length - 1] = { first: last.first, count: last.count + shifted.count };
    else runs.push(shifted);
  }
  stream.runs = runs;
}

/** Throws `splitFloat64ForRte`'s own error unless `value` lies in the f64 source envelope. */
function checkSourceAxis(value: number): void {
  // |value| <= 1e9 also guarantees a finite f32 high part.
  if (!(Math.abs(value) <= MAX_RTE_SOURCE_ABS_METRES)) splitFloat64ForRte(value);
}

/** Envelope-only run scan for the GPU compute RTE path (no CPU scratch packing). */
function collectDrawableRunsOnly(anchors: Float64Array, count: number, camera: WorldPoint): InstanceRun[] {
  const [cx, cy, cz] = camera;
  if (count === 0) return [];
  checkSourceAxis(cx); checkSourceAxis(cy); checkSourceAxis(cz);
  return collectInstanceRuns(count, (instance) => {
    const s = instance * 3;
    const ax = anchors[s]!, ay = anchors[s + 1]!, az = anchors[s + 2]!;
    if (!(Math.abs(ax) <= MAX_RTE_SOURCE_ABS_METRES && Math.abs(ay) <= MAX_RTE_SOURCE_ABS_METRES
      && Math.abs(az) <= MAX_RTE_SOURCE_ABS_METRES)) return false;
    const dx = ax - cx, dy = ay - cy, dz = az - cz;
    return Math.abs(dx) <= MAX_RTE_EYE_RELATIVE_METRES && Math.abs(dy) <= MAX_RTE_EYE_RELATIVE_METRES
      && Math.abs(dz) <= MAX_RTE_EYE_RELATIVE_METRES;
  });
}

/**
 * Pack every occurrence's `(anchor - camera)` high/low lanes into `scratch`
 * and return the drawable runs. For supported anchors this writes the same
 * lanes as `tryPackRteDrawableDelta` without per-instance tuple allocations
 * or repeated camera validation. A camera move repacks every
 * occurrence of every visible template, so this loop was the largest single
 * main-thread cost of orbiting a large instanced model.
 */
function packInstanceDeltas(anchors: Float64Array, count: number, camera: WorldPoint, scratch: Float32Array): InstanceRun[] {
  const [cx, cy, cz] = camera;
  if (count === 0) return [];
  checkSourceAxis(cx); checkSourceAxis(cy); checkSourceAxis(cz);
  return collectInstanceRuns(count, (instance) => {
    const source = instance * 3;
    const ax = anchors[source]!, ay = anchors[source + 1]!, az = anchors[source + 2]!;
    // Match the GPU instance pool: an unsupported occurrence has no draw
    // lane. Other occurrences in the same template can still be drawn.
    if (!(Math.abs(ax) <= MAX_RTE_SOURCE_ABS_METRES && Math.abs(ay) <= MAX_RTE_SOURCE_ABS_METRES
      && Math.abs(az) <= MAX_RTE_SOURCE_ABS_METRES)) return false;
    const dx = ax - cx, dy = ay - cy, dz = az - cz;
    // Inside the eye envelope (|d| <= 1e6) every split precondition holds.
    if (!(Math.abs(dx) <= MAX_RTE_EYE_RELATIVE_METRES && Math.abs(dy) <= MAX_RTE_EYE_RELATIVE_METRES
      && Math.abs(dz) <= MAX_RTE_EYE_RELATIVE_METRES)) return false;
    const o = instance * DELTA_FLOATS;
    const hx = Math.fround(dx), hy = Math.fround(dy), hz = Math.fround(dz);
    scratch[o] = hx; scratch[o + 1] = hy; scratch[o + 2] = hz; scratch[o + 3] = 0;
    scratch[o + 4] = Math.fround(dx - hx); scratch[o + 5] = Math.fround(dy - hy); scratch[o + 6] = Math.fround(dz - hz); scratch[o + 7] = 0;
    return true;
  });
}

/**
 * Visit instances `0..count-1` in order and group those for which `drawable`
 * returns true into maximal contiguous runs. `drawable` is called exactly once
 * per instance, so it may also perform that instance's packing.
 */
export function collectInstanceRuns(count: number, drawable: (instance: number) => boolean): InstanceRun[] {
  const runs: InstanceRun[] = [];
  let runStart = -1;
  for (let instance = 0; instance < count; instance++) {
    if (drawable(instance)) {
      if (runStart < 0) runStart = instance;
    } else if (runStart >= 0) {
      runs.push({ first: runStart, count: instance - runStart });
      runStart = -1;
    }
  }
  if (runStart >= 0) runs.push({ first: runStart, count: count - runStart });
  return runs;
}

/** Draw the refreshed instance runs of the bound buffers; returns the draw-call count. */
export function drawInstanceRuns(
  pass: GPURenderPassEncoder,
  indexCount: number,
  runs: readonly InstanceRun[],
): number {
  for (const run of runs) pass.drawIndexed(indexCount, run.count, 0, 0, run.first);
  return runs.length;
}
