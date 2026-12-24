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
import type { InstanceUploadHost } from './scene-instance-upload.js';

export type { InstancedUploadBatch, GpuRteStreamCache };

export interface GpuCodecRuntime {
  batch(
    device: GPUDevice,
    meshDataArray: MeshData[],
    merged: { vertexData: Float32Array; indices: Uint32Array; origin: [number, number, number] },
    wantsQuant: boolean,
    lodIndices: Uint32Array | null | undefined,
    options: BatchGpuStageOptions,
    quantize: (data: Float32Array, stride: number, lattice?: LatticeFrame) => QuantizedVertexData | null,
    createStatic: StaticGpuBufFn,
    allocated: GPUBuffer[],
    order: Uint32Array | null,
  ): StagedBatchTuple;
  asm(
    device: GPUDevice,
    encoder: GPUCommandEncoder,
    runs: readonly StreamRunInput[],
    indexCount: number,
    arenaUsage: number,
    track: (buffer: GPUBuffer) => GPUBuffer,
    order: Uint32Array | null,
  ): [indexBuffer: GPUBuffer, disposeTransient: () => void] | null;
  free(device?: GPUDevice | null): void;
  inst(
    device: GPUDevice,
    createStatic: StaticGpuBufFn,
    createRte: (device: GPUDevice, count: number) => InstancedRteDeltaStream,
  ): InstancedUploadBatch | undefined;
  tpl(
    device: GPUDevice,
    host: InstanceUploadHost,
    t: InstancedRenderTemplate,
    makeStandIn: ((device: GPUDevice) => GPUBuffer) | undefined,
    batch: InstancedUploadBatch | undefined,
    createStatic: StaticGpuBufFn,
    createRte: (device: GPUDevice, count: number) => InstancedRteDeltaStream,
    commit: (vb: GPUBuffer, ib: GPUBuffer, inst: GPUBuffer, rte: InstancedRteDeltaStream) => { templateIndex: number; template: InstancedTemplateGPU },
  ): void;
  open(
    device: GPUDevice,
    def: InstancedRenderTemplate,
    capacity: number,
    batch: InstancedUploadBatch | undefined,
    createStatic: StaticGpuBufFn,
    allocBacking: (device: GPUDevice, capacity: number) => KeyedSlotBacking,
    slots: Map<string, unknown>,
    slotKey: string,
    host: InstanceUploadHost,
    templateIndex: number,
  ): [vertexBuffer: GPUBuffer, indexBuffer: GPUBuffer, backing: KeyedSlotBacking];
  add(
    device: GPUDevice,
    host: InstanceUploadHost,
    templateIndex: number,
    template: InstancedTemplateGPU,
    cpu: KeyedCpuState,
    chunk: InstancedRenderTemplate,
    count: number,
    nextAnchorsView: Float64Array,
    nextMatTransView: Float32Array,
    batch: InstancedUploadBatch | undefined,
    commitAppend: () => void,
  ): void;
  grow(
    device: GPUDevice,
    host: InstanceUploadHost,
    slot: KeyedSlotState,
    template: InstancedTemplateGPU,
    cpu: KeyedCpuState,
    capacity: number,
    batch: InstancedUploadBatch | undefined,
    allocBacking: (device: GPUDevice, capacity: number) => KeyedSlotBacking,
  ): void;
  drop(cache: GpuRteStreamCache | undefined): void;
  rte(
    device: GPUDevice,
    templates: readonly InstancedRteTemplate[],
    camera: WorldPoint,
    checkAxis: (v: number) => void,
    cpuFallback: (template: InstancedRteTemplate) => readonly InstanceRun[],
  ): (readonly InstanceRun[])[];
  ext(
    device: GPUDevice,
    stream: InstancedRteDeltaStream,
    anchors: Float64Array,
    first: number,
    count: number,
  ): boolean;
}

export let gpuCodec: GpuCodecRuntime | null = null;
let loading: Promise<GpuCodecRuntime | null> | null = null;

const isFn = (v: unknown): boolean => typeof v === 'function';

/** True when `d` exposes the WebGPU compute pipeline, shader, encoder, and binding APIs. */
export const canUseGpuCompute = (d: GPUDevice): boolean =>
  isFn(d.createComputePipeline) && isFn(d.createShaderModule) && isFn(d.createCommandEncoder)
  && isFn(d.createBindGroup) && isFn(d.createBindGroupLayout) && isFn(d.createPipelineLayout);

export const getGpuCodecFor = (d: GPUDevice): GpuCodecRuntime | null => (gpuCodec && canUseGpuCompute(d) ? gpuCodec : null);
export const preloadGpuCodecRuntime = (): Promise<GpuCodecRuntime | null> =>
  gpuCodec ? Promise.resolve(gpuCodec) : (loading ??= import('./gpu-codec-runtime.js').then(
    (m) => (gpuCodec = m.init(canUseGpuCompute)),
    () => { /* swallow-ok: CPU upload fallback handles absent GPU codec chunk */ loading = null; return null; },
  ));
