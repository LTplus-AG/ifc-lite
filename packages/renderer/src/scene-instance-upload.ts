/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * GPU upload of one prepared instanced template and the registration of its
 * occurrences, shared by `Scene.addInstancedShard` (one template per shard
 * record) and the model-wide keyed slots (`scene-keyed-instancing.ts`).
 */

import { createStaticGpuBuffer } from './gpu-static-upload.js';
import { occurrenceSphereRadius } from './gpu-instance-pool.js';
import { destroyTemplateBuffer, poolStandInBuffer, poolStandInDeltas } from './gpu-instance-groups.js';
import { getGpuCodecFor, type InstancedUploadBatch } from './gpu-codec-loader.js';
import type { SceneInstancePool } from './scene-gpu-instancing.js';
import { createInstancedRteDeltaStream, invalidateInstancedRteDeltas, type InstancedRteDeltaStream } from './instanced-rte.js';
import {
  foldOccurrenceWorldBox,
  INSTANCE_COLOR_OFFSET,
  INSTANCE_FINISH_FLAGS_MASK,
  INSTANCE_FLAGS_OFFSET,
  INSTANCE_STRIDE_BYTES,
  type InstancedRenderTemplate,
} from './instanced-render.js';
import type { ModelTranslations } from './model-translation.js';
import type { BoundingBox } from './scene-raycaster.js';
import { unionInstancedWorldAabb } from './scene-instance-bounds.js';
import type { InstancedOccurrence, InstancedTemplateCpu, InstancedTemplateGPU } from './scene-instance-types.js';

/** The Scene state an instanced upload writes. */
export interface InstanceUploadHost {
  instancedTemplates: (InstancedTemplateGPU | undefined)[];
  instancedTemplateCpu: (InstancedTemplateCpu | undefined)[];
  instancedEntityMap: Map<number, InstancedOccurrence[]>;
  instancedSelected: Set<number>;
  instancedOverrideColors: ReadonlyMap<number, readonly [number, number, number, number]> | null;
  boundingBoxes: Map<number, BoundingBox>;
  meshDataMap?: ReadonlyMap<number, unknown>;
  flatBoundsUnfolded?: Set<number>;
  modelTranslations: ModelTranslations;
  instancePool: SceneInstancePool;
  bumpPickGeometryRevision?(): void;
  requestRenderAfterInstanceRecovery?(): void;
  reportInstanceRecoveryFailure?(error: unknown): void;
  completeDeferredInstancedCpuRelease?(): void;
  clearEpoch?: number;
}

/** Ids whose selection or colour override predates occurrences an upload added. */
export interface LateInstanceIds {
  selected: Set<number>;
  overridden: Set<number>;
}

/**
 * Interleave a template's local positions + normals into the 28-byte
 * (pos3f + norm3f + entityId u32) vertex layout the instanced pipeline's slot 0
 * expects. entityId is a 0 placeholder (vs_instanced ignores it); normals may
 * be shorter/absent on degenerate meshes and default to 0.
 */
export function interleaveTemplateVertices(positions: Float32Array, normals: Float32Array): ArrayBuffer {
  const vcount = Math.floor(positions.length / 3);
  const vtx = new ArrayBuffer(vcount * 28);
  const vf = new Float32Array(vtx);
  for (let i = 0; i < vcount; i++) {
    const o = i * 7;
    vf[o + 0] = positions[i * 3 + 0];
    vf[o + 1] = positions[i * 3 + 1];
    vf[o + 2] = positions[i * 3 + 2];
    vf[o + 3] = i * 3 + 0 < normals.length ? normals[i * 3 + 0] : 0;
    vf[o + 4] = i * 3 + 1 < normals.length ? normals[i * 3 + 1] : 0;
    vf[o + 5] = i * 3 + 2 < normals.length ? normals[i * 3 + 2] : 0;
  }
  return vtx;
}

/** Template-local AABB, used to derive per-occurrence world AABBs cheaply. */
export function templateLocalBox(positions: Float32Array): { min: [number, number, number]; max: [number, number, number] } {
  let lmnx = Infinity, lmny = Infinity, lmnz = Infinity;
  let lmxx = -Infinity, lmxy = -Infinity, lmxz = -Infinity;
  for (let i = 0; i < positions.length; i += 3) {
    const x = positions[i], y = positions[i + 1], z = positions[i + 2];
    if (x < lmnx) lmnx = x; if (y < lmny) lmny = y; if (z < lmnz) lmnz = z;
    if (x > lmxx) lmxx = x; if (y > lmxy) lmxy = y; if (z > lmxz) lmxz = z;
  }
  return { min: [lmnx, lmny, lmnz], max: [lmxx, lmxy, lmxz] };
}

/**
 * Upload one shard template as its own slot (slots are stable identities,
 * never recycled) and register its occurrences. Empty geometry or no
 * occurrences: nothing.
 */
export function uploadInstancedTemplate(
  host: InstanceUploadHost,
  device: GPUDevice,
  t: InstancedRenderTemplate,
  modelIndex: number,
  late: LateInstanceIds,
  batch?: InstancedUploadBatch,
): void {
  if (Math.floor(t.positions.length / 3) === 0 || t.indices.length === 0 || t.instanceCount === 0) return;
  // instanceBuffer is already the interleaved mat4 + entityId + rgba block
  // (INSTANCE_STRIDE_BYTES per occurrence) from prepareInstancedRender.
  host.modelTranslations.placeInstances(t.instanceBuffer, modelIndex, INSTANCE_STRIDE_BYTES, t.canonicalAnchors, t.canonicalMatrixTranslations);
  // GPU pool: it holds the records and every pass draws from it, so no per-template records or delta stream (stand-ins keep the shape).
  const pooled = host.instancePool.enabled;
  const uploadRecords = () => createStaticGpuBuffer(device, new Uint8Array(t.instanceBuffer, 0, t.instanceCount * INSTANCE_STRIDE_BYTES), GPUBufferUsage.VERTEX);
  const commit = (vertexBuffer: GPUBuffer, indexBuffer: GPUBuffer, instanceBuffer: GPUBuffer, rteDeltas: InstancedRteDeltaStream): { templateIndex: number; template: InstancedTemplateGPU } => {
    let pool: ReturnType<typeof host.instancePool.ensure>, poolBase = -1, poolRadii: Float32Array | null = null;
    try {
      pool = host.instancePool.ensure(device);
      if (pool && (poolBase = pool.allocate(t.instanceCount)) >= 0) poolRadii = new Float32Array(t.instanceCount).fill(Infinity);
      if (pooled && poolBase < 0) {
        instanceBuffer = uploadRecords();
        rteDeltas = createInstancedRteDeltaStream(device, t.instanceCount);
      }
    } catch (err) {
      vertexBuffer.destroy(); indexBuffer.destroy(); destroyTemplateBuffer(instanceBuffer);
      invalidateInstancedRteDeltas(rteDeltas); destroyTemplateBuffer(rteDeltas.buffer);
      throw err;
    }
    const templateIndex = host.instancedTemplates.length;
    const template: InstancedTemplateGPU = {
      modelIndex, vertexBuffer, indexBuffer, indexCount: t.indices.length, instanceBuffer, instanceCount: t.instanceCount,
      canonicalAnchors: t.canonicalAnchors, rteDeltas, bounds: null, maxOccRadius: 0, selectedCount: 0,
    };
    host.instancedTemplates[templateIndex] = template;
    const box = templateLocalBox(t.positions);
    // Retain the compact CPU geometry + the packed instance records (mat4 per
    // occurrence) so CPU consumers can reach instanced geometry without a full
    // per-occurrence MeshData each. These are references into the decoded shard.
    // Slot-assigned because release empties the CPU array while GPU slots live on; push would misalign them.
    host.instancedTemplateCpu[templateIndex] = {
      modelIndex, positions: t.positions, normals: t.normals, indices: t.indices, instanceData: t.instanceBuffer,
      canonicalAnchors: t.canonicalAnchors, canonicalMatrixTranslations: t.canonicalMatrixTranslations,
      localMin: box.min, localMax: box.max,
    };
    registerInstancedOccurrences(host, templateIndex, template, t, 0, box.min, box.max, late, poolBase, poolRadii);
    if (pool && poolRadii) {
      host.instancePool.addTemplate(pool, templateIndex, poolBase, template, host.instancedTemplateCpu[templateIndex]!, poolRadii);
    }
    return { templateIndex, template };
  };
  const codec = !pooled && batch && getGpuCodecFor(device);
  if (codec) return codec.tpl(device, host, t, undefined, batch, createStaticGpuBuffer, createInstancedRteDeltaStream, commit);
  const vertexBuffer = createStaticGpuBuffer(device, interleaveTemplateVertices(t.positions, t.normals), GPUBufferUsage.VERTEX);
  let indexBuffer: GPUBuffer | undefined, instanceBuffer: GPUBuffer | undefined, rteDeltas: InstancedRteDeltaStream;
  try {
    indexBuffer = createStaticGpuBuffer(device, t.indices, GPUBufferUsage.INDEX);
    instanceBuffer = pooled ? poolStandInBuffer(device) : uploadRecords();
    rteDeltas = pooled ? poolStandInDeltas(device) : createInstancedRteDeltaStream(device, t.instanceCount);
  } catch (error) { vertexBuffer.destroy(); indexBuffer?.destroy(); if (instanceBuffer) destroyTemplateBuffer(instanceBuffer); throw error; }
  commit(vertexBuffer, indexBuffer, instanceBuffer, rteDeltas);
}

/**
 * Register occurrences `t` as records `firstSlot..` of slot `templateIndex`.
 *
 * Maps each occurrence's express_id -> (template, byte offset, original
 * colour) so selection (flag byte) + lens/IDS overlays (colour bytes) can patch
 * individual occurrences via writeBuffer without a re-upload. Also folds each
 * occurrence's world AABB (template local box × its mat4) into boundingBoxes so
 * getEntityBoundingBox + the CPU raycast-bounds path (BCF anchors,
 * large/released-model picking, frame-selection) see instanced geometry.
 * (Templates with no finite local box — empty geometry — are skipped.)
 */
export function registerInstancedOccurrences(
  host: InstanceUploadHost,
  templateIndex: number,
  template: InstancedTemplateGPU,
  t: InstancedRenderTemplate,
  firstSlot: number,
  localMin: readonly [number, number, number],
  localMax: readonly [number, number, number],
  late: LateInstanceIds,
  poolBase = -1,
  poolRadii: Float32Array | null = null,
): void {
  const [lmnx, lmny, lmnz] = localMin;
  const [lmxx, lmxy, lmxz] = localMax;
  const cdv = new DataView(t.instanceBuffer);
  const haveBox = Number.isFinite(lmnx);
  for (let i = 0; i < t.instanceCount; i++) {
    const byteOffset = i * INSTANCE_STRIDE_BYTES;
    const eid = t.entityIds[i];
    const originalColor: [number, number, number, number] = [
      cdv.getFloat32(byteOffset + INSTANCE_COLOR_OFFSET, true),
      cdv.getFloat32(byteOffset + INSTANCE_COLOR_OFFSET + 4, true),
      cdv.getFloat32(byteOffset + INSTANCE_COLOR_OFFSET + 8, true),
      cdv.getFloat32(byteOffset + INSTANCE_COLOR_OFFSET + 12, true),
    ];
    let arr = host.instancedEntityMap.get(eid);
    if (!arr) {
      arr = [];
      host.instancedEntityMap.set(eid, arr);
    }
    // #2985; no id column or the 0 sentinel ⇒ none. ASSIGNED, never conditionally spread: ONE object shape for records that outlive the shard.
    arr.push({
      templateIndex, byteOffset: (firstSlot + i) * INSTANCE_STRIDE_BYTES, originalColor, itemId: t.itemIds?.[i] || undefined, appearanceStyleId: t.appearanceStyleIds?.[i] || undefined,
      finishBits: (cdv.getUint32(byteOffset + INSTANCE_FLAGS_OFFSET, true) & INSTANCE_FINISH_FLAGS_MASK) >>> 0,
      poolIndex: poolBase >= 0 ? poolBase + i : -1,
    });
    // A shard can stream in AFTER a selection was recorded (its ids may exist
    // in earlier shards or the flat path). setInstancedSelection diffs by id and
    // would early-return on the unchanged set, so seed the late occurrences
    // here: count them for the contribution-cull exemption and remember the id
    // to write its selected flag after the upload.
    if (host.instancedSelected.has(eid)) {
      template.selectedCount++;
      late.selected.add(eid);
    }
    if (host.instancedOverrideColors?.has(eid)) late.overridden.add(eid);
    if (haveBox) {
      if (!host.boundingBoxes.has(eid) && host.meshDataMap?.has(eid)) host.flatBoundsUnfolded?.add(eid);
      const w = unionInstancedWorldAabb(host.boundingBoxes, eid, cdv, byteOffset, t.canonicalAnchors, lmnx, lmny, lmnz, lmxx, lmxy, lmxz);
      // Fold the occurrence's world box into the template's cull metadata
      // (union bounds + largest occurrence bounding-sphere radius) for the
      // per-frame instanced frustum/contribution culls. Non-finite boxes
      // poison the template so it fails OPEN (never culled).
      foldOccurrenceWorldBox(template, w);
      if (poolRadii) poolRadii[i] = occurrenceSphereRadius(w, t.canonicalAnchors, i);
    }
  }
}

export interface StagedPoolFallback {
  slot: number;
  template: InstancedTemplateGPU;
  vertexBuffer?: GPUBuffer;
  indexBuffer?: GPUBuffer;
  instanceBuffer: GPUBuffer;
  rteDeltas: InstancedRteDeltaStream;
}

export interface ConfirmedPoolFallback {
  staged: StagedPoolFallback[];
  destroyAll(): void;
  /** Resolves null when WebGPU confirms every staged allocation; otherwise the validation/OOM error. */
  confirmed: Promise<GPUError | Error | null>;
}

/**
 * Atomically stage per-template GPU buffers needed to exit a rejected GPU
 * instance pool under WebGPU out-of-memory + validation error scopes, so
 * neither synchronous throws nor asynchronous OOM leave invalid buffers live.
 */
export function stagePoolFallbackTemplates(host: InstanceUploadHost, device: GPUDevice): ConfirmedPoolFallback {
  const ownedBase = new Set<GPUBuffer>();
  for (const t of host.instancedTemplates) {
    if (t && t.poolGroup === undefined) ownedBase.add(t.vertexBuffer);
  }
  const allocated: GPUBuffer[] = [];
  const staged: StagedPoolFallback[] = [];
  const destroyAll = () => { for (const buf of allocated) buf.destroy(); };
  device.pushErrorScope('out-of-memory');
  device.pushErrorScope('validation');
  let syncError: unknown = null;
  try {
    for (let slot = 0; slot < host.instancedTemplates.length; slot++) {
      const t = host.instancedTemplates[slot], cpu = host.instancedTemplateCpu[slot];
      if (!t || t.poolGroup === undefined) continue;
      if (!cpu) throw new Error('Missing CPU template state during GPU instance pool fallback');
      let vertexBuffer: GPUBuffer | undefined;
      let indexBuffer: GPUBuffer | undefined;
      if (ownedBase.has(t.vertexBuffer)) {
        if (cpu.positions.length === 0 || cpu.indices.length === 0) {
          throw new Error('Template vertex geometry was released before decoupling shared GPU buffers');
        }
        vertexBuffer = createStaticGpuBuffer(device, new Uint8Array(interleaveTemplateVertices(cpu.positions, cpu.normals)), GPUBufferUsage.VERTEX);
        allocated.push(vertexBuffer);
        indexBuffer = createStaticGpuBuffer(device, cpu.indices, GPUBufferUsage.INDEX);
        allocated.push(indexBuffer);
      } else {
        ownedBase.add(t.vertexBuffer);
      }
      const instanceBuffer = createStaticGpuBuffer(device, new Uint8Array(cpu.instanceData, 0, t.instanceCount * INSTANCE_STRIDE_BYTES), GPUBufferUsage.VERTEX);
      allocated.push(instanceBuffer);
      const rteDeltas = createInstancedRteDeltaStream(device, t.instanceCount);
      allocated.push(rteDeltas.buffer);
      staged.push({ slot, template: t, vertexBuffer, indexBuffer, instanceBuffer, rteDeltas });
    }
  } catch (err) {
    syncError = err;
    destroyAll();
  }
  // Pop both scopes immediately before awaiting so no other caller's scope is consumed.
  const scopes = Promise.all([device.popErrorScope(), device.popErrorScope()]);
  if (syncError !== null) {
    void scopes.catch(() => { /* swallow-ok: balance scopes after synchronous allocation throw */ });
    throw syncError;
  }
  const confirmed = scopes.then(
    ([validation, memory]) => validation ?? memory ?? null,
    (err: unknown) => (err instanceof Error ? err : new Error(String(err))),
  );
  return { staged, destroyAll, confirmed };
}

/** Commit confirmed staged fallback buffers onto live templates, freeing any orphaned by concurrent model removal. */
function commitStagedPoolFallback(host: InstanceUploadHost, staged: readonly StagedPoolFallback[]): void {
  const liveRefs = new Map<GPUBuffer, number>();
  for (const t of host.instancedTemplates) if (t) liveRefs.set(t.vertexBuffer, (liveRefs.get(t.vertexBuffer) ?? 0) + 1);
  for (const s of staged) {
    const t = host.instancedTemplates[s.slot];
    if (t !== s.template) {
      s.vertexBuffer?.destroy(); s.indexBuffer?.destroy();
      s.instanceBuffer.destroy(); s.rteDeltas.buffer.destroy();
      continue;
    }
    t.poolGroup = undefined;
    if (s.vertexBuffer) {
      const oldVb = t.vertexBuffer, oldIb = t.indexBuffer;
      const rem = (liveRefs.get(oldVb) ?? 1) - 1;
      liveRefs.set(oldVb, rem);
      t.vertexBuffer = s.vertexBuffer; t.indexBuffer = s.indexBuffer!;
      if (rem <= 0) { oldVb.destroy(); oldIb.destroy(); }
    }
    destroyTemplateBuffer(t.instanceBuffer);
    destroyTemplateBuffer(t.rteDeltas.buffer);
    t.instanceBuffer = s.instanceBuffer;
    t.rteDeltas = s.rteDeltas;
  }
  for (const list of host.instancedEntityMap.values()) for (const loc of list) loc.poolIndex = undefined;
}

/**
 * Confirm staged fallback buffers via WebGPU error scopes, then sync any concurrent
 * CPU transform/lane edits, commit, and restore appearance under the device-recovery guard.
 */
export function runConfirmedPoolFallback(
  host: InstanceUploadHost & { instancedDevice?: GPUDevice; instancedVisibilityDirty: boolean; refreshLiveInstancedTemplates(): void },
  device: GPUDevice,
  restoreAppearance: () => void,
): void {
  const epoch = host.clearEpoch ?? 0;
  let fallback: ConfirmedPoolFallback;
  try { fallback = stagePoolFallbackTemplates(host, device); } catch (err) {
    host.instancePool.disable(); host.refreshLiveInstancedTemplates();
    console.error('[Scene] GPU instance pool fallback allocation failed; routing to device recovery:', err);
    host.reportInstanceRecoveryFailure?.(err); return;
  }
  const token = host.instancePool.beginFallbackStaging();
  host.instancePool.disable(); host.refreshLiveInstancedTemplates();
  void fallback.confirmed.then((scopeError) => {
    host.instancePool.endFallbackStaging(token);
    const stale = (host.clearEpoch ?? 0) !== epoch || (host.instancedDevice !== undefined && host.instancedDevice !== device);
    if (scopeError || stale) {
      fallback.destroyAll();
      if (scopeError && !stale) {
        console.error('[Scene] GPU instance pool fallback allocation failed asynchronously; routing to device recovery:', scopeError);
        host.reportInstanceRecoveryFailure?.(scopeError);
      }
      return;
    }
    try {
      for (const s of fallback.staged) {
        if (host.instancedTemplates[s.slot] !== s.template) continue;
        const cpu = host.instancedTemplateCpu[s.slot];
        if (cpu) device.queue.writeBuffer(s.instanceBuffer, 0, new Uint8Array(cpu.instanceData, 0, s.template.instanceCount * INSTANCE_STRIDE_BYTES));
        invalidateInstancedRteDeltas(s.rteDeltas);
      }
    } catch (err) {
      fallback.destroyAll();
      console.error('[Scene] GPU instance pool fallback transform sync failed; routing to device recovery:', err);
      host.reportInstanceRecoveryFailure?.(err); return;
    }
    commitStagedPoolFallback(host, fallback.staged);
    try { restoreAppearance(); } catch (err) {
      host.refreshLiveInstancedTemplates();
      console.error('[Scene] GPU instance pool fallback appearance restore failed; routing to device recovery:', err);
      host.reportInstanceRecoveryFailure?.(err); return;
    }
    host.instancedVisibilityDirty = true; host.refreshLiveInstancedTemplates();
    host.completeDeferredInstancedCpuRelease?.(); host.requestRenderAfterInstanceRecovery?.();
  }).catch((err: unknown) => {
    host.instancePool.endFallbackStaging(token);
    console.error('[Scene] GPU instance pool fallback confirmation failed; routing to device recovery:', err);
    host.reportInstanceRecoveryFailure?.(err);
  });
}
