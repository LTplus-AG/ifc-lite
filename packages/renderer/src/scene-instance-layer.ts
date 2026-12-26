/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * GPU-instancing layer of `Scene`: template upload and removal, occurrence
 * queries, per-instance selection / visibility / colour / ghosting, and the
 * instanced CPU geometry release. State lives in scene-core.ts.
 */

import { SceneCore, sceneCodecDevices } from './scene-core.js';
import type { InstancedTemplateGPU } from './scene-instance-types.js';
import { EMPTY_INSTANCED_CLASH_SNAPSHOT, iterateInstancedPieces, type InstancedClashSnapshot } from './scene-instance-materialization.js';
import type { SceneInstancedPiece } from './scene-contents.js';
import type { MeshData, DecodedInstancedShard } from '@ifc-lite/geometry';
import type { BoundingBox } from './scene-raycaster.js';
import {
  bumpTemplateSelectedCount as bumpTemplateSelectedCountIn, setInstancedColorOverrides as setInstancedColorOverridesIn,
  setInstancedGhosting as setInstancedGhostingIn, setInstancedSelection as setInstancedSelectionIn,
  setInstancedVisibility as setInstancedVisibilityIn, writeInstanceColor as writeInstanceColorIn,
  writeInstanceFlags as writeInstanceFlagsIn, writeOriginalInstanceColors as writeOriginalInstanceColorsIn,
} from './scene-instanced-appearance.js';
import type { GpuInstancePool } from './gpu-instance-pool.js';
import type { GpuInstancingStats } from './scene-gpu-instancing.js';
import {
  addInstancedShardIn, destroyAllInstancedTemplatesIn, getInstancedMeshDataPiecesIn, getInstancedTemplatesOfIn,
  removeInstancedTemplatesForModelIn, retainInstancedOccurrenceIn, snapOccurrencesIn,
  type SceneInstancedLifecycleBridge,
} from './scene-instanced-lifecycle.js';
import { releaseInstanceVertices } from './scene-model-translation.js';
import { unionInstancedWorldAabb as unionInstanceBounds } from './scene-instance-bounds.js';
import { worldAabbFromPieces } from './scene-geometry.js';

const EMPTY_INSTANCED_TEMPLATES: readonly InstancedTemplateGPU[] = [];

export abstract class SceneInstanceLayer extends SceneCore {
  hasKeyedTemplates(): boolean { return this.keyedInstancing.receivedKeyedShards; } // the global instance plan applied to a model here
  *iterateInstancedPieces(): IterableIterator<SceneInstancedPiece> { if (!this.geometryReleased) yield* iterateInstancedPieces(this.instancedEntityMap, this.instancedTemplateCpu, this.instanceSuppression); }

  /** Re-upload moved templates' records and anchors into the GPU pool (radii are rigid-invariant). */
  refreshPoolTemplates(slots: Iterable<number>): void { this.instancePool.refresh(slots, this.instancedTemplateCpu); }

  /**
   * Request the GPU-driven pool (`gpu-instance-pool.ts`): it engages once a load holds `minOccurrences` instanced
   * occurrences (`scene-gpu-instancing.ts`). Call before geometry streams in; refused while templates exist.
   */
  setGpuInstancing(enabled: boolean, minOccurrences?: number): boolean { return this.instancePool.setEnabled(enabled, this.instancedEntityMap.size > 0 || this.liveInstancedTemplates.length > 0, minOccurrences); }
  getInstancingStats(): GpuInstancingStats & { occurrences: number; templates: number } { return { ...this.instancePool.stats(), occurrences: [...this.instancedEntityMap.values()].reduce((n, occurrences) => n + occurrences.length, 0), templates: this.liveInstancedTemplates.length }; }
  /** GPU pool: keep the hovered entity's occurrences past the contribution cull (hover outline). */
  setGpuPoolHover(id: number | null, model?: number): void { this.instancePool.setHover(id === null ? undefined : this.instancedEntityMap.get(id), (loc) => model === undefined || this.instancedTemplates[loc.templateIndex]?.modelIndex === model); }

  /** The GPU-driven instance pool, or null when the per-template path is active. */
  getGpuInstancePool(): GpuInstancePool | null { return this.instancePool.pool; }

  /** Device recovery: pooled templates restore with stand-in records. */
  gpuInstancePoolEnabled(): boolean { return this.instancePool.enabled && this.instancePool.pool !== null; }

  /** Device recovery: rebuild the pool on the replacement device (`SceneInstancePool.rebuild`). */
  dropGpuInstancePool(): void { this.instancePool.disable(); this.instancedVisibilityDirty = true; this.instancedHidden.clear(); } // the per-template path from here on
  rebuildGpuInstancePool(device: GPUDevice, radiiBySlot: ReadonlyMap<number, Float32Array>): void {
    this.instancePool.rebuild(device, this.instancedTemplates, this.instancedTemplateCpu, this.instancedEntityMap, radiiBySlot);
    this.instancedVisibilityDirty = true;
  }

  setInstancedVisible(visible: boolean): void {
    if (this.instancedVisible === visible) return;
    this.instancedVisible = visible;
    this.bumpPickGeometryRevision();
  }

  /** GPU-instancing templates for the renderer's instanced draw pass. Empty when
   *  hidden (Types view mode) so the draw loop skips it. */
  getInstancedTemplates(): readonly InstancedTemplateGPU[] {
    if (!this.instancedVisible) return EMPTY_INSTANCED_TEMPLATES;
    return this.snapshots.filterVisibleInstanced(this.liveInstancedTemplates);
  }

  /** Rebuild the compacted live-template view after a slot add/remove. */
  refreshLiveInstancedTemplates(): void {
    const live: InstancedTemplateGPU[] = [];
    const hasPool = this.instancePool.pool !== null;
    for (const t of this.instancedTemplates) {
      if (t && (hasPool || t.poolGroup === undefined)) live.push(t);
    }
    this.liveInstancedTemplates = live;
  }

  /** Model indices that currently own at least one instanced template. Unlike
   *  `getInstancedTemplates()` this ignores the Types-view visibility toggle —
   *  hiding the pass does not change who owns what. */
  getInstancedModelIndices(): number[] {
    const seen = new Set<number>();
    for (const t of this.instancedTemplates) {
      if (t) seen.add(t.modelIndex);
    }
    return [...seen];
  }

  /** Set by a release that emptied a template, until none is left: without one, asking on every pointer move costs nothing. */
  private holdsReleasedInstances = false;

  /** Model indices of which a CPU release emptied instanced templates. They stay empty when another
   *  model's geometry clears the released state of the scene as a whole. Empty can only mean released:
   *  neither upload path (`uploadInstancedTemplate`, `KeyedInstancing.route`) keeps a template that has no vertices. */
  getReleasedInstanceModelIndices(): number[] {
    if (!this.holdsReleasedInstances) return [];
    const seen = new Set<number>();
    this.instancedTemplateCpu.forEach((cpu) => { if (cpu?.positions.length === 0) seen.add(cpu.modelIndex); });
    this.holdsReleasedInstances = seen.size > 0;
    return [...seen];
  }

  /**
   * Free every instanced template owned by `modelIndex`: destroy exactly its
   * own vertex/index/instance buffers, blank its slots (leaving holes, so no
   * other model's `templateIndex` shifts), prune its occurrences from
   * `instancedEntityMap`, and drop the per-id selection/hidden/override
   * bookkeeping for ids that lost their LAST occurrence. Express ids shared
   * with another model — the federated case before id offsetting — keep the
   * surviving model's occurrences.
   *
   * `boundingBoxes` bookkeeping (#2073, #15027): an id that ALSO owns flat
   * geometry has its box recomputed from its surviving flat pieces when its
   * last instanced occurrence is pruned (dropping the removed occurrence's
   * extent without losing the flat box). An
   * instanced-only id that loses its last occurrence has nothing left to keep
   * a cached box for, so its entry is dropped — otherwise bbox-raycast and
   * `getBounds()` (post geometry-release) keep finding/sizing an element that
   * no longer has geometry. An id that keeps SOME occurrences (the shared,
   * federated case) has its box recomputed from just the survivors, not left
   * as the stale union that also covered the freed model's occurrences.
   *
   * Returns the number of templates removed (0 for an unknown model, which is a
   * no-op).
   */
  removeInstancedTemplatesForModel(modelIndex: number): number {
    return removeInstancedTemplatesForModelIn(this, SceneInstanceLayer.lifecycleBridge, modelIndex);
  }

  /**
   * Decode a per-batch IFNS instancing shard (`processGeometryBatchInstanced`)
   * and upload its templates for GPU-instanced drawing. Each unique geometry
   * becomes a slot-0 vertex buffer (28-byte pos+norm+entityId, matching the flat
   * layout — the per-vertex entityId is a 0 placeholder; vs_instanced reads the
   * per-occurrence id) + index buffer, plus a slot-1 per-instance buffer (mat4 +
   * entityId + rgba) already composed in the WebGL Y-up frame
   * (`prepareInstancedRender` folds the Z-up→Y-up swap). No-op on a non-shard or
   * empty payload. Idempotent only in the sense of "append" — call clear() to
   * reset on a new model.
   *
   * Takes an ALREADY-DECODED shard (the worker/main layer that receives the raw
   * IFNS bytes owns `decodeInstancedShard`), so this module keeps only a
   * type-only dependency on @ifc-lite/geometry and the Scene stays focused on
   * GPU upload. `upcoming`: opaque occurrences known to follow (`SceneContents`).
   */
  addInstancedShard(device: GPUDevice, shard: DecodedInstancedShard, modelIndex = 0, upcoming = 0): void {
    addInstancedShardIn(this, SceneInstanceLayer.lifecycleBridge, device, shard, modelIndex, upcoming);
  }
  unionInstancedWorldAabb(eid: number, dv: DataView, matOffset: number, anchors: Float64Array, lmnx: number, lmny: number, lmnz: number, lmxx: number, lmxy: number, lmxz: number): { minX: number; minY: number; minZ: number; maxX: number; maxY: number; maxZ: number } {
    if (!this.boundingBoxes.has(eid) && this.meshDataMap.has(eid)) this.flatBoundsUnfolded.add(eid);
    return unionInstanceBounds(this.boundingBoxes, eid, dv, matOffset, anchors, lmnx, lmny, lmnz, lmxx, lmxy, lmxz);
  }
  /** Drawn templates holding an occurrence of `expressId` (in `modelIndex` if given), for the hover outline (#5745). */
  getInstancedTemplatesOf(expressId: number, modelIndex?: number): InstancedTemplateGPU[] {
    return getInstancedTemplatesOfIn(this, SceneInstanceLayer.lifecycleBridge, expressId, modelIndex);
  }
  /** True when `expressId` has a GPU-instanced occurrence. */
  isInstancedEntity(expressId: number): boolean {
    return this.instancedEntityMap.has(expressId);
  }
  /** Retain one model-owned occurrence for reversible appearance replacement. */
  retainInstancedOccurrence(expressId: number, modelIndex: number) {
    return retainInstancedOccurrenceIn(this, expressId, modelIndex);
  }

  /** All instanced occurrence express_ids (for CPU consumers that enumerate geometry,
   *  e.g. the raycast-engine and exporters). */
  *getInstancedEntityIds(drawnPassOnly = false): IterableIterator<number> {
    if (drawnPassOnly && !this.instancedVisible) return;
    for (const id of this.instancedEntityMap.keys()) if (!this.instanceSuppression.has(id)) yield id;
  }

  getInstancedEntityRevision(): number { return this.instancedEntityRevision; }

  /** Number of distinct GPU-instanced entities. O(1) — for size heuristics
   *  (e.g. the orbit-pivot raycast skip) that must not miss instanced-heavy
   *  models where the flat mesh/batch census reads deceptively small. */
  getInstancedEntityCount(): number {
    return this.instancedEntityMap.size;
  }

  /** Materialize EVERY instanced occurrence as world-space MeshData. Transient + not
   *  retained — for one-shot full-geometry consumers (glTF / IFC5 export) that must
   *  include the instanced occurrences absent from geometryResult.meshes. Returns []
   *  when no instanced data is loaded or after geometry release (templates freed). */
  getAllInstancedMeshData(): MeshData[] { return Array.from(this.iterateInstancedMeshData()); }
  protected *iterateInstancedMeshData(): IterableIterator<MeshData> {
    for (const eid of this.instancedEntityMap.keys()) {
      const pieces = this.getInstancedMeshDataPieces(eid);
      if (pieces) yield* pieces;
    }
  }

  /** World-space AABB for an instanced occurrence (union over its occurrences),
   *  or null if not instanced. Populated at upload time, so this is O(1). */
  getInstancedEntityBounds(expressId: number): BoundingBox | null {
    if (!this.instancedEntityMap.has(expressId) || this.instanceSuppression.has(expressId)) return null;
    return this.boundingBoxes.get(expressId) ?? null;
  }

  /** The flat pieces' box while `getInstancedEntityBounds` still leaves it out: a later `getEntityBoundingBox`
   *  folds it in without a new revision. Reads only. */
  getUnfoldedFlatBounds(expressId: number): BoundingBox | null {
    return this.flatBoundsUnfolded.has(expressId) ? worldAabbFromPieces(this.meshDataMap.get(expressId), expressId) : null;
  }

  snapOccurrences() {
    return snapOccurrencesIn(this, SceneInstanceLayer.lifecycleBridge);
  }

  /** Lazily materialize per-occurrence world-space MeshData for an instanced entity (not retained). */
  getInstancedMeshDataPieces(expressId: number, excludeModels?: ReadonlySet<number> | null): MeshData[] | undefined {
    return getInstancedMeshDataPiecesIn(this, expressId, excludeModels);
  }
  getInstancedClashSnapshot(): InstancedClashSnapshot { return this.geometryReleased ? EMPTY_INSTANCED_CLASH_SNAPSHOT : { templates: this.instancedTemplateCpu, entityMap: this.instancedEntityMap, isSuppressed: (id: number) => this.instanceSuppression.has(id) }; }
  getVisibleInstancedMeshDataPieces(expressId: number): MeshData[] | undefined { return this.getInstancedMeshDataPieces(expressId, this.snapshots.directHiddenModelIndices()); }

  /**
   * Per-instance SELECTION: highlight the occurrences of `expressIds` by setting
   * their flag byte (bit 0) and clearing the previously-selected ones. The shader
   * (vs_instanced -> fs_main) applies the blue highlight per occurrence, so no
   * re-draw is needed. No-op until a shard has been uploaded.
   * #4382: when the item filter is set, only that expressId's matching-itemId
   * occurrences get the selected bit; every other selected id stays whole-product. */
  setInstancedSelection(expressIds: ReadonlySet<number>, itemFilterExpressId?: number, itemFilterItemId?: number): void {
    setInstancedSelectionIn(this.instancedAppearance, expressIds, itemFilterExpressId, itemFilterItemId);
  }

  /** Keep each template's selectedCount in sync with selection flips so the
   *  render loop can exempt templates with selected occurrences from
   *  contribution culling (the highlight must not vanish on the user's focus). */
  protected bumpTemplateSelectedCount(eid: number, delta: number): void {
    bumpTemplateSelectedCountIn(this.instancedAppearance, eid, delta);
  }

  /**
   * Per-instance VISIBILITY (hide / isolate): set the hidden flag bit on occurrences
   * that should not render, mirroring the flat path's hiddenIds/isolatedIds filter.
   * The shader discards hidden occurrences in BOTH the render and pick passes, so they
   * neither draw nor are pickable. `isolatedIds != null` means "show only these"; any
   * occurrence not in the set is hidden. Diffed so an unchanged visibility set is a
   * no-op (no writeBuffer). No-op until a shard has been uploaded.
   */
  setInstancedVisibility(
    hiddenIds: ReadonlySet<number> | null | undefined,
    isolatedIds: ReadonlySet<number> | null | undefined,
  ): void {
    setInstancedVisibilityIn(this.instancedAppearance, hiddenIds, isolatedIds);
  }

  /**
   * Per-instance COLOUR OVERRIDE (lens / IDS / compare / 4D): patch the colour
   * bytes of the affected occurrences in place; occurrences dropped from the map
   * are restored to their original colour. Pass null/empty to clear all.
   */
  setInstancedColorOverrides(
    overrides: ReadonlyMap<number, readonly [number, number, number, number]> | null,
  ): void {
    setInstancedColorOverridesIn(this.instancedAppearance, overrides);
  }

  /** True when an active colour override made some instanced occurrence translucent,
   *  so the renderer should run the transparent instanced sub-pass. */
  hasTransparentInstances(): boolean {
    return this.instancedHasTransparent || this.instancedGhostTransparent;
  }

  /**
   * True when the opaque instanced pass's fragment discards can fire: an
   * occurrence carries the hidden bit (hide/isolate, an appearance
   * suppression, or a deleted entity's tombstone) or is translucent (the
   * opacity routing). While false the renderer may draw that pass with the
   * discard-free shader (opaque-draw-variants.ts). Conservative: any retained
   * suppression counts, and a tombstone keeps the discard path until its
   * model's templates are removed (slots are not reclaimed).
   */
  instancedMayDiscard(): boolean {
    return this.instancedHidden.size > 0 || this.tombstonedTemplates.size > 0 || this.instanceSuppression.retained || this.hasTransparentInstances();
  }

  /**
   * Per-instance X-RAY GHOSTING: fade every instanced occurrence outside
   * `ghostExceptIds` to `ghostAlpha`, leaving the excepted set and the current
   * selection solid.
   *
   * The instanced pass used to receive only the hide and isolate sets, so
   * ghosting stopped at the flat geometry: on a model whose facade is
   * instanced, X-Ray left a solid facade in front of a ghosted interior
   * (#2606). The Cesium world view had already started doing this correctly
   * (#2591), which is what surfaced the gap.
   *
   * Composes with colour overrides instead of clobbering them: a deliberate
   * one stays solid (`isDeliberateOverride`, #13209), and restoring re-applies
   * the override rather than the original colour. The two channels share the
   * instance colour bytes, so whichever wrote last would otherwise win.
   *
   * `ghostExceptIds == null` means no X-Ray: everything ghosted is restored.
   */
  setInstancedGhosting(
    ghostExceptIds: ReadonlySet<number> | null | undefined,
    selectedIds: ReadonlySet<number> | null | undefined,
    ghostAlpha: number,
    overrides?: ReadonlyMap<number, number> | null, // per-element alphas (#13179); an entry beats the ghost alpha, as on the flat path
  ): void {
    setInstancedGhostingIn(this.instancedAppearance, ghostExceptIds, selectedIds, ghostAlpha, overrides);
  }

  writeInstanceFlags(device: GPUDevice, eid: number, directOnly = false, tombstone = false): void {
    writeInstanceFlagsIn(this.instancedAppearance, device, eid, directOnly, tombstone);
  }

  /** Package-internal: invoked via SceneRecoveryHost / PoolEngageHost. */
  writeInstanceColor(
    device: GPUDevice,
    eid: number,
    rgba: readonly [number, number, number, number],
  ): void {
    writeInstanceColorIn(this.instancedAppearance, device, eid, rgba);
  }

  /** Package-internal: invoked via SceneRecoveryHost / PoolEngageHost. */
  writeOriginalInstanceColors(device: GPUDevice, eid: number, alpha: number): void {
    writeOriginalInstanceColorsIn(this.instancedAppearance, device, eid, alpha);
  }

  /**
   * Destroy every GPU-instanced template's buffers and reset all instanced
   * bookkeeping, regardless of owning model. Shared by `clear()` (full reset)
   * — `clearFlatGeometry()` deliberately does NOT call this, so a reshape
   * that still has models present can retain their instanced geometry
   * (#2073).
   */
  protected destroyAllInstancedTemplates(): void {
    destroyAllInstancedTemplatesIn(this, SceneInstanceLayer.lifecycleBridge);
  }

  private releaseInstanceCpu(): void {
    if (releaseInstanceVertices(this.instancedTemplateCpu)) this.holdsReleasedInstances = true;
    this.instancePool.releaseCpuGeometry();
  }

  /** Keep occurrence transforms, drop template vertices: the pool's draw groups held the same arrays (#11373). */
  releaseInstancedCpuGeometry(): void {
    const pool = this.instancePool.pool, epoch = this.clearEpoch;
    if (pool?.isValidationPending || this.instancePool.isFallbackPending) {
      this.deferredInstancedCpuReleaseEpoch = epoch;
      if (pool?.isValidationPending) {
        void pool.validationDone.then((ok) => {
          if (ok && this.deferredInstancedCpuReleaseEpoch === epoch && epoch === this.clearEpoch && this.instancePool.pool === pool) {
            this.deferredInstancedCpuReleaseEpoch = null;
            this.releaseInstanceCpu();
          }
        }).catch(() => { /* swallow-ok: pool validation settles boolean; guard against mock rejection */ });
      }
      return;
    }
    this.deferredInstancedCpuReleaseEpoch = null;
    this.releaseInstanceCpu();
  }
  /** Complete a deferred CPU release after successful pool-rejection fallback reconstruction. */
  completeDeferredInstancedCpuRelease(): void {
    if (this.deferredInstancedCpuReleaseEpoch !== this.clearEpoch) return;
    this.deferredInstancedCpuReleaseEpoch = null;
    this.releaseInstanceCpu();
  }

  // The lifecycle helpers' view of the non-public state.
  private static readonly lifecycleBridge: SceneInstancedLifecycleBridge = {
    tombstonedTemplates: (s) => s.tombstonedTemplates,
    onGeometryChanged: (s) => { s.geometryChanges.changed(); },
    bumpInstancedEntityRevision: (s) => { s.instancedEntityRevision++; },
    setCodecDevice: (s, device) => { sceneCodecDevices.set(s, device); },
    instancedVisible: (s) => s.instancedVisible,
    instancedAppearance: (s) => s.instancedAppearance,
    setInstancedGhostDirty: (s, v) => { s.instancedGhostDirty = v; },
    setLastInstancedVisibilityVersion: (s, v) => { s.lastInstancedVisibilityVersion = v; },
    clearInstancedSelectedItem: (s) => { s.instancedSelectedItemExpressId = s.instancedSelectedItemId = undefined; },
    setInstancedGhostTransparent: (s, v) => { s.instancedGhostTransparent = v; },
  };
}
