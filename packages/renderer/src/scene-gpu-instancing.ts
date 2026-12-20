/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The scene's side of GPU-driven instancing (`gpu-instance-pool.ts`): whether
 * new instanced uploads go to the pool, the pool itself, its hide/isolate
 * bookkeeping, and its rebuild after device loss. Off by default; the scene
 * keeps its per-template path untouched while `pool` is null.
 *
 * Adaptive: switching it on only REQUESTS the pool. A load's templates stay on
 * the per-template path (keyed slots of the global instance plan included)
 * until its instanced occurrences reach `minOccurrences`; the pool then
 * engages and takes every uploaded template over (`engageGpuInstancePool`).
 * Below that, the pool's tables (244 B per occurrence against 120 B on the
 * per-template path) buy no frame time a user can see, so an ordinary model
 * allocates nothing.
 */
import { GpuInstancePool, occurrenceSphereRadius } from './gpu-instance-pool.js';
import { destroyTemplateBuffer, poolStandInBuffer, poolStandInDeltas, sameArray } from './gpu-instance-groups.js';
import { POOL_STATE_HOVER, POOL_STATE_ISOLATED, POOL_STATE_USER_HIDDEN } from './gpu-instance-cull.js';
import { INSTANCE_COLOR_OFFSET, INSTANCE_FLAGS_OFFSET, INSTANCE_STRIDE_BYTES } from './instanced-render.js';
import type { InstancedOccurrence, InstancedTemplateCpu, InstancedTemplateGPU } from './scene-instance-types.js';
import { restoreInstancedAppearance, type SceneRecoveryHost } from './scene-device-recovery.js';
import { createStaticGpuBuffer } from './gpu-static-upload.js';
import { createInstancedRteDeltaStream } from './instanced-rte.js';
import { interleaveTemplateVertices, type InstanceUploadHost } from './scene-instance-upload.js';

type Ids = ReadonlySet<number> | null | undefined;

/** `SceneInstancePool.stats`: the request, its engagement and the pool's tables. */
export type GpuInstancingStats = { requested: boolean; engaged: boolean; minOccurrences: number; seen: number } & ReturnType<GpuInstancePool['stats']>;

/**
 * Instanced occurrences a load needs before the requested pool engages. Picked
 * from the phase-2 PC measurements (`gpu-instancing-phase2.md`): the ordinary
 * models that gained nothing visible stay below it, Holter (frame cost -35%)
 * and the repetitive synthetic tiers cross it.
 */
const GPU_INSTANCING_MIN_OCCURRENCES = 16384;

/** A template that joined an existing draw group draws with the group's base mesh: drop its own copy. */
function shareGroupGeometry(pool: GpuInstancePool, t: InstancedTemplateGPU): void {
  const shared = t.poolGroup === undefined ? undefined : pool.groupGeometry(t.poolGroup);
  if (!shared || shared.vertexBuffer === t.vertexBuffer) return;
  t.vertexBuffer.destroy(); t.indexBuffer.destroy();
  t.vertexBuffer = shared.vertexBuffer; t.indexBuffer = shared.indexBuffer;
}

export class SceneInstancePool {
  private requested = false;
  private on = false;
  /** Occurrences a load needs before a requested pool engages (0: from the first upload). */
  private minOccurrences = GPU_INSTANCING_MIN_OCCURRENCES;
  /** Live instanced occurrences: uploads since the scene was last cleared, less removed templates'. */
  private seen = 0;
  private allocated = 0;
  get allocatedOccurrences(): number { return this.allocated; }
  removeOccurrences(count: number): void { this.seen = Math.max(0, this.seen - count); }
  /** The scene released its CPU geometry (templates can no longer be grouped), or the load would not fit the
   *  pool's device limits (`decline`): the pool does not engage until the scene is cleared. */
  private blocked = false;
  private current: GpuInstancePool | null = null;
  private onRejected?: (device: GPUDevice) => void;
  setOnPipelineRejected(cb: (device: GPUDevice) => void): void { this.onRejected = cb; }
  /** Hide/isolate inputs last applied (their own copies). */
  private hidden = new Set<number>();
  private hiddenModelPool = new Map<number, number>(); // poolIndex -> expressId hidden via direct snapshot model hide
  private isolated = new Set<number>();
  private pendingUploads = 0;
  private uploadGeneration = 0;
  /** Pool occurrence count when the sets above were applied (late shards need re-application). */
  private appliedRegistrations = 0;
  /** Pool indices carrying the HOVER bit. */
  private hovered: number[] = [];
  /** New instanced uploads go to the pool: requested and engaged. */
  get enabled(): boolean { return this.on; }

  /**
   * Request the pool (it engages at `minOccurrences`), or switch it off. Turning the pool
   * off would discard the records it owns, so changes are refused while templates exist.
   */
  setEnabled(enabled: boolean, hasTemplates: boolean, minOccurrences = GPU_INSTANCING_MIN_OCCURRENCES): boolean {
    minOccurrences = Number.isFinite(minOccurrences) ? Math.max(0, minOccurrences) : GPU_INSTANCING_MIN_OCCURRENCES;
    if (enabled === this.requested && minOccurrences === this.minOccurrences) return true;
    if (hasTemplates) {
      console.warn('[Scene] GPU-driven instancing can only change before instanced geometry loads; ignoring setGpuInstancing(' + enabled + ')');
      return false;
    }
    this.requested = enabled;
    this.minOccurrences = minOccurrences;
    this.reset(); // an emptied pool must not outlive the switch
    return true;
  }

  /**
   * Count `incoming` occurrences about to upload; true when they take a
   * requested, not yet engaged pool to its threshold (the caller then engages
   * it before uploading them, so they go straight to the pool).
   */
  wantsEngage(incoming: number): boolean {
    this.seen += incoming;
    this.allocated += incoming;
    return this.requested && !this.on && !this.blocked && this.pendingUploads === 0 && this.seen >= this.minOccurrences;
  }

  /** GPU rejection recovery must finish before a template can share its buffers. */
  trackUpload(batch: Pick<import('./gpu-codec-loader.js').InstancedUploadBatch, 'onGpuConfirmed' | 'onGpuRejected' | 'onSubmitFailed'>, onSettled: () => void): void {
    this.pendingUploads++;
    const generation = this.uploadGeneration;
    let settled = false;
    const settle = () => {
      if (settled || generation !== this.uploadGeneration) return;
      settled = true;
      if (--this.pendingUploads === 0) queueMicrotask(() => {
        if (generation === this.uploadGeneration && this.pendingUploads === 0) onSettled();
      });
    };
    // Registered first, so reverse-order rejection and submit failure run recovery before settling.
    batch.onGpuConfirmed.push(settle); batch.onGpuRejected.push(settle); batch.onSubmitFailed.push(settle);
  }

  /** The load would not fit the pool: stay on the per-template path, which draws every template, until a clear. */
  decline(): void { this.blocked = true; }

  /** A template's removal (model removal): its occurrences stop counting; true when its base mesh is free to destroy. */
  removeTemplate(slot: number, instanceCount: number): boolean {
    this.allocated = Math.max(0, this.allocated - instanceCount);
    return this.current?.removeTemplate(slot) ?? true;
  }

  /** GPU-driven instancing diagnostics: requested, engaged, occurrence ids, table capacity, draw groups. */
  stats(): GpuInstancingStats {
    return { requested: this.requested, engaged: this.on, minOccurrences: this.minOccurrences, seen: this.seen, ...(this.current?.stats() ?? { poolOccurrences: 0, poolCapacity: 0, poolGroups: 0 }) };
  }

  /** The scene released its CPU geometry: drop the pool's copies, and never engage a waiting pool after it. */
  releaseCpuGeometry(): void { this.blocked = true; this.current?.releaseCpuGeometry(); }

  /** A settled load: give the tables' growth slack back. */
  trim(): void { this.current?.trim(); }

  /**
   * Engage mid-load: every uploaded template's records move into a new pool
   * (its per-template records and delta stream become stand-ins) and joins a
   * draw group, sharing that group's base mesh. Keyed slots must be sealed
   * first (exact-length records). Appearance and hide/isolate are re-applied
   * by the caller (`engageGpuInstancePool`).
   */
  migrate(device: GPUDevice, templates: readonly (InstancedTemplateGPU | undefined)[], cpu: readonly (InstancedTemplateCpu | undefined)[],
    occurrences: ReadonlyMap<number, readonly InstancedOccurrence[]>, worldBox: (eid: number, loc: InstancedOccurrence) => Parameters<typeof occurrenceSphereRadius>[0] | null): void {
    this.on = true;
    const radiiBySlot = new Map<number, Float32Array>();
    for (let slot = 0; slot < templates.length; slot++) { const t = templates[slot]; if (t && cpu[slot]) radiiBySlot.set(slot, new Float32Array(t.instanceCount).fill(Infinity)); }
    const views = new Map<number, DataView>();
    for (const [eid, list] of occurrences) {
      for (const loc of list) {
        const radii = radiiBySlot.get(loc.templateIndex), c = cpu[loc.templateIndex], world = radii && c ? worldBox(eid, loc) : null;
        if (c) { // the per-template path wrote overrides, ghosting, selection and hide into the CPU record too: the pool's
          // source must be the record's own appearance (palette 0 and clear bits restore to it), re-applied as state after
          let v = views.get(loc.templateIndex); if (!v) views.set(loc.templateIndex, v = new DataView(c.instanceData));
          for (let k = 0; k < 4; k++) v.setFloat32(loc.byteOffset + INSTANCE_COLOR_OFFSET + 4 * k, loc.originalColor[k]!, true);
          v.setUint32(loc.byteOffset + INSTANCE_FLAGS_OFFSET, (loc.finishBits ?? 0) >>> 0, true);
        }
        if (world) radii![loc.byteOffset / INSTANCE_STRIDE_BYTES] = occurrenceSphereRadius(world, c!.canonicalAnchors, loc.byteOffset / INSTANCE_STRIDE_BYTES);
      }
    }
    this.rebuild(device, templates, cpu, occurrences, radiiBySlot);
    for (const t of templates) {
      if (!t || t.poolGroup === undefined) continue; // past the device limits: keeps its own records
      destroyTemplateBuffer(t.instanceBuffer); t.instanceBuffer = poolStandInBuffer(device);
      destroyTemplateBuffer(t.rteDeltas.buffer); t.rteDeltas = poolStandInDeltas(device);
    }
  }

  /** The pool, or null when the per-template path is active. */
  get pool(): GpuInstancePool | null { return this.current; }

  /** The pool for a new upload, created on first use; null when disabled, rejected, or not engaged yet. */
  ensure(device: GPUDevice): GpuInstancePool | null {
    if (!this.on || GpuInstancePool.isDeviceRejected(device)) return null;
    return (this.current ??= new GpuInstancePool(device, () => this.onRejected?.(device)));
  }

  /** Register a freshly uploaded template's occurrences at `base`; it shares its draw group's base mesh. */
  addTemplate(pool: GpuInstancePool, slot: number, base: number, t: InstancedTemplateGPU, cpu: InstancedTemplateCpu, radii: Float32Array): void {
    t.poolGroup = pool.addTemplate(slot, base, { vertexBuffer: t.vertexBuffer, indexBuffer: t.indexBuffer, indexCount: t.indexCount, positions: cpu.positions, normals: cpu.normals, indices: cpu.indices },
      cpu.instanceData, cpu.canonicalAnchors, radii);
    shareGroupGeometry(pool, t);
  }

  /** GPU bytes held by the pool (source, state and compacted tables). */
  gpuBytes(): number { return this.current?.gpuBytes() ?? 0; }

  /** Mark the hovered entity's occurrences (`modelIndex` scoped) so the contribution cull keeps them for the hover outline. */
  setHover(occurrences: readonly InstancedOccurrence[] | undefined, inModel: (loc: InstancedOccurrence) => boolean): void {
    const pool = this.current;
    if (!pool) return;
    const next: number[] = [];
    for (const loc of occurrences ?? []) if (loc.poolIndex !== undefined && loc.poolIndex >= 0 && inModel(loc)) next.push(loc.poolIndex);
    if (sameArray(next, this.hovered)) return;
    for (const i of this.hovered) pool.setVisibilityBit(i, POOL_STATE_HOVER, false);
    for (const i of next) pool.setVisibilityBit(i, POOL_STATE_HOVER, true);
    this.hovered = next;
  }

  /** Re-upload only the moved occurrences' records and anchors (an entity move). */
  refreshOccurrences(moved: readonly InstancedOccurrence[], cpu: readonly (InstancedTemplateCpu | undefined)[]): void {
    if (!this.current) return;
    const bySlot = new Map<number, number[]>();
    for (const loc of moved) { const list = bySlot.get(loc.templateIndex); const i = loc.byteOffset / INSTANCE_STRIDE_BYTES; if (list) list.push(i); else bySlot.set(loc.templateIndex, [i]); }
    for (const [slot, indices] of bySlot) { const c = cpu[slot]; if (c) this.current.refreshTemplate(slot, c.instanceData, c.canonicalAnchors, indices); }
  }

  /** Re-upload moved templates' records and anchors (radii are rigid-invariant). */
  refresh(slots: Iterable<number>, cpu: readonly (InstancedTemplateCpu | undefined)[]): void {
    if (!this.current) return;
    for (const slot of new Set(slots)) {
      const c = cpu[slot];
      if (c) this.current.refreshTemplate(slot, c.instanceData, c.canonicalAnchors);
    }
  }

  /**
   * Hide/isolate in O(changed ids), not O(all instanced entities): hidden ids
   * set USER_HIDDEN on their occurrences; isolation sets ISOLATED on members
   * and flips one uniform bit.
   */
  applyVisibility(
    occurrences: ReadonlyMap<number, readonly InstancedOccurrence[]>,
    hiddenIds: Ids,
    isolatedIds: Ids,
    templates?: readonly (InstancedTemplateGPU | undefined)[],
    hiddenModels?: ReadonlySet<number> | null,
  ): void {
    const pool = this.current;
    if (!pool) return;
    // A shard that streamed in since the last apply carries fresh (zero) state: re-apply all.
    const full = pool.registrations !== this.appliedRegistrations;
    const nextModelHidden = new Map<number, number>();
    if (hiddenModels && hiddenModels.size > 0 && templates) {
      for (const [eid, locs] of occurrences) {
        for (const loc of locs) {
          const tmpl = templates[loc.templateIndex];
          if (loc.poolIndex !== undefined && loc.poolIndex >= 0 && tmpl && hiddenModels.has(tmpl.modelIndex)) {
            nextModelHidden.set(loc.poolIndex, eid);
          }
        }
      }
    }
    const nextHidden = new Set<number>();
    for (const eid of hiddenIds ?? []) if (occurrences.has(eid)) nextHidden.add(eid);
    for (const eid of this.hidden) {
      if (!nextHidden.has(eid)) {
        for (const loc of occurrences.get(eid) ?? []) {
          if (loc.poolIndex !== undefined && loc.poolIndex >= 0 && !nextModelHidden.has(loc.poolIndex)) pool.setVisibilityBit(loc.poolIndex, POOL_STATE_USER_HIDDEN, false);
        }
      }
    }
    for (const [poolIdx, eid] of this.hiddenModelPool) {
      if (!nextModelHidden.has(poolIdx) && !nextHidden.has(eid)) pool.setVisibilityBit(poolIdx, POOL_STATE_USER_HIDDEN, false);
    }
    for (const eid of nextHidden) {
      if (full || !this.hidden.has(eid)) {
        for (const loc of occurrences.get(eid) ?? []) if (loc.poolIndex !== undefined && loc.poolIndex >= 0) pool.setVisibilityBit(loc.poolIndex, POOL_STATE_USER_HIDDEN, true);
      }
    }
    for (const poolIdx of nextModelHidden.keys()) {
      if (full || !this.hiddenModelPool.has(poolIdx)) pool.setVisibilityBit(poolIdx, POOL_STATE_USER_HIDDEN, true);
    }
    this.hidden = nextHidden;
    this.hiddenModelPool = nextModelHidden;
    const nextIsolated = new Set<number>();
    for (const eid of isolatedIds ?? []) if (occurrences.has(eid)) nextIsolated.add(eid);
    for (const eid of this.isolated) {
      if (!nextIsolated.has(eid)) {
        for (const loc of occurrences.get(eid) ?? []) if (loc.poolIndex !== undefined && loc.poolIndex >= 0) pool.setVisibilityBit(loc.poolIndex, POOL_STATE_ISOLATED, false);
      }
    }
    for (const eid of nextIsolated) {
      if (full || !this.isolated.has(eid)) {
        for (const loc of occurrences.get(eid) ?? []) if (loc.poolIndex !== undefined && loc.poolIndex >= 0) pool.setVisibilityBit(loc.poolIndex, POOL_STATE_ISOLATED, true);
      }
    }
    this.isolated = nextIsolated;
    pool.setIsolationActive(isolatedIds != null);
    this.appliedRegistrations = pool.registrations;
  }

  /**
   * Device recovery: the old pool's buffers died with the device. Re-register
   * every restored template on the replacement device, in slot order, and
   * re-point each occurrence's pool index. Appearance (selection, colour,
   * ghost) is re-written afterwards through the scene's lane writes;
   * hide/isolate re-applies in full on the next visibility sync.
   */
  rebuild(device: GPUDevice, templates: readonly (InstancedTemplateGPU | undefined)[], cpu: readonly (InstancedTemplateCpu | undefined)[],
    occurrences: ReadonlyMap<number, readonly InstancedOccurrence[]>, radiiBySlot: ReadonlyMap<number, Float32Array>): void {
    this.clear();
    const pool = new GpuInstancePool(device, () => this.onRejected?.(device));
    this.current = pool;
    const bases = new Map<number, number>();
    for (let slot = 0; slot < templates.length; slot++) {
      const t = templates[slot]; const c = cpu[slot]; const radii = radiiBySlot.get(slot);
      if (!t || !c || !radii) continue;
      const base = pool.allocate(t.instanceCount);
      if (base < 0) { t.poolGroup = undefined; continue; } // past the device limits: not pooled, not drawn
      bases.set(slot, base);
      this.addTemplate(pool, slot, base, t, c, radii);
    }
    for (const list of occurrences.values()) {
      for (const loc of list) {
        const base = bases.get(loc.templateIndex);
        loc.poolIndex = base === undefined ? -1 : base + loc.byteOffset / INSTANCE_STRIDE_BYTES;
      }
    }
    this.appliedRegistrations = -1; // hide/isolate re-apply in full
  }

  /**
   * A failed device recovery dropped the pool after templates were restored:
   * switch the path off with it, so a retry restores every template with full
   * records and no later upload starts a pool that would skip them.
   */
  disable(): void { this.requested = this.on = false; this.clear(); }

  /** Scene clear: drop the pool; a requested pool waits for the next load's threshold again. */
  reset(): void {
    this.clear();
    this.seen = this.allocated = 0; this.blocked = false;
    this.on = this.requested && this.minOccurrences === 0;
  }

  /** Drop the pool and its hide/isolate bookkeeping (device recovery rebuilds a new one). */
  clear(): void {
    this.uploadGeneration++;
    this.pendingUploads = 0;
    this.current?.destroy(); this.current = null;
    this.hidden = new Set(); this.hiddenModelPool = new Map(); this.isolated = new Set(); this.appliedRegistrations = 0; this.hovered = [];
  }
}

/** The Scene state engaging the pool mid-load touches. */
export type PoolEngageHost = InstanceUploadHost & Pick<SceneRecoveryHost, 'instanceSuppression' | 'unionInstancedWorldAabb' | 'writeInstanceFlags'
  | 'writeInstanceColor' | 'writeOriginalInstanceColors' | 'instancedGhosted' | 'instancedDevice' | 'refreshLiveInstancedTemplates'> & {
  keyedInstancing: { seal(host: InstanceUploadHost): void };
  instancedHidden: Set<number>;
  instancedVisibilityDirty: boolean;
};

/**
 * Engage a requested pool once a load crosses its threshold
 * (`SceneInstancePool.wantsEngage`): seal open keyed slots (the global plan's
 * model-wide templates become exact-length ones, and no new slot opens: the
 * pool owns every record from here, its draw groups joining what the slots
 * joined), move the uploaded templates into the pool, then re-apply what the
 * per-template records carried. Hide/isolate becomes the pool's USER_HIDDEN
 * and ISOLATED bits, so the per-template hidden set is cleared before the
 * flags are re-written and the next visibility sync applies in full.
 */
export function recoverGpuInstancePoolRejection(host: PoolEngageHost, device: GPUDevice): void {
  if (!host.instancePool.pool || (host.instancedDevice && host.instancedDevice !== device)) return;
  host.instancePool.disable();
  const ownedBase = new Set<GPUBuffer>();
  for (let slot = 0; slot < host.instancedTemplates.length; slot++) {
    const t = host.instancedTemplates[slot], cpu = host.instancedTemplateCpu[slot];
    if (!t || !cpu || t.poolGroup === undefined) continue;
    t.poolGroup = undefined;
    if (ownedBase.has(t.vertexBuffer) && cpu.positions.length > 0 && cpu.indices.length > 0) {
      t.vertexBuffer = createStaticGpuBuffer(device, new Uint8Array(interleaveTemplateVertices(cpu.positions, cpu.normals)), GPUBufferUsage.VERTEX);
      t.indexBuffer = createStaticGpuBuffer(device, cpu.indices, GPUBufferUsage.INDEX);
    } else ownedBase.add(t.vertexBuffer);
    t.instanceBuffer = createStaticGpuBuffer(device, new Uint8Array(cpu.instanceData, 0, t.instanceCount * INSTANCE_STRIDE_BYTES), GPUBufferUsage.VERTEX);
    t.rteDeltas = createInstancedRteDeltaStream(device, t.instanceCount);
  }
  for (const list of host.instancedEntityMap.values()) for (const loc of list) loc.poolIndex = undefined;
  restoreInstancedAppearance(host, device); host.instancedVisibilityDirty = true;
  host.refreshLiveInstancedTemplates(); host.requestRenderAfterInstanceRecovery?.();
}

export function engageGpuInstancePool(host: PoolEngageHost, device: GPUDevice): void {
  // Every live occurrence must fit the pool's tables: one left out would stop drawing once passes take the pool path.
  const limits = device.limits, fits = limits ? Math.floor(Math.min(limits.maxBufferSize, limits.maxStorageBufferBindingSize) / INSTANCE_STRIDE_BYTES) : Infinity;
  if (GpuInstancePool.isDeviceRejected(device) || host.instancePool.allocatedOccurrences > fits) { host.instancePool.decline(); return; }
  host.instancePool.setOnPipelineRejected((rejectedDevice) => recoverGpuInstancePoolRejection(host, rejectedDevice));
  host.keyedInstancing.seal(host);
  const views = new Map<number, DataView>();
  host.instancePool.migrate(device, host.instancedTemplates, host.instancedTemplateCpu, host.instancedEntityMap, (eid, loc) => {
    const c = host.instancedTemplateCpu[loc.templateIndex];
    if (!c || host.instanceSuppression.has(eid) || !Number.isFinite(c.localMin[0])) return null;
    let view = views.get(loc.templateIndex);
    if (!view) views.set(loc.templateIndex, view = new DataView(c.instanceData));
    return host.unionInstancedWorldAabb(eid, view, loc.byteOffset, c.canonicalAnchors, ...c.localMin, ...c.localMax); // already in the id's box: the union is a no-op
  });
  host.instancedHidden = new Set();
  restoreInstancedAppearance(host, device);
  host.instancedVisibilityDirty = true;
  host.refreshLiveInstancedTemplates();
}
