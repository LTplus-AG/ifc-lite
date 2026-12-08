/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Transactional rollback and pending-backing state for lazy-loaded GPU instanced
 * uploads. Keeps `InstancedUploadBatch` confirm/reject ordering airtight across
 * chained keyed grows, concurrent appends, plain templates, and scene clears.
 * Imports ZERO eager renderer modules at runtime.
 */

import type { InstancedUploadBatch } from './gpu-instanced-codec.js';
import { destroyGpuRteStreamCache } from './gpu-instanced-rte.js';
import type { InstancedRteDeltaStream } from './instanced-rte.js';
import type { InstancedTemplateGPU } from './scene-instance-types.js';
import type { InstanceUploadHost } from './scene-instance-upload.js';
import type { KeyedCpuState, KeyedSlotBacking, KeyedSlotState } from './gpu-instanced-adapters.js';

const INSTANCE_STRIDE_BYTES = 88;

export function destroyRteLocal(stream: InstancedRteDeltaStream): void {
  destroyGpuRteStreamCache(stream.gpu);
  stream.gpu = stream.srcBuf = undefined;
  stream.camera = null;
  stream.buffer.destroy();
}

export function cloneBounds(b: InstancedTemplateGPU['bounds']): InstancedTemplateGPU['bounds'] {
  return b ? { min: [b.min[0], b.min[1], b.min[2]], max: [b.max[0], b.max[1], b.max[2]] } : null;
}

/** Remove occurrences for `templateIndex` at or past `minByteOffset` and keep host entity/bbox state consistent. */
export function pruneTemplateOccurrences(
  host: InstanceUploadHost,
  templateIndex: number,
  minByteOffset: number,
  candidateEids?: Uint32Array,
): void {
  let removedEntity = false;
  const dropFrom = (eid: number): void => {
    const arr = host.instancedEntityMap.get(eid);
    if (!arr) return;
    const kept = arr.filter((o) => o.templateIndex !== templateIndex || o.byteOffset < minByteOffset);
    if (kept.length === arr.length) return;
    if (kept.length > 0) {
      host.instancedEntityMap.set(eid, kept);
      host.recomputeInstancedWorldAabb?.(eid, kept);
    } else {
      host.instancedEntityMap.delete(eid);
      removedEntity = true;
      if (!host.meshDataMap?.has(eid)) host.boundingBoxes.delete(eid);
    }
  };
  if (candidateEids) {
    for (let i = 0; i < candidateEids.length; i++) dropFrom(candidateEids[i]!);
  } else {
    for (const eid of host.instancedEntityMap.keys()) dropFrom(eid);
  }
  if (removedEntity && host.instancedEntityRevision !== undefined) host.instancedEntityRevision++;
}

export function removeTemplateSlot(host: InstanceUploadHost, templateIndex: number): void {
  if (host.instancedTemplates.length === templateIndex + 1) {
    host.instancedTemplates.pop();
    host.instancedTemplateCpu.pop();
  } else {
    host.instancedTemplates[templateIndex] = undefined;
    host.instancedTemplateCpu[templateIndex] = undefined;
  }
}

export function recomputeSelectedCount(
  host: InstanceUploadHost,
  templateIndex: number,
  template: InstancedTemplateGPU,
): void {
  let sel = 0;
  for (const eid of host.instancedSelected) {
    for (const o of host.instancedEntityMap.get(eid) ?? []) {
      if (o.templateIndex === templateIndex) sel++;
    }
  }
  template.selectedCount = sel;
}

export interface GrowSnapshot {
  batch: InstancedUploadBatch;
  oldBuf: GPUBuffer;
  oldRte: InstancedRteDeltaStream;
  oldData: ArrayBuffer;
  oldCount: number;
  oldCap: number;
  oldAnchors: Float64Array;
  oldMatTrans: Float32Array;
  oldAnchorsView: Float64Array;
  oldMatTransView: Float32Array;
  oldBounds: InstancedTemplateGPU['bounds'];
  oldMaxOccRadius: number;
}

interface GrowRecord extends GrowSnapshot {
  nextBuf: GPUBuffer;
  nextRte: InstancedRteDeltaStream;
  state: 'pending' | 'rejected';
}

const pendingGrows = new WeakMap<InstancedTemplateGPU, GrowRecord[]>();
const pendingAppends = new WeakMap<GPUBuffer, number>();

export function drainPendingGrows(template: InstancedTemplateGPU): void {
  const queue = pendingGrows.get(template);
  if (!queue) return;
  pendingGrows.delete(template);
  for (const g of queue) {
    g.oldBuf.destroy();
    destroyRteLocal(g.oldRte);
  }
}

export function adjustPendingAppends(buf: GPUBuffer, delta: number): void {
  const next = (pendingAppends.get(buf) ?? 0) + delta;
  if (next > 0) pendingAppends.set(buf, next);
  else pendingAppends.delete(buf);
}

/** True when `oldBuf` still has an unconfirmed grow or GPU append pending, so a later grow must copy from CPU `data`. */
export function hasPendingBacking(template: InstancedTemplateGPU, oldBuf: GPUBuffer): boolean {
  return (pendingGrows.get(template)?.length ?? 0) > 0 || (pendingAppends.get(oldBuf) ?? 0) > 0;
}

/** True when `batch` already owns a pending grow on `template` (whose rollback will discard the new buffer). */
export function hasPendingGrowInBatch(template: InstancedTemplateGPU, batch: InstancedUploadBatch): boolean {
  return pendingGrows.get(template)?.some((g) => g.batch === batch) ?? false;
}

/**
 * Enqueue a pending grow record for `template` and register confirm/reject hooks on `snap.batch`.
 * - Confirming record `k` retires and destroys all predecessors `0..k` because `nextBuf` holds the full prefix.
 * - Rejecting a non-tail record marks it `'rejected'` while keeping its `oldBuf` alive until the newer grow settles.
 * - Rejecting the tail unwinds all contiguous rejected records back to the earliest rejected record's `oldBuf`.
 */
export function registerPendingGrow(
  host: InstanceUploadHost,
  slot: KeyedSlotState,
  template: InstancedTemplateGPU,
  cpu: KeyedCpuState,
  snap: GrowSnapshot,
  next: KeyedSlotBacking,
): void {
  const rec: GrowRecord = { ...snap, nextBuf: next.instanceBuffer, nextRte: next.rteDeltas, state: 'pending' };
  let queue = pendingGrows.get(template);
  if (!queue) {
    queue = [];
    pendingGrows.set(template, queue);
  }
  queue.push(rec);

  const onConfirm = (): void => {
    const q = pendingGrows.get(template);
    if (!q) return;
    if (host.instancedTemplates[slot.templateIndex] !== template) { drainPendingGrows(template); return; }
    const idx = q.indexOf(rec);
    if (idx < 0) return;
    const retired = q.splice(0, idx + 1);
    if (q.length === 0) pendingGrows.delete(template);
    for (const g of retired) { g.oldBuf.destroy(); destroyRteLocal(g.oldRte); }
  };

  const onReject = (): void => {
    const q = pendingGrows.get(template);
    if (!q) return;
    if (host.instancedTemplates[slot.templateIndex] !== template) { drainPendingGrows(template); return; }
    const idx = q.indexOf(rec);
    if (idx < 0) return;
    rec.state = 'rejected';
    if (idx !== q.length - 1) return;
    let restored: GrowRecord | undefined;
    while (q.length > 0 && q[q.length - 1]!.state === 'rejected') {
      const popped = q.pop()!;
      popped.nextBuf.destroy();
      destroyRteLocal(popped.nextRte);
      restored = popped;
    }
    if (q.length === 0) pendingGrows.delete(template);
    if (!restored) return;
    template.instanceBuffer = restored.oldBuf;
    template.rteDeltas = restored.oldRte;
    template.instanceCount = restored.oldCount;
    template.canonicalAnchors = cpu.canonicalAnchors = restored.oldAnchorsView;
    cpu.canonicalMatrixTranslations = restored.oldMatTransView;
    cpu.instanceData = restored.oldData;
    template.bounds = restored.oldBounds;
    template.maxOccRadius = restored.oldMaxOccRadius;
    Object.assign(slot, { capacity: restored.oldCap, anchors: restored.oldAnchors, matrixTranslations: restored.oldMatTrans });
    pruneTemplateOccurrences(host, slot.templateIndex, restored.oldCount * INSTANCE_STRIDE_BYTES);
    recomputeSelectedCount(host, slot.templateIndex, template);
    host.bumpPickGeometryRevision?.();
  };

  snap.batch.onGpuConfirmed.push(onConfirm);
  snap.batch.onSubmitFailed.push(onReject);
  snap.batch.onGpuRejected.push(onReject);
}
