/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Ref-counted shared prototype registry for `UnboundedTileLayer`.
 *
 * Deduplicates prototypes by canonical 64-bit content hash (`hashLo:hashHi`),
 * prevents colliding file-local `repMapId` values from overwriting distinct
 * prototypes (marking collided IDs ambiguous so hash-less lookups fall back to
 * explicit `protoKey` instead), and reclaims unused (`refCount === 0`)
 * prototype pages via `onSubmittedWorkDone` retirement when the prototype pool
 * approaches or exceeds capacity.
 */

import { pageRoundedBytes, type GpuPageSlice, type UnboundedGpuPagePool } from './unbounded-gpu-pool.js';
import type { SharedPrototypeGpu, UnboundedPrototypePayload } from './unbounded-tile-types.js';

export interface PlannedPrototypeRegistration {
  payload: UnboundedPrototypePayload;
  existingKey?: number;
  idxBytes?: Uint8Array;
  vb?: GpuPageSlice;
  ib?: GpuPageSlice;
}

const AMBIGUOUS_REP_MAP = -1;

export function hashPairKey(hashLo: number, hashHi: number): string {
  return `${hashLo >>> 0}:${hashHi >>> 0}`;
}

/** Resolve prototype local AABB from `payload.localBounds`, falling back to scanning vertices if absent/invalid. */
function computePrototypeLocalBounds(payload: UnboundedPrototypePayload): [number, number, number, number, number, number] {
  const lb = payload.localBounds;
  if (
    lb.length >= 6
    && Number.isFinite(lb[0]!) && Number.isFinite(lb[1]!) && Number.isFinite(lb[2]!)
    && Number.isFinite(lb[3]!) && Number.isFinite(lb[4]!) && Number.isFinite(lb[5]!)
    && lb[0]! <= lb[3]! && lb[1]! <= lb[4]! && lb[2]! <= lb[5]!
  ) {
    return [lb[0]!, lb[1]!, lb[2]!, lb[3]!, lb[4]!, lb[5]!];
  }
  let minX = Infinity, minY = Infinity, minZ = Infinity;
  let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
  const verts = payload.vertices;
  const count = Math.floor(verts.byteLength / 16);
  const dv = new DataView(verts.buffer, verts.byteOffset, verts.byteLength);
  for (let i = 0; i < count; i++) {
    const off = i * 16;
    const x = dv.getFloat32(off, true), y = dv.getFloat32(off + 4, true), z = dv.getFloat32(off + 8, true);
    if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) continue;
    if (x < minX) minX = x; if (x > maxX) maxX = x;
    if (y < minY) minY = y; if (y > maxY) maxY = y;
    if (z < minZ) minZ = z; if (z > maxZ) maxZ = z;
  }
  return Number.isFinite(minX) ? [minX, minY, minZ, maxX, maxY, maxZ] : [0, 0, 0, 0, 0, 0];
}

export class UnboundedPrototypeRegistry {
  private readonly pool: UnboundedGpuPagePool;
  readonly map = new Map<number, SharedPrototypeGpu>();
  private readonly hashToKey = new Map<string, number>();
  private readonly repMapToKey = new Map<number, number>();
  private readonly protoToRepMaps = new Map<number, Set<number>>();
  private nextProtoKey = 1;

  constructor(pool: UnboundedGpuPagePool) {
    this.pool = pool;
  }

  get size(): number { return this.map.size; }
  hasHash(hashLo: number, hashHi: number): boolean { return this.hashToKey.has(hashPairKey(hashLo, hashHi)); }
  hasRepMap(repMapId: number): boolean { return this.repMapToKey.has(repMapId); }
  getKeyByHash(hashLo: number, hashHi: number): number | undefined { return this.hashToKey.get(hashPairKey(hashLo, hashHi)); }

  /** Resolve an unambiguous file-local `repMapId`, or `undefined` if unknown or collided across distinct hashes. */
  getUniqueKeyByRepMap(repMapId: number): number | undefined {
    const k = this.repMapToKey.get(repMapId);
    return k !== undefined && k > 0 ? k : undefined;
  }

  /** Interleaved `[hashLo, hashHi, ...]` pairs of currently resident prototypes only. */
  getBuiltProtoHashes(): Uint32Array {
    const out = new Uint32Array(this.map.size * 2);
    let i = 0;
    for (const p of this.map.values()) {
      out[i++] = p.hashLo;
      out[i++] = p.hashHi;
    }
    return out;
  }

  /**
   * Two-phase batch reservation: validates and allocates `protoPool` slices for
   * all new prototypes in `payloads` WITHOUT writing to the GPU or mutating the
   * registry. Returns `null` (releasing any partial reservations) on failure.
   */
  planRegisterBatch(payloads: readonly UnboundedPrototypePayload[]): PlannedPrototypeRegistration[] | null {
    // Reject impossible batches (slice > slabCap or deduplicated batch > pool budget) before touching/evicting cached prototypes.
    const preflightHashes = new Set<string>();
    let batchNeeded = 0;
    for (const payload of payloads) {
      if (payload.vertices.byteLength === 0 || payload.indices.length === 0) return null;
      const hKey = hashPairKey(payload.hashLo, payload.hashHi);
      if (this.hashToKey.has(hKey) || preflightHashes.has(hKey)) continue;
      const vbPages = pageRoundedBytes(payload.vertices.byteLength);
      const ibPages = pageRoundedBytes(payload.indices.byteLength);
      if (vbPages > this.pool.slabCapBytes || ibPages > this.pool.slabCapBytes) return null;
      batchNeeded += vbPages + ibPages;
      if (batchNeeded > this.pool.budgetBytes) return null;
      preflightHashes.add(hKey);
    }

    const plans: PlannedPrototypeRegistration[] = [];
    const batchHashes = new Set<string>();
    const rollback = () => {
      for (const p of plans) {
        if (p.vb) this.pool.releaseUnused(p.vb);
        if (p.ib) this.pool.releaseUnused(p.ib);
      }
    };

    for (const payload of payloads) {
      const hKey = hashPairKey(payload.hashLo, payload.hashHi);
      const existingKey = this.hashToKey.get(hKey);
      if (existingKey !== undefined || batchHashes.has(hKey)) {
        plans.push({ payload, existingKey });
        continue;
      }
      const idxBytes = new Uint8Array(payload.indices.buffer, payload.indices.byteOffset, payload.indices.byteLength);
      const vb = this.pool.allocate(payload.vertices.byteLength);
      const ib = vb ? this.pool.allocate(idxBytes.byteLength) : null;
      if (!vb || !ib) {
        if (vb) this.pool.releaseUnused(vb);
        rollback();
        this.retireUnusedForBytes(batchNeeded);
        return null;
      }
      batchHashes.add(hKey);
      plans.push({ payload, idxBytes, vb, ib });
    }
    return plans;
  }

  /** Commit a reserved batch after every tile budget & slice check has succeeded. */
  commitPlannedBatch(
    plans: readonly PlannedPrototypeRegistration[],
    frameCounter: number,
    pinRefs = true,
  ): number[] {
    const committedKeys: number[] = [];
    for (const plan of plans) {
      const hKey = hashPairKey(plan.payload.hashLo, plan.payload.hashHi);
      const existing = plan.existingKey ?? this.hashToKey.get(hKey);
      if (existing !== undefined) {
        const p = this.map.get(existing);
        if (p) p.lastUsedFrame = frameCounter;
        this.recordRepMap(plan.payload.repMapId, existing);
        if (pinRefs) this.addRef(existing, frameCounter);
        committedKeys.push(existing);
        continue;
      }
      this.pool.upload(plan.vb!, plan.payload.vertices);
      this.pool.upload(plan.ib!, plan.idxBytes!);
      const protoKey = this.nextProtoKey++;
      this.map.set(protoKey, {
        protoKey,
        repMapId: plan.payload.repMapId,
        hashLo: plan.payload.hashLo >>> 0,
        hashHi: plan.payload.hashHi >>> 0,
        vb: plan.vb!,
        ib: plan.ib!,
        indexCount: plan.payload.indices.length,
        triangles: Math.floor(plan.payload.indices.length / 3),
        localBounds: computePrototypeLocalBounds(plan.payload),
        refCount: pinRefs ? 1 : 0,
        lastUsedFrame: frameCounter,
      });
      this.hashToKey.set(hKey, protoKey);
      this.recordRepMap(plan.payload.repMapId, protoKey);
      committedKeys.push(protoKey);
    }
    for (const key of committedKeys) this.reclaimToHighWater(key);
    return committedKeys;
  }

  register(payload: UnboundedPrototypePayload, frameCounter: number): number | null {
    const plan = this.planRegisterBatch([payload]);
    if (!plan) return null;
    const [key] = this.commitPlannedBatch(plan, frameCounter, false);
    return key ?? null;
  }

  /** Release an uncommitted prototype slice on upload rollback. */
  releaseUnusedSlice(slice: GpuPageSlice): void {
    this.pool.releaseUnused(slice);
  }

  addRef(protoKey: number, frameCounter: number): void {
    const p = this.map.get(protoKey);
    if (!p) return;
    p.refCount++;
    p.lastUsedFrame = frameCounter;
  }

  releaseRef(protoKey: number): void {
    const p = this.map.get(protoKey);
    if (!p) return;
    p.refCount = Math.max(0, p.refCount - 1);
    if (p.refCount === 0 && this.pool.usedBytes >= Math.floor(this.pool.budgetBytes * 0.8)) {
      this.reclaimToHighWater(-1);
    }
  }

  /** Reclaim oldest unused (`refCount === 0`) prototypes until `retiringBytes >= neededBytes`. */
  retireUnusedForBytes(neededBytes: number): number {
    let reclaimed = 0;
    while (this.pool.retiringBytes < neededBytes && this.reclaimOneUnused(-1)) {
      reclaimed++;
    }
    return reclaimed;
  }

  private reclaimToHighWater(protectKey: number): void {
    const high = Math.floor(this.pool.budgetBytes * 0.8);
    const low = Math.floor(this.pool.budgetBytes * 0.75);
    if (this.pool.usedBytes < high) return;
    while (this.pool.usedBytes > low && this.reclaimOneUnused(protectKey)) { /* free headroom */ }
  }

  private reclaimOneUnused(protectKey: number): boolean {
    let victim: SharedPrototypeGpu | null = null;
    for (const p of this.map.values()) {
      if (p.protoKey === protectKey || p.refCount > 0) continue;
      if (!victim || p.lastUsedFrame < victim.lastUsedFrame) victim = p;
    }
    if (!victim) return false;
    this.map.delete(victim.protoKey);
    this.hashToKey.delete(hashPairKey(victim.hashLo, victim.hashHi));
    const aliases = this.protoToRepMaps.get(victim.protoKey);
    this.protoToRepMaps.delete(victim.protoKey);
    if (aliases) {
      for (const repMapId of aliases) this.rebuildRepMapSlot(repMapId);
    }
    this.pool.release(victim.vb);
    this.pool.release(victim.ib);
    return true;
  }

  private recordRepMap(repMapId: number, protoKey: number): void {
    let aliases = this.protoToRepMaps.get(protoKey);
    if (!aliases) {
      aliases = new Set<number>();
      this.protoToRepMaps.set(protoKey, aliases);
    }
    aliases.add(repMapId);
    const prev = this.repMapToKey.get(repMapId);
    if (prev === undefined || prev === protoKey) {
      this.repMapToKey.set(repMapId, protoKey);
    } else {
      this.repMapToKey.set(repMapId, AMBIGUOUS_REP_MAP);
    }
  }

  private rebuildRepMapSlot(repMapId: number): void {
    let match: number | undefined;
    for (const [protoKey, aliases] of this.protoToRepMaps) {
      if (!aliases.has(repMapId)) continue;
      if (match === undefined) match = protoKey;
      else { this.repMapToKey.set(repMapId, AMBIGUOUS_REP_MAP); return; }
    }
    if (match !== undefined) this.repMapToKey.set(repMapId, match);
    else this.repMapToKey.delete(repMapId);
  }

  clear(): void {
    this.map.clear();
    this.hashToKey.clear();
    this.repMapToKey.clear();
    this.protoToRepMaps.clear();
  }
}
