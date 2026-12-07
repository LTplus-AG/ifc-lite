/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Lazy loader for the GPU compute geometry-expansion codec.
 * Keeps WGSL shaders, dictionaries, and GPU upload adapters out of the viewer's
 * eager startup bundle (`viewer-eager-js-bytes`).
 */

import type { MeshData } from '@ifc-lite/geometry';
import type {
  BatchGpuStageOptions,
  StagedBatchTuple,
  StaticGpuBufFn,
  StreamRunInput,
} from './gpu-codec-adapters.js';
import type { KeyedCpuState, KeyedSlotBacking, KeyedSlotState } from './gpu-instanced-adapters.js';
import type { InstancedUploadBatch } from './gpu-instanced-codec.js';
import type { GpuRteStreamCache } from './gpu-instanced-rte.js';
import type { InstancedRenderTemplate } from './instanced-render.js';
import type { InstanceRun, InstancedRteDeltaStream, InstancedRteTemplate } from './instanced-rte.js';
import type { LatticeFrame, QuantizedVertexData } from './quantize.js';
import type { WorldPoint } from './relative-to-eye.js';
import type { InstancedTemplateGPU } from './scene-instance-types.js';

export type { InstancedUploadBatch, GpuRteStreamCache };

export interface GpuCodecRuntime {
  stageBatch(
    device: GPUDevice,
    meshDataArray: MeshData[],
    merged: { vertexData: Float32Array; indices: Uint32Array; origin: [number, number, number] },
    vertexCount: number,
    wantsQuant: boolean,
    lodIndices: Uint32Array | null | undefined,
    options: BatchGpuStageOptions,
    quantize: (data: Float32Array, stride: number, lattice?: LatticeFrame) => QuantizedVertexData | null,
    createStatic: StaticGpuBufFn,
    track: (buffer: GPUBuffer) => GPUBuffer,
    untrackLast: () => void,
  ): StagedBatchTuple;
  assembleStream(
    device: GPUDevice,
    runs: readonly StreamRunInput[],
    stride: number,
    arenaUsage: number,
    needsCpuIndicesForCaller: boolean,
    buildCpuIndices: (indexCount: number) => Uint32Array,
    createStatic: StaticGpuBufFn,
    track: (buffer: GPUBuffer) => GPUBuffer,
  ): [vertexBuffer: GPUBuffer, indexBuffer: GPUBuffer, indices: Uint32Array | null, copyBytes: number];
  releaseDicts(device?: GPUDevice | null): void;
  beginInstBatch(device: GPUDevice): InstancedUploadBatch;
  uploadTemplate(
    device: GPUDevice,
    t: InstancedRenderTemplate,
    standIn: GPUBuffer | undefined,
    batch: InstancedUploadBatch | undefined,
    createStatic: StaticGpuBufFn,
    interleave: (positions: Float32Array, normals: Float32Array) => ArrayBuffer,
    createRte: (device: GPUDevice, count: number, sourceBuf?: GPUBuffer, matches?: boolean) => InstancedRteDeltaStream,
    destroyRte: (stream: InstancedRteDeltaStream) => void,
    commit: (vb: GPUBuffer, ib: GPUBuffer, inst: GPUBuffer, rte: InstancedRteDeltaStream) => void,
  ): void;
  openKeyed(
    device: GPUDevice,
    def: InstancedRenderTemplate,
    capacity: number,
    batch: InstancedUploadBatch | undefined,
    createStatic: StaticGpuBufFn,
    allocBacking: (device: GPUDevice, capacity: number) => KeyedSlotBacking,
    interleave: (positions: Float32Array, normals: Float32Array) => ArrayBuffer,
    destroyRte: (stream: InstancedRteDeltaStream) => void,
    slots: Map<string, unknown>,
    slotKey: string,
    templates: Array<unknown>,
    templateCpu: Array<unknown>,
    templateIndex: number,
  ): [vertexBuffer: GPUBuffer, indexBuffer: GPUBuffer, backing: KeyedSlotBacking];
  appendKeyed(
    device: GPUDevice,
    template: InstancedTemplateGPU,
    cpu: KeyedCpuState,
    chunk: InstancedRenderTemplate,
    count: number,
    prevAnchorsView: Float64Array,
    prevMatTransView: Float32Array,
    batch: InstancedUploadBatch | undefined,
    commitAppend: () => void,
  ): void;
  growKeyed(
    device: GPUDevice,
    slot: KeyedSlotState,
    template: InstancedTemplateGPU,
    cpu: KeyedCpuState,
    capacity: number,
    batch: InstancedUploadBatch | undefined,
    allocBacking: (device: GPUDevice, capacity: number) => KeyedSlotBacking,
    destroyRte: (stream: InstancedRteDeltaStream) => void,
  ): void;
  freeRte(cache: GpuRteStreamCache | undefined): void;
  uploadRte(
    device: GPUDevice,
    templates: readonly InstancedRteTemplate[],
    camera: WorldPoint,
    checkAxis: (v: number) => void,
    cpuFallback: (template: InstancedRteTemplate) => readonly InstanceRun[],
  ): (readonly InstanceRun[])[];
  extendRte(
    device: GPUDevice,
    stream: InstancedRteDeltaStream,
    anchors: Float64Array,
    first: number,
    count: number,
    invalidate: (s: InstancedRteDeltaStream) => void,
  ): boolean;
}

/** True when `device` exposes WebGPU compute pipeline APIs. */
export function canUseGpuCompute(d: GPUDevice): boolean {
  const f = (v: unknown): boolean => typeof v === 'function';
  return f(d.createComputePipeline) && f(d.createShaderModule) && f(d.createCommandEncoder)
    && f(d.createBindGroup) && f(d.createBindGroupLayout) && f(d.createPipelineLayout);
}

let cachedRuntime: GpuCodecRuntime | null = null;
let loadingPromise: Promise<GpuCodecRuntime | null> | null = null;
const sceneCodecDevices = new WeakMap<object, GPUDevice>();

/** Record the GPUDevice last used by `scene` so scene-scoped clears release only its dictionaries. */
export function noteSceneCodecDevice(scene: object, device: GPUDevice): void { sceneCodecDevices.set(scene, device); }

/** Release temporary GPU geometry dictionaries for a `GPUDevice` or a tracked `Scene`. */
export function releaseGpuGeometryDictionaries(target: GPUDevice | object | null | undefined): void {
  if (!target) return;
  const isDev = 'createBuffer' in target;
  const dev = isDev ? (target as GPUDevice) : sceneCodecDevices.get(target);
  if (!isDev) sceneCodecDevices.delete(target);
  if (dev) cachedRuntime?.releaseDicts(dev);
}

/** Return the loaded GPU codec runtime if preloaded, else null (CPU fallback). */
export function getGpuCodecRuntime(): GpuCodecRuntime | null { return cachedRuntime; }

/** Preload the GPU codec chunk once; safe to call concurrently and idempotent. */
export function preloadGpuCodecRuntime(): Promise<GpuCodecRuntime | null> {
  if (cachedRuntime) return Promise.resolve(cachedRuntime);
  return (loadingPromise ??= import('./gpu-codec-runtime.js')
    .then((m) => (cachedRuntime = m.gpuCodecRuntime))
    .catch((err) => { loadingPromise = null; console.warn('[Renderer] GPU codec load failed:', err); return null; }));
}
