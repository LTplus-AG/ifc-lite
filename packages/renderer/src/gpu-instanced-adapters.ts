/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Lazy-loaded GPU compute upload adapters for instanced templates and keyed
 * instancing slots. Imports ZERO eager renderer modules at runtime.
 */

import {
  canonicalAnchorsMatchInstanceCol3,
  createExpandedTemplateIndexBuffer,
  createExpandedTemplateVertexBuffer,
  encodeExpandInstanceRecords,
  type InstancedUploadBatch,
} from './gpu-instanced-codec.js';
import type { StaticGpuBufFn } from './gpu-codec-adapters.js';
import type { InstancedRenderTemplate } from './instanced-render.js';
import type { InstancedRteDeltaStream } from './instanced-rte.js';
import type { InstancedTemplateGPU } from './scene-instance-types.js';

const INSTANCE_STRIDE_BYTES = 88;

export interface KeyedSlotBacking {
  instanceBuffer: GPUBuffer;
  rteDeltas: InstancedRteDeltaStream;
  anchors: Float64Array;
  matrixTranslations: Float32Array;
}

export interface KeyedSlotState {
  templateIndex: number;
  capacity: number;
  anchors: Float64Array;
  matrixTranslations: Float32Array;
}

export interface KeyedCpuState {
  instanceData: ArrayBuffer;
  canonicalAnchors: Float64Array;
  canonicalMatrixTranslations: Float32Array;
}

/** Stage an instanced template's GPU buffers via compute expansion and defer registration on `batch`. */
export function uploadInstancedTemplateGpu(
  device: GPUDevice,
  t: InstancedRenderTemplate,
  standIn: GPUBuffer | undefined,
  batch: InstancedUploadBatch | undefined,
  createStatic: StaticGpuBufFn,
  interleave: (positions: Float32Array, normals: Float32Array) => ArrayBuffer,
  createRte: (device: GPUDevice, count: number, sourceBuf?: GPUBuffer, matches?: boolean) => InstancedRteDeltaStream,
  destroyRte: (stream: InstancedRteDeltaStream) => void,
  commit: (vb: GPUBuffer, ib: GPUBuffer, inst: GPUBuffer, rte: InstancedRteDeltaStream) => void,
): void {
  const vertexBuffer = createExpandedTemplateVertexBuffer(device, t.positions, t.normals, batch)
    ?? createStatic(device, interleave(t.positions, t.normals), GPUBufferUsage.VERTEX);
  let indexBuffer: GPUBuffer | undefined;
  let instanceBuffer: GPUBuffer | undefined;
  let rteDeltas: InstancedRteDeltaStream;
  try {
    indexBuffer = createExpandedTemplateIndexBuffer(device, t.indices, batch)
      ?? createStatic(device, t.indices, GPUBufferUsage.INDEX);
    let instanceBufferHasStorage = false;
    if (standIn) {
      instanceBuffer = standIn;
    } else {
      const dstInst = device.createBuffer({
        label: 'inst-records-88b',
        size: Math.max(4, t.instanceCount * INSTANCE_STRIDE_BYTES),
        usage: GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST | GPUBufferUsage.STORAGE,
      });
      instanceBuffer = dstInst;
      if (encodeExpandInstanceRecords(device, t.instanceBuffer, t.instanceCount, dstInst, 0, batch)) {
        instanceBufferHasStorage = true;
      } else {
        instanceBuffer = undefined;
        dstInst.destroy();
        instanceBuffer = createStatic(
          device, new Uint8Array(t.instanceBuffer, 0, t.instanceCount * INSTANCE_STRIDE_BYTES),
          GPUBufferUsage.VERTEX | GPUBufferUsage.STORAGE,
        );
        instanceBufferHasStorage = true;
      }
    }
    const matchesCol3 = !standIn && instanceBufferHasStorage
      && canonicalAnchorsMatchInstanceCol3(t.instanceBuffer, t.canonicalAnchors, t.instanceCount);
    rteDeltas = createRte(device, standIn ? 0 : t.instanceCount, matchesCol3 ? instanceBuffer : undefined, matchesCol3);
  } catch (error) {
    if (batch) {
      batch.retired.push(vertexBuffer);
      if (indexBuffer) batch.retired.push(indexBuffer);
      if (instanceBuffer) batch.retired.push(instanceBuffer);
    } else {
      vertexBuffer.destroy(); indexBuffer?.destroy(); instanceBuffer?.destroy();
    }
    throw error;
  }
  const finalIndex = indexBuffer!, finalInst = instanceBuffer!;
  if (batch) {
    batch.onCommitted.push(() => commit(vertexBuffer, finalIndex, finalInst, rteDeltas));
    batch.onSubmitFailed.push(() => {
      vertexBuffer.destroy(); finalIndex.destroy(); finalInst.destroy(); destroyRte(rteDeltas);
    });
  } else {
    commit(vertexBuffer, finalIndex, finalInst, rteDeltas);
  }
}

/** Open a keyed template slot's GPU vertex, index, and backing buffers with batch rollback support. */
export function openKeyedTemplateBuffersGpu(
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
): [vertexBuffer: GPUBuffer, indexBuffer: GPUBuffer, backing: KeyedSlotBacking] {
  const vertexBuffer = createExpandedTemplateVertexBuffer(device, def.positions, def.normals, batch)
    ?? createStatic(device, interleave(def.positions, def.normals), GPUBufferUsage.VERTEX);
  let indexBuffer: GPUBuffer | undefined;
  let backing: KeyedSlotBacking;
  try {
    indexBuffer = createExpandedTemplateIndexBuffer(device, def.indices, batch)
      ?? createStatic(device, def.indices, GPUBufferUsage.INDEX);
    backing = allocBacking(device, capacity);
  } catch (error) {
    if (batch) {
      batch.retired.push(vertexBuffer);
      if (indexBuffer) batch.retired.push(indexBuffer);
    } else {
      vertexBuffer.destroy(); indexBuffer?.destroy();
    }
    throw error;
  }
  const finalIndex = indexBuffer!;
  if (batch) {
    batch.onSubmitFailed.push(() => {
      slots.delete(slotKey);
      if (templates.length === templateIndex + 1) { templates.pop(); templateCpu.pop(); }
      else { templates[templateIndex] = undefined; templateCpu[templateIndex] = undefined; }
      vertexBuffer.destroy(); finalIndex.destroy(); backing.instanceBuffer.destroy(); destroyRte(backing.rteDeltas);
    });
  }
  return [vertexBuffer, finalIndex, backing];
}

/** Encode a keyed append's instance records on GPU, publishing live count/views only after encode succeeds. */
export function appendKeyedInstanceGpu(
  device: GPUDevice,
  template: InstancedTemplateGPU,
  cpu: KeyedCpuState,
  chunk: InstancedRenderTemplate,
  count: number,
  nextAnchorsView: Float64Array,
  nextMatTransView: Float32Array,
  batch: InstancedUploadBatch | undefined,
  commitAppend: () => void,
): void {
  const n = chunk.instanceCount;
  if (!encodeExpandInstanceRecords(device, chunk.instanceBuffer, n, template.instanceBuffer, count, batch)) {
    device.queue.writeBuffer(template.instanceBuffer, count * INSTANCE_STRIDE_BYTES, new Uint8Array(chunk.instanceBuffer, 0, n * INSTANCE_STRIDE_BYTES));
  }
  const prevAnchorsView = template.canonicalAnchors;
  const prevMatTransView = cpu.canonicalMatrixTranslations;
  template.instanceCount = count + n;
  template.canonicalAnchors = cpu.canonicalAnchors = nextAnchorsView;
  cpu.canonicalMatrixTranslations = nextMatTransView;
  if (batch) {
    batch.onCommitted.push(commitAppend);
    batch.onSubmitFailed.push(() => {
      template.instanceCount = count;
      template.canonicalAnchors = cpu.canonicalAnchors = prevAnchorsView;
      cpu.canonicalMatrixTranslations = prevMatTransView;
    });
  } else {
    commitAppend();
  }
}

/** Grow a keyed template slot's instance buffer via GPU prefix copy with transactional batch rollback. */
export function growKeyedTemplateGpu(
  device: GPUDevice,
  slot: KeyedSlotState,
  template: InstancedTemplateGPU,
  cpu: KeyedCpuState,
  capacity: number,
  batch: InstancedUploadBatch | undefined,
  allocBacking: (device: GPUDevice, capacity: number) => KeyedSlotBacking,
  destroyRte: (stream: InstancedRteDeltaStream) => void,
): void {
  const count = template.instanceCount;
  const oldBuf = template.instanceBuffer, oldRte = template.rteDeltas, oldData = cpu.instanceData;
  const oldCap = slot.capacity, oldAnchors = slot.anchors, oldMatTrans = slot.matrixTranslations;
  const oldAnchorsView = template.canonicalAnchors, oldMatTransView = cpu.canonicalMatrixTranslations;
  const data = new ArrayBuffer(capacity * INSTANCE_STRIDE_BYTES);
  new Uint8Array(data).set(new Uint8Array(oldData, 0, count * INSTANCE_STRIDE_BYTES));
  const next = allocBacking(device, capacity);
  next.anchors.set(oldAnchors.subarray(0, count * 3));
  next.matrixTranslations.set(oldMatTrans.subarray(0, count * 3));
  let deferredCommit = false;
  if (count > 0) {
    const canCopy = typeof device.createCommandEncoder === 'function'
      && typeof oldBuf.usage === 'number' && (oldBuf.usage & GPUBufferUsage.COPY_SRC) !== 0;
    if (canCopy) {
      if (batch) {
        batch.getEncoder().copyBufferToBuffer(oldBuf, 0, next.instanceBuffer, 0, count * INSTANCE_STRIDE_BYTES);
        deferredCommit = true;
        batch.onCommitted.push(() => { oldBuf.destroy(); destroyRte(oldRte); });
        batch.onSubmitFailed.push(() => {
          template.instanceBuffer = oldBuf; template.rteDeltas = oldRte; template.instanceCount = count;
          template.canonicalAnchors = cpu.canonicalAnchors = oldAnchorsView;
          cpu.canonicalMatrixTranslations = oldMatTransView; cpu.instanceData = oldData;
          Object.assign(slot, { capacity: oldCap, anchors: oldAnchors, matrixTranslations: oldMatTrans });
          next.instanceBuffer.destroy(); destroyRte(next.rteDeltas);
        });
      } else {
        const enc = device.createCommandEncoder({ label: 'keyed-inst-grow' });
        enc.copyBufferToBuffer(oldBuf, 0, next.instanceBuffer, 0, count * INSTANCE_STRIDE_BYTES);
        device.queue.submit([enc.finish()]);
        oldBuf.destroy();
      }
    } else {
      device.queue.writeBuffer(next.instanceBuffer, 0, data, 0, count * INSTANCE_STRIDE_BYTES);
      if (batch) batch.retired.push(oldBuf); else oldBuf.destroy();
    }
  } else if (batch) {
    batch.retired.push(oldBuf);
  } else {
    oldBuf.destroy();
  }
  if (!deferredCommit) destroyRte(oldRte);
  template.instanceBuffer = next.instanceBuffer;
  template.rteDeltas = next.rteDeltas;
  cpu.instanceData = data;
  Object.assign(slot, { capacity, anchors: next.anchors, matrixTranslations: next.matrixTranslations });
}
