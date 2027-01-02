/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { DecodedInstancedShard, MeshData } from '@ifc-lite/geometry';
import { getGpuCodecFor } from './gpu-codec-loader.js';
import { createStaticGpuBuffer } from './gpu-static-upload.js';
import { prepareInstancedRender } from './instanced-render.js';
import { createInstancedRteDeltaStream } from './instanced-rte.js';
import { engageGpuInstancePool, recoverGpuInstancePoolRejection } from './scene-gpu-instancing.js';
import { materializeInstances } from './scene-instance-materialization.js';
import { destroyInstancedTemplateGpu, type InstancedOccurrence, type InstancedTemplateGPU } from './scene-instance-types.js';
import { uploadInstancedTemplate } from './scene-instance-upload.js';
import { applyInstancedOccurrenceOverride, type SceneInstancedAppearanceState } from './scene-instanced-appearance.js';
import { unionBox } from './released-entity-bounds.js';
import { worldAabbFromPieces } from './scene-geometry.js';
import type { SceneInstanceLayer } from './scene-instance-layer.js';

export interface SceneInstancedLifecycleBridge {
  instancedVisible(scene: SceneInstanceLayer): boolean;
  tombstonedTemplates(scene: SceneInstanceLayer): Set<number>;
  instancedAppearance(scene: SceneInstanceLayer): SceneInstancedAppearanceState;
  setInstancedGhostDirty(scene: SceneInstanceLayer, value: boolean): void;
  setLastInstancedVisibilityVersion(scene: SceneInstanceLayer, version: number): void;
  clearInstancedSelectedItem(scene: SceneInstanceLayer): void;
  setInstancedGhostTransparent(scene: SceneInstanceLayer, value: boolean): void;
  onGeometryChanged(scene: SceneInstanceLayer): void;
  bumpInstancedEntityRevision(scene: SceneInstanceLayer): void;
  setCodecDevice(scene: SceneInstanceLayer, device: GPUDevice): void;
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
function recomputeInstancedWorldAabb(scene: SceneInstanceLayer, eid: number, occurrences: InstancedOccurrence[]): void {
  let minX = Infinity, minY = Infinity, minZ = Infinity;
  let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
  let any = false;
  for (const occ of occurrences) {
    const cpu = scene.instancedTemplateCpu[occ.templateIndex];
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
    scene.boundingBoxes.set(eid, { min: { x: minX, y: minY, z: minZ }, max: { x: maxX, y: maxY, z: maxZ } });
  } else {
    scene.boundingBoxes.delete(eid);
  }
}

/** Free every instanced template owned by `modelIndex`, pruning occurrences and updating shared bounds (#2073). */
export function removeInstancedTemplatesForModelIn(scene: SceneInstanceLayer, bridge: SceneInstancedLifecycleBridge, modelIndex: number): number {
  scene.keyedInstancing.removeModel(modelIndex);
  scene.modelTranslations.setInstanceFrame(modelIndex, null); // placed nothing but these; a next upload sets its own (#14862)
  if (scene.instanceSuppression.forgetModel(modelIndex)) {
    bridge.bumpInstancedEntityRevision(scene);
    bridge.onGeometryChanged(scene);
  }
  scene.releasedMembership?.drop(scene, modelIndex);
  const freed = new Set<number>();
  let vertexRefCounts: Map<GPUBuffer, number> | undefined;
  for (let i = 0; i < scene.instancedTemplates.length; i++) {
    const t = scene.instancedTemplates[i];
    if (!t || t.modelIndex !== modelIndex) continue;
    if (!vertexRefCounts) {
      vertexRefCounts = new Map();
      for (const other of scene.instancedTemplates) {
        if (other) vertexRefCounts.set(other.vertexBuffer, (vertexRefCounts.get(other.vertexBuffer) ?? 0) + 1);
      }
    }
    const remaining = (vertexRefCounts.get(t.vertexBuffer) ?? 1) - 1;
    vertexRefCounts.set(t.vertexBuffer, remaining);
    const destroyGeometry = scene.instancePool.removeTemplate(i, t.instanceCount) && remaining <= 0;
    destroyInstancedTemplateGpu(t, destroyGeometry); // keeps a base mesh other templates draw
    scene.instancedTemplates[i] = undefined;
    scene.instancedTemplateCpu[i] = undefined;
    freed.add(i);
  }
  if (freed.size === 0) return 0;
  const tombstoned = bridge.tombstonedTemplates(scene);
  for (const slot of freed) tombstoned.delete(slot);
  scene.bumpPickGeometryRevision();

  for (const [eid, occurrences] of scene.instancedEntityMap) {
    const kept = occurrences.filter((o) => !freed.has(o.templateIndex));
    if (kept.length === occurrences.length) continue;
    scene.instancePool.removeOccurrences(occurrences.length - kept.length);
    if (kept.length > 0) {
      scene.instancedEntityMap.set(eid, kept);
      // Shared id: some occurrences survive in another model. The cached box
      // is a union that also covered the freed occurrences — recompute it
      // from exactly the survivors rather than leave it oversized.
      recomputeInstancedWorldAabb(scene, eid, kept);
      if (scene.meshDataMap.has(eid) && scene.boundingBoxes.has(eid)) {
        scene.flatBoundsUnfolded.add(eid);
      } else {
        scene.flatBoundsUnfolded.delete(eid);
        const releasedFlat = !scene.meshDataMap.has(eid) ? scene.modelTranslations.releasedEntityBounds(eid) : undefined;
        if (releasedFlat) {
          const current = scene.boundingBoxes.get(eid);
          scene.boundingBoxes.set(eid, current ? unionBox(current, releasedFlat) : releasedFlat);
        }
      }
      continue;
    }
    // Last occurrence gone: the id is no longer instanced at all.
    scene.instancedEntityMap.delete(eid);
    bridge.bumpInstancedEntityRevision(scene);
    scene.instancedSelected.delete(eid);
    scene.instancedHidden.delete(eid);
    scene.instancedOverridden.delete(eid);
    // Drop the removed occurrence's contribution: recompute from surviving flat
    // pieces (or released flat bounds after CPU release) when present, or drop
    // the cached box when instanced-only (#2073, #15027).
    scene.flatBoundsUnfolded.delete(eid);
    const flatPieces = scene.meshDataMap.get(eid);
    const validFlat = flatPieces?.filter((piece) => Boolean(piece?.positions || piece?.compact));
    const flatBox = validFlat && validFlat.length > 0
      ? worldAabbFromPieces(validFlat, eid)
      : (!flatPieces ? scene.modelTranslations.releasedEntityBounds(eid) : null);
    if (flatBox) {
      scene.boundingBoxes.set(eid, flatBox);
    } else if (!flatPieces) {
      scene.boundingBoxes.delete(eid);
    }
  }

  scene.refreshLiveInstancedTemplates();
  // Occurrence population changed → force the next visibility pass to
  // recompute rather than early-return on an unchanged id set.
  bridge.setLastInstancedVisibilityVersion(scene, -1);
  scene.instancedVisibilityDirty = true;
  return freed.size;
}

/** Upload an already-decoded IFNS instancing shard for `modelIndex`, preserving late selection/override state. */
export function addInstancedShardIn(
  scene: SceneInstanceLayer,
  bridge: SceneInstancedLifecycleBridge,
  device: GPUDevice,
  shard: DecodedInstancedShard,
  modelIndex = 0,
  upcoming = 0,
): void {
  if (shard.instances.some((instance) => scene.instanceSuppression.owns(instance.entityId))) {
    throw new Error('Cannot append geometry to a retained appearance occurrence');
  }
  scene.instancedDevice = device; // cached for per-instance selection/overlay writeBuffer
  scene.bumpPickGeometryRevision();
  const prepared = prepareInstancedRender(shard);
  scene.instancePool.setOnPipelineRejected((rejectedDevice) => recoverGpuInstancePoolRejection(scene, rejectedDevice));
  const incoming = prepared.reduce((n, t) => n + t.instanceCount, 0);
  if (scene.instancePool.wantsEngage(incoming, upcoming)) {
    engageGpuInstancePool(scene, device, upcoming); // a requested pool crossed its threshold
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
  const keyedEligible = !!shard.templateKeys && !scene.instancePool.enabled
    && scene.modelTranslations.get(modelIndex).every((v) => v === 0) && !scene.modelTranslations.getYaw(modelIndex)
    && !scene.modelTranslations.getInstanceFrame(modelIndex);
  const routed = scene.keyedInstancing.route(shard, prepared, modelIndex, keyedEligible);
  const previousSize = scene.instancedEntityMap.size;
  bridge.setCodecDevice(scene, device);
  const batch = scene.instancePool.enabled
    ? undefined
    : getGpuCodecFor(device)?.inst(device, createStaticGpuBuffer, createInstancedRteDeltaStream);
  const epoch = scene.clearEpoch;
  if (batch) {
    scene.instancePool.trackUpload(batch, () => {
      if (epoch === scene.clearEpoch && device === scene.instancedDevice && scene.instancePool.wantsEngage(0)) {
        engageGpuInstancePool(scene, device);
        scene.requestRenderAfterInstanceRecovery?.();
      }
    });
  }
  try {
    for (const keyed of routed.keyed) scene.keyedInstancing.append(scene, device, keyed, modelIndex, late, batch);
    for (const t of routed.plain) uploadInstancedTemplate(scene, device, t, modelIndex, late, batch);
    batch?.finish();
  } catch (err) {
    batch?.abort();
    throw err;
  } finally {
    if (scene.instancedEntityMap.size !== previousSize) bridge.bumpInstancedEntityRevision(scene);
  }
  scene.refreshLiveInstancedTemplates();
  // Write the selected flag for ids whose occurrences arrived after the
  // selection was recorded (idempotent for their pre-existing occurrences),
  // so the highlight shows on late-streamed geometry too.
  for (const eid of lateSelectedEids) {
    scene.writeInstanceFlags(device, eid);
  }
  // Paint ids whose override predates their occurrences.
  const appearance = bridge.instancedAppearance(scene);
  for (const eid of lateOverriddenEids) {
    applyInstancedOccurrenceOverride(appearance, device, eid);
  }
  // New occurrences default to flags=0 (visible). Force the next setInstancedVisibility
  // to recompute so an already-active isolate/hide also applies to geometry that
  // streamed in after the visibility was set. X-Ray needs the same: new
  // occurrences of an already-ghosted id arrive at their uploaded, solid
  // colour, and the ghost set's membership has not changed to reveal it.
  scene.instancedVisibilityDirty = true;
  bridge.setInstancedGhostDirty(scene, true);
}

/** Drawn templates holding an occurrence of `expressId` (optionally scoped to `modelIndex`, #5745). */
export function getInstancedTemplatesOfIn(scene: SceneInstanceLayer, bridge: SceneInstancedLifecycleBridge, expressId: number, modelIndex?: number): InstancedTemplateGPU[] {
  if (!bridge.instancedVisible(scene)) return [];
  const hidden = scene.snapshots.directHiddenModelIndices();
  const hasPool = scene.instancePool.pool !== null;
  return [...new Set((scene.instancedEntityMap.get(expressId) ?? []).map((o) => o.templateIndex))].flatMap((s) => {
    const t = scene.instancedTemplates[s];
    return t && (hasPool || t.poolGroup === undefined) && (!hidden || !hidden.has(t.modelIndex)) && (modelIndex === undefined || t.modelIndex === modelIndex) ? [t] : [];
  });
}

/** Retain one model-owned occurrence for reversible appearance replacement. */
export function retainInstancedOccurrenceIn(scene: SceneInstanceLayer, expressId: number, modelIndex: number) {
  const occurrences = scene.instancedEntityMap.get(expressId);
  if (
    scene.geometryReleased || scene.finalizeInProgress || scene.streamingFragments.length
    || scene.pendingBatchKeys.size || !occurrences?.length
    || occurrences.some((o) => scene.instancedTemplates[o.templateIndex]?.modelIndex !== modelIndex
      || !scene.instancedTemplateCpu[o.templateIndex]?.positions.length)
  ) {
    throw new Error('Appearance requires resident instances owned by the specified model');
  }
  return scene.instanceSuppression.acquire(expressId, modelIndex);
}

/** Yield visible instanced occurrence descriptors for snapping. */
export function* snapOccurrencesIn(scene: SceneInstanceLayer, bridge: SceneInstancedLifecycleBridge) {
  if (!bridge.instancedVisible(scene)) return;
  const hidden = scene.snapshots.directHiddenModelIndices();
  for (const [expressId, occurrences] of scene.instancedEntityMap) {
    for (const location of occurrences) {
      const template = scene.instancedTemplateCpu[location.templateIndex];
      yield template && !scene.instanceSuppression.has(expressId) && !hidden?.has(scene.instancedTemplates[location.templateIndex]?.modelIndex ?? -1)
        ? { expressId, template, location } : null;
    }
  }
}

/** Lazily materialize per-occurrence world-space MeshData for an instanced entity. */
export function getInstancedMeshDataPiecesIn(
  scene: SceneInstanceLayer,
  expressId: number,
  excludeModels?: ReadonlySet<number> | null,
): MeshData[] | undefined {
  const occ = scene.instancedEntityMap.get(expressId);
  if (!occ || occ.length === 0 || scene.instanceSuppression.has(expressId)) return undefined;
  const kept = excludeModels ? occ.filter((o) => !excludeModels.has(scene.instancedTemplates[o.templateIndex]?.modelIndex ?? -1)) : occ;
  return kept.length > 0 ? materializeInstances(expressId, kept, scene.instancedTemplateCpu) : undefined;
}

/** Destroy every GPU-instanced template's buffers and reset all instanced bookkeeping. */
export function destroyAllInstancedTemplatesIn(scene: SceneInstanceLayer, bridge: SceneInstancedLifecycleBridge): void {
  const oldTemplates = scene.instancedTemplates;
  scene.instancedTemplates = [];
  scene.liveInstancedTemplates = [];
  scene.instancedTemplateCpu.length = 0;
  scene.keyedInstancing.clear();
  scene.instanceSuppression.forget();
  if (scene.instancedEntityMap.size) bridge.bumpInstancedEntityRevision(scene);
  scene.instancedEntityMap.clear();
  scene.bumpPickGeometryRevision();
  scene.instancedSelected.clear();
  bridge.clearInstancedSelectedItem(scene);
  scene.instancedHidden.clear();
  bridge.tombstonedTemplates(scene).clear();
  scene.instancedOverridden.clear();
  scene.instancedGhosted.clear();
  bridge.setInstancedGhostDirty(scene, false);
  scene.instancedOverrideColors = null;
  scene.instancedHasTransparent = false;
  bridge.setInstancedGhostTransparent(scene, false);
  // Force the next setInstancedVisibility to recompute against fresh state.
  bridge.setLastInstancedVisibilityVersion(scene, -1);
  scene.instancedVisibilityDirty = false;
  scene.instancedDevice = undefined;

  let firstError: unknown;
  let hasError = false;
  const record = (err: unknown): void => {
    if (!hasError) { hasError = true; firstError = err; }
  };
  for (const it of oldTemplates) {
    if (!it) continue;
    try { destroyInstancedTemplateGpu(it); } catch (err) { record(err); }
  }
  try { scene.instancePool.reset(); } catch (err) { record(err); }
  if (hasError) throw firstError;
}
