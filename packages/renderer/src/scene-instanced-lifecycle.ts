/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { DecodedInstancedShard, MeshData } from '@ifc-lite/geometry';
import { getGpuCodecFor } from './gpu-codec-loader.js';
import { createStaticGpuBuffer } from './gpu-static-upload.js';
import { prepareInstancedRender } from './instanced-render.js';
import { createInstancedRteDeltaStream } from './instanced-rte.js';
import type { ModelTranslations } from './model-translation.js';
import type { ReleasedMembershipHooks } from './released-template-membership.js';
import { engageGpuInstancePool, type SceneInstancePool } from './scene-gpu-instancing.js';
import { materializeInstances } from './scene-instance-materialization.js';
import type { InstanceSuppression } from './scene-instance-suppression.js';
import { destroyInstancedTemplateGpu, type InstancedOccurrence, type InstancedTemplateCpu, type InstancedTemplateGPU } from './scene-instance-types.js';
import { uploadInstancedTemplate } from './scene-instance-upload.js';
import { applyInstancedOccurrenceOverride, type SceneInstancedAppearanceState } from './scene-instanced-appearance.js';
import type { KeyedInstancing } from './scene-keyed-instancing.js';
import type { BoundingBox } from './scene-raycaster.js';
import type { SceneSnapshotLifecycle } from './scene-snapshot-lifecycle.js';
import type { Scene } from './scene.js';

export interface SceneInstancedLifecycleHost {
  readonly scene: Scene;
  instancedTemplates: (InstancedTemplateGPU | undefined)[];
  liveInstancedTemplates: InstancedTemplateGPU[];
  instancedDevice?: GPUDevice;
  instancedSelectedItemExpressId?: number;
  instancedSelectedItemId?: number;
  instancedGhostDirty: boolean;
  instancedOverrideColors: ReadonlyMap<number, readonly [number, number, number, number]> | null;
  instancedHasTransparent: boolean;
  instancedGhostTransparent: boolean;
  lastInstancedVisibilityVersion: number;
  instancedVisibilityDirty: boolean;
  readonly instancedVisible: boolean;
  readonly instancedTemplateCpu: (InstancedTemplateCpu | undefined)[];
  readonly keyedInstancing: KeyedInstancing;
  readonly instanceSuppression: InstanceSuppression;
  readonly releasedMembership?: ReleasedMembershipHooks;
  readonly instancePool: SceneInstancePool;
  readonly tombstonedTemplates: Set<number>;
  readonly instancedEntityMap: Map<number, InstancedOccurrence[]>;
  readonly instancedSelected: Set<number>;
  readonly instancedHidden: Set<number>;
  readonly instancedOverridden: Set<number>;
  readonly instancedGhosted: Map<number, number>;
  readonly meshDataMap: Map<number, MeshData[]>;
  readonly boundingBoxes: Map<number, BoundingBox>;
  readonly modelTranslations: ModelTranslations;
  readonly clearEpoch: number;
  readonly instancedAppearance: SceneInstancedAppearanceState;
  readonly snapshots: Pick<SceneSnapshotLifecycle, 'directHiddenModelIndices'>;
  readonly geometryReleased: boolean;
  readonly finalizeInProgress: boolean;
  readonly streamingFragmentsLength: number;
  readonly pendingBatchKeysSize: number;
  onGeometryChanged(): void;
  bumpInstancedEntityRevision(): void;
  bumpPickGeometryRevision(): void;
  refreshLiveInstancedTemplates(): void;
  writeInstanceFlags(device: GPUDevice, eid: number): void;
  trackCodecDevice(device: GPUDevice): void;
}

/**
 * Recompute `boundingBoxes[eid]` from exactly `occurrences` (REPLACING any
 * existing entry rather than unioning into it), reading each occurrence's
 * template-local AABB + packed instance matrix the same way
 * `unionInstancedWorldAabb` does at upload time. Used when a model-level
 * template removal (`removeInstancedTemplatesForModel`) prunes some but not
 * all of a shared id's occurrences — a plain union only ever grows, so it
 * cannot shrink to reflect occurrences that no longer exist. Deletes the
 * entry outright if no surviving occurrence has a finite local box (#2073).
 */
function recomputeInstancedWorldAabb(host: SceneInstancedLifecycleHost, eid: number, occurrences: InstancedOccurrence[]): void {
  let minX = Infinity, minY = Infinity, minZ = Infinity;
  let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
  let any = false;
  for (const occ of occurrences) {
    const cpu = host.instancedTemplateCpu[occ.templateIndex];
    if (!cpu || !Number.isFinite(cpu.localMin[0])) continue;
    const dv = new DataView(cpu.instanceData);
    const [lmnx, lmny, lmnz] = cpu.localMin;
    const [lmxx, lmxy, lmxz] = cpu.localMax;
    const b = occ.byteOffset;
    const m0 = dv.getFloat32(b + 0, true), m1 = dv.getFloat32(b + 4, true), m2 = dv.getFloat32(b + 8, true);
    const m4 = dv.getFloat32(b + 16, true), m5 = dv.getFloat32(b + 20, true), m6 = dv.getFloat32(b + 24, true);
    const m8 = dv.getFloat32(b + 32, true), m9 = dv.getFloat32(b + 36, true), m10 = dv.getFloat32(b + 40, true);
    const m12 = dv.getFloat32(b + 48, true), m13 = dv.getFloat32(b + 52, true), m14 = dv.getFloat32(b + 56, true);
    for (let c = 0; c < 8; c++) {
      const x = (c & 1) ? lmxx : lmnx, y = (c & 2) ? lmxy : lmny, z = (c & 4) ? lmxz : lmnz;
      const wx = m0 * x + m4 * y + m8 * z + m12;
      const wy = m1 * x + m5 * y + m9 * z + m13;
      const wz = m2 * x + m6 * y + m10 * z + m14;
      if (wx < minX) minX = wx; if (wy < minY) minY = wy; if (wz < minZ) minZ = wz;
      if (wx > maxX) maxX = wx; if (wy > maxY) maxY = wy; if (wz > maxZ) maxZ = wz;
    }
    any = true;
  }
  if (any) {
    host.boundingBoxes.set(eid, { min: { x: minX, y: minY, z: minZ }, max: { x: maxX, y: maxY, z: maxZ } });
  } else {
    host.boundingBoxes.delete(eid);
  }
}

/** Free every instanced template owned by `modelIndex`, pruning occurrences and updating shared bounds (#2073). */
export function removeInstancedTemplatesForModelIn(host: SceneInstancedLifecycleHost, modelIndex: number): number {
  host.keyedInstancing.removeModel(modelIndex);
  if (host.instanceSuppression.forgetModel(modelIndex)) {
    host.bumpInstancedEntityRevision();
    host.onGeometryChanged();
  }
  host.releasedMembership?.drop(host.scene, modelIndex);
  const freed = new Set<number>();
  for (let i = 0; i < host.instancedTemplates.length; i++) {
    const t = host.instancedTemplates[i];
    if (!t || t.modelIndex !== modelIndex) continue;
    destroyInstancedTemplateGpu(t, host.instancePool.removeTemplate(i, t.instanceCount)); // keeps a base mesh other pool group members draw
    host.instancedTemplates[i] = undefined;
    host.instancedTemplateCpu[i] = undefined;
    freed.add(i);
  }
  if (freed.size === 0) return 0;
  for (const slot of freed) host.tombstonedTemplates.delete(slot);
  host.bumpPickGeometryRevision();

  for (const [eid, occurrences] of host.instancedEntityMap) {
    const kept = occurrences.filter((o) => !freed.has(o.templateIndex));
    if (kept.length === occurrences.length) continue;
    host.instancePool.removeOccurrences(occurrences.length - kept.length);
    if (kept.length > 0) {
      host.instancedEntityMap.set(eid, kept);
      // Shared id: some occurrences survive in another model. The cached box
      // is a union that also covered the freed occurrences — recompute it
      // from exactly the survivors rather than leave it oversized.
      recomputeInstancedWorldAabb(host, eid, kept);
      continue;
    }
    // Last occurrence gone: the id is no longer instanced at all.
    host.instancedEntityMap.delete(eid);
    host.bumpInstancedEntityRevision();
    host.instancedSelected.delete(eid);
    host.instancedHidden.delete(eid);
    host.instancedOverridden.delete(eid);
    // Only drop the cached box when the id has no flat geometry either — a
    // mixed id's box is owned by the flat-removal path (removeMeshesForEntity),
    // which clears it on its own schedule.
    if (!host.meshDataMap.has(eid)) {
      host.boundingBoxes.delete(eid);
    }
  }

  host.refreshLiveInstancedTemplates();
  // Occurrence population changed → force the next visibility pass to
  // recompute rather than early-return on an unchanged id set.
  host.lastInstancedVisibilityVersion = -1;
  host.instancedVisibilityDirty = true;
  return freed.size;
}

/** Upload an already-decoded IFNS instancing shard for `modelIndex`, preserving late selection/override state. */
export function addInstancedShardIn(
  host: SceneInstancedLifecycleHost,
  device: GPUDevice,
  shard: DecodedInstancedShard,
  modelIndex = 0,
): void {
  if (shard.instances.some((instance) => host.instanceSuppression.owns(instance.entityId))) {
    throw new Error('Cannot append geometry to a retained appearance occurrence');
  }
  host.instancedDevice = device; // cached for per-instance selection/overlay writeBuffer
  host.bumpPickGeometryRevision();
  const prepared = prepareInstancedRender(shard);
  if (host.instancePool.wantsEngage(prepared.reduce((n, t) => n + t.instanceCount, 0))) {
    engageGpuInstancePool(host.scene, device); // a requested pool crossed its threshold
  }
  // Selected ids whose occurrences arrived in THIS shard (selection recorded
  // before the shard streamed in) — their flags are written after upload.
  const lateSelectedEids = new Set<number>();
  // Same for COLOUR (#3890): an override is recorded against ids with no
  // occurrence yet, and nothing consulted it when they arrived. The viewer's
  // catch-up cannot cover this — a shard-only streaming event never moves the
  // geometry counter it keys on.
  const lateOverriddenEids = new Set<number>();
  const late = { selected: lateSelectedEids, overridden: lateOverriddenEids };
  // Keyed records (global instance plan) join one model-wide slot per key; the rest upload one template each.
  // Keyed slots and the GPU instance pool are separate opt-ins; with the pool on, records upload as before.
  const keyedEligible = !!shard.templateKeys && !host.instancePool.enabled
    && host.modelTranslations.get(modelIndex).every((v) => v === 0) && !host.modelTranslations.getYaw(modelIndex);
  const routed = host.keyedInstancing.route(shard, prepared, modelIndex, keyedEligible);
  const previousSize = host.instancedEntityMap.size;
  host.trackCodecDevice(device);
  const batch = host.instancePool.enabled
    ? undefined
    : getGpuCodecFor(device)?.inst(device, createStaticGpuBuffer, createInstancedRteDeltaStream);
  const epoch = host.clearEpoch;
  if (batch) {
    host.instancePool.trackUpload(batch, () => {
      if (epoch === host.clearEpoch && device === host.instancedDevice && host.instancePool.wantsEngage(0)) {
        engageGpuInstancePool(host.scene, device);
        host.scene.requestRenderAfterInstanceRecovery?.();
      }
    });
  }
  try {
    for (const keyed of routed.keyed) host.keyedInstancing.append(host.scene, device, keyed, modelIndex, late, batch);
    for (const t of routed.plain) uploadInstancedTemplate(host.scene, device, t, modelIndex, late, batch);
    batch?.finish();
  } catch (err) {
    batch?.abort();
    throw err;
  } finally {
    if (host.instancedEntityMap.size !== previousSize) host.bumpInstancedEntityRevision();
  }
  host.refreshLiveInstancedTemplates();
  // Write the selected flag for ids whose occurrences arrived after the
  // selection was recorded (idempotent for their pre-existing occurrences),
  // so the highlight shows on late-streamed geometry too.
  for (const eid of lateSelectedEids) {
    host.writeInstanceFlags(device, eid);
  }
  // Paint ids whose override predates their occurrences.
  for (const eid of lateOverriddenEids) {
    applyInstancedOccurrenceOverride(host.instancedAppearance, device, eid);
  }
  // New occurrences default to flags=0 (visible). Force the next setInstancedVisibility
  // to recompute so an already-active isolate/hide also applies to geometry that
  // streamed in after the visibility was set. X-Ray needs the same: new
  // occurrences of an already-ghosted id arrive at their uploaded, solid
  // colour, and the ghost set's membership has not changed to reveal it.
  host.instancedVisibilityDirty = true;
  host.instancedGhostDirty = true;
}

/** Drawn templates holding an occurrence of `expressId` (optionally scoped to `modelIndex`, #5745). */
export function getInstancedTemplatesOfIn(host: SceneInstancedLifecycleHost, expressId: number, modelIndex?: number): InstancedTemplateGPU[] {
  if (!host.instancedVisible) return [];
  const hidden = host.snapshots.directHiddenModelIndices();
  return [...new Set((host.instancedEntityMap.get(expressId) ?? []).map((o) => o.templateIndex))].flatMap((s) => {
    const t = host.instancedTemplates[s];
    return t && (!hidden || !hidden.has(t.modelIndex)) && (modelIndex === undefined || t.modelIndex === modelIndex) ? [t] : [];
  });
}

/** Retain one model-owned occurrence for reversible appearance replacement. */
export function retainInstancedOccurrenceIn(host: SceneInstancedLifecycleHost, expressId: number, modelIndex: number) {
  const occurrences = host.instancedEntityMap.get(expressId);
  if (
    host.geometryReleased || host.finalizeInProgress || host.streamingFragmentsLength
    || host.pendingBatchKeysSize || !occurrences?.length
    || occurrences.some((o) => host.instancedTemplates[o.templateIndex]?.modelIndex !== modelIndex
      || !host.instancedTemplateCpu[o.templateIndex]?.positions.length)
  ) {
    throw new Error('Appearance requires resident instances owned by the specified model');
  }
  return host.instanceSuppression.acquire(expressId, modelIndex);
}

/** Yield visible instanced occurrence descriptors for snapping. */
export function* snapOccurrencesIn(host: SceneInstancedLifecycleHost) {
  if (!host.instancedVisible) return;
  const hidden = host.snapshots.directHiddenModelIndices();
  for (const [expressId, occurrences] of host.instancedEntityMap) {
    for (const location of occurrences) {
      const template = host.instancedTemplateCpu[location.templateIndex];
      yield template && !host.instanceSuppression.has(expressId) && !hidden?.has(host.instancedTemplates[location.templateIndex]?.modelIndex ?? -1)
        ? { expressId, template, location } : null;
    }
  }
}

/** Lazily materialize per-occurrence world-space MeshData for an instanced entity. */
export function getInstancedMeshDataPiecesIn(
  host: SceneInstancedLifecycleHost,
  expressId: number,
  excludeModels?: ReadonlySet<number> | null,
): MeshData[] | undefined {
  const occ = host.instancedEntityMap.get(expressId);
  if (!occ || occ.length === 0 || host.instanceSuppression.has(expressId)) return undefined;
  const kept = excludeModels ? occ.filter((o) => !excludeModels.has(host.instancedTemplates[o.templateIndex]?.modelIndex ?? -1)) : occ;
  return kept.length > 0 ? materializeInstances(expressId, kept, host.instancedTemplateCpu) : undefined;
}

/** Destroy every GPU-instanced template's buffers and reset all instanced bookkeeping. */
export function destroyAllInstancedTemplatesIn(host: SceneInstancedLifecycleHost): void {
  for (const it of host.instancedTemplates) {
    if (it) destroyInstancedTemplateGpu(it);
  }
  host.instancedTemplates = [];
  host.liveInstancedTemplates = [];
  host.instancedTemplateCpu.length = 0;
  host.keyedInstancing.clear();
  host.instancePool.reset();
  host.instanceSuppression.forget();
  if (host.instancedEntityMap.size) host.bumpInstancedEntityRevision();
  host.instancedEntityMap.clear();
  host.bumpPickGeometryRevision();
  host.instancedSelected.clear();
  host.instancedSelectedItemExpressId = host.instancedSelectedItemId = undefined;
  host.instancedHidden.clear();
  host.tombstonedTemplates.clear();
  host.instancedOverridden.clear();
  host.instancedGhosted.clear();
  host.instancedGhostDirty = false;
  host.instancedOverrideColors = null;
  host.instancedHasTransparent = false;
  host.instancedGhostTransparent = false;
  // Force the next setInstancedVisibility to recompute against fresh state.
  host.lastInstancedVisibilityVersion = -1;
  host.instancedVisibilityDirty = false;
  host.instancedDevice = undefined;
}
