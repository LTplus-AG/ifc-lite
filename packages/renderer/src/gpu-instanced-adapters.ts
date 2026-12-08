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
import {
  adjustPendingAppends,
  cloneBounds,
  destroyRteLocal,
  drainPendingGrows,
  hasPendingBacking,
  hasPendingGrowInBatch,
  pruneTemplateOccurrences,
  recomputeSelectedCount,
  registerPendingGrow,
  removeTemplateSlot,
} from './gpu-instanced-rollback.js';
import type { StaticGpuBufFn } from './gpu-codec-adapters.js';
import type { InstancedRenderTemplate } from './instanced-render.js';
import type { InstancedRteDeltaStream } from './instanced-rte.js';
import type { InstancedTemplateGPU } from './scene-instance-types.js';
import type { InstanceUploadHost } from './scene-instance-upload.js';

const INSTANCE_STRIDE_BYTES = 88;

function interleaveLocal(positions: Float32Array, normals: Float32Array): ArrayBuffer {
  const n = Math.floor(positions.length / 3);
  const vtx = new ArrayBuffer(n * 28);
  const vf = new Float32Array(vtx);
  for (let i = 0; i < n; i++) {
    const o = i * 7, p = i * 3;
    vf[o] = positions[p]!; vf[o + 1] = positions[p + 1]!; vf[o + 2] = positions[p + 2]!;
    vf[o + 3] = p < normals.length ? normals[p]! : 0;
    vf[o + 4] = p + 1 < normals.length ? normals[p + 1]! : 0;
    vf[o + 5] = p + 2 < normals.length ? normals[p + 2]! : 0;
  }
  return vtx;
}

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
  host: InstanceUploadHost,
  t: InstancedRenderTemplate,
  makeStandIn: ((device: GPUDevice) => GPUBuffer) | undefined,
  batch: InstancedUploadBatch | undefined,
  createStatic: StaticGpuBufFn,
  createRte: (device: GPUDevice, count: number) => InstancedRteDeltaStream,
  commit: (vb: GPUBuffer, ib: GPUBuffer, inst: GPUBuffer, rte: InstancedRteDeltaStream) => { templateIndex: number; template: InstancedTemplateGPU },
): void {
  const vertexBuffer = createExpandedTemplateVertexBuffer(device, t.positions, t.normals, batch)
    ?? createStatic(device, interleaveLocal(t.positions, t.normals), GPUBufferUsage.VERTEX);
  let indexBuffer: GPUBuffer | undefined;
  let instanceBuffer: GPUBuffer | undefined;
  let rteDeltas: InstancedRteDeltaStream;
  try {
    indexBuffer = createExpandedTemplateIndexBuffer(device, t.indices, batch)
      ?? createStatic(device, t.indices, GPUBufferUsage.INDEX);
    let instanceBufferHasStorage = false;
    if (makeStandIn) {
      instanceBuffer = makeStandIn(device);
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
    const matchesCol3 = !makeStandIn && instanceBufferHasStorage
      && canonicalAnchorsMatchInstanceCol3(t.instanceBuffer, t.canonicalAnchors, t.instanceCount);
    rteDeltas = createRte(device, makeStandIn ? 0 : t.instanceCount);
    if (matchesCol3) rteDeltas.srcBuf = instanceBuffer;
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
    let published: { templateIndex: number; template: InstancedTemplateGPU } | null = null;
    batch.onCommitted.push(() => { published = commit(vertexBuffer, finalIndex, finalInst, rteDeltas); });
    batch.onSubmitFailed.push(() => {
      vertexBuffer.destroy(); finalIndex.destroy(); finalInst.destroy(); destroyRteLocal(rteDeltas);
    });
    batch.onGpuRejected.push(() => {
      if (!published) return;
      const { templateIndex, template } = published;
      if (host.instancedTemplates[templateIndex] !== template) return;
      host.instancePool.pool?.removeTemplate(templateIndex);
      removeTemplateSlot(host, templateIndex);
      pruneTemplateOccurrences(host, templateIndex, 0, t.entityIds);
      vertexBuffer.destroy(); finalIndex.destroy(); finalInst.destroy(); destroyRteLocal(rteDeltas);
      host.refreshLiveInstancedTemplates?.();
      host.bumpPickGeometryRevision?.();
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
  slots: Map<string, unknown>,
  slotKey: string,
  host: InstanceUploadHost,
  templateIndex: number,
): [vertexBuffer: GPUBuffer, indexBuffer: GPUBuffer, backing: KeyedSlotBacking] {
  const vertexBuffer = createExpandedTemplateVertexBuffer(device, def.positions, def.normals, batch)
    ?? createStatic(device, interleaveLocal(def.positions, def.normals), GPUBufferUsage.VERTEX);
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
    const rollbackOpen = (): void => {
      const current = host.instancedTemplates[templateIndex];
      if (!current || current.vertexBuffer !== vertexBuffer) return;
      const existingSlot = slots.get(slotKey) as KeyedSlotState | undefined;
      if (existingSlot?.templateIndex === templateIndex) slots.delete(slotKey);
      removeTemplateSlot(host, templateIndex);
      pruneTemplateOccurrences(host, templateIndex, 0);
      drainPendingGrows(current);
      vertexBuffer.destroy(); finalIndex.destroy();
      current.instanceBuffer.destroy(); destroyRteLocal(current.rteDeltas);
      host.refreshLiveInstancedTemplates?.();
      host.bumpPickGeometryRevision?.();
    };
    batch.onSubmitFailed.push(rollbackOpen);
    batch.onGpuRejected.push(rollbackOpen);
  }
  return [vertexBuffer, finalIndex, backing];
}

/** Encode a keyed append's instance records on GPU, publishing live count/views only after encode succeeds. */
export function appendKeyedInstanceGpu(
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
): void {
  const n = chunk.instanceCount;
  const targetBuf = template.instanceBuffer;
  if (!encodeExpandInstanceRecords(device, chunk.instanceBuffer, n, targetBuf, count, batch)) {
    device.queue.writeBuffer(targetBuf, count * INSTANCE_STRIDE_BYTES, new Uint8Array(chunk.instanceBuffer, 0, n * INSTANCE_STRIDE_BYTES));
  }
  const prevAnchorsView = template.canonicalAnchors, prevMatTransView = cpu.canonicalMatrixTranslations;
  const prevBounds = cloneBounds(template.bounds), prevMaxOccRadius = template.maxOccRadius;
  template.instanceCount = count + n;
  template.canonicalAnchors = cpu.canonicalAnchors = nextAnchorsView;
  cpu.canonicalMatrixTranslations = nextMatTransView;
  if (batch) {
    adjustPendingAppends(targetBuf, 1);
    let settled = false;
    const releasePending = (): void => { if (!settled) { settled = true; adjustPendingAppends(targetBuf, -1); } };
    const rollbackAppend = (clearMap: boolean): void => {
      releasePending();
      if (host.instancedTemplates[templateIndex] !== template) return;
      if (template.canonicalAnchors === nextAnchorsView) {
        template.instanceCount = count;
        template.canonicalAnchors = cpu.canonicalAnchors = prevAnchorsView;
        cpu.canonicalMatrixTranslations = prevMatTransView;
        template.bounds = prevBounds; template.maxOccRadius = prevMaxOccRadius;
        if (clearMap) {
          pruneTemplateOccurrences(host, templateIndex, count * INSTANCE_STRIDE_BYTES, chunk.entityIds);
          recomputeSelectedCount(host, templateIndex, template);
          host.bumpPickGeometryRevision?.();
        }
        return;
      }
      // A later non-grow batch advanced past us on the same confirmed buffer: repair this slice from CPU `instanceData`.
      if (clearMap && !hasPendingGrowInBatch(template, batch) && template.instanceBuffer === targetBuf && template.instanceCount >= count + n) {
        try {
          device.queue.writeBuffer(targetBuf, count * INSTANCE_STRIDE_BYTES, new Uint8Array(cpu.instanceData, count * INSTANCE_STRIDE_BYTES, n * INSTANCE_STRIDE_BYTES));
        } catch { /* swallow-ok: device lost or invalid during rejection repair */ }
      }
    };
    batch.onCommitted.push(commitAppend);
    batch.onGpuConfirmed.push(releasePending);
    batch.onSubmitFailed.push(() => rollbackAppend(false));
    batch.onGpuRejected.push(() => rollbackAppend(true));
  } else {
    commitAppend();
  }
}

/** Grow a keyed template slot's instance buffer via GPU prefix copy with transactional batch rollback. */
export function growKeyedTemplateGpu(
  device: GPUDevice,
  host: InstanceUploadHost,
  slot: KeyedSlotState,
  template: InstancedTemplateGPU,
  cpu: KeyedCpuState,
  capacity: number,
  batch: InstancedUploadBatch | undefined,
  allocBacking: (device: GPUDevice, capacity: number) => KeyedSlotBacking,
): void {
  const count = template.instanceCount;
  const oldBuf = template.instanceBuffer, oldRte = template.rteDeltas, oldData = cpu.instanceData;
  const oldCap = slot.capacity, oldAnchors = slot.anchors, oldMatTrans = slot.matrixTranslations;
  const oldAnchorsView = template.canonicalAnchors, oldMatTransView = cpu.canonicalMatrixTranslations;
  const oldBounds = cloneBounds(template.bounds), oldMaxOccRadius = template.maxOccRadius;
  const data = new ArrayBuffer(capacity * INSTANCE_STRIDE_BYTES);
  new Uint8Array(data).set(new Uint8Array(oldData, 0, count * INSTANCE_STRIDE_BYTES));
  const next = allocBacking(device, capacity);
  next.anchors.set(oldAnchors.subarray(0, count * 3));
  next.matrixTranslations.set(oldMatTrans.subarray(0, count * 3));
  const oldBufPending = hasPendingBacking(template, oldBuf);
  let deferredCommit = false;
  const registerGpuLifetime = (): void => {
    deferredCommit = true;
    registerPendingGrow(host, slot, template, cpu, {
      batch: batch!, oldBuf, oldRte, oldData, oldCount: count, oldCap, oldAnchors, oldMatTrans,
      oldAnchorsView, oldMatTransView, oldBounds, oldMaxOccRadius,
    }, next);
  };
  if (count > 0) {
    // Never GPU-copy prefix from an unconfirmed backing; upload authoritative CPU `data` instead.
    const canCopy = !oldBufPending && typeof device.createCommandEncoder === 'function'
      && typeof oldBuf.usage === 'number' && (oldBuf.usage & GPUBufferUsage.COPY_SRC) !== 0;
    if (canCopy) {
      if (batch) {
        let enc: GPUCommandEncoder;
        try { enc = batch.getEncoder(); } catch (err) { next.instanceBuffer.destroy(); destroyRteLocal(next.rteDeltas); throw err; }
        try { enc.copyBufferToBuffer(oldBuf, 0, next.instanceBuffer, 0, count * INSTANCE_STRIDE_BYTES); }
        catch (err) { batch.retired.push(next.instanceBuffer); destroyRteLocal(next.rteDeltas); throw err; }
        registerGpuLifetime();
      } else {
        try {
          const enc = device.createCommandEncoder({ label: 'keyed-inst-grow' });
          enc.copyBufferToBuffer(oldBuf, 0, next.instanceBuffer, 0, count * INSTANCE_STRIDE_BYTES);
          device.queue.submit([enc.finish()]);
        } catch (err) { next.instanceBuffer.destroy(); destroyRteLocal(next.rteDeltas); throw err; }
        oldBuf.destroy();
      }
    } else {
      try { device.queue.writeBuffer(next.instanceBuffer, 0, data, 0, count * INSTANCE_STRIDE_BYTES); }
      catch (err) { next.instanceBuffer.destroy(); destroyRteLocal(next.rteDeltas); throw err; }
      if (batch) registerGpuLifetime(); else oldBuf.destroy();
    }
  } else if (batch) {
    registerGpuLifetime();
  } else {
    oldBuf.destroy();
  }
  if (!deferredCommit) destroyRteLocal(oldRte);
  template.instanceBuffer = next.instanceBuffer;
  template.rteDeltas = next.rteDeltas;
  cpu.instanceData = data;
  Object.assign(slot, { capacity, anchors: next.anchors, matrixTranslations: next.matrixTranslations });
}
