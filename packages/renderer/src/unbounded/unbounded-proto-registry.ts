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
  /** Several shapes for one `repMapId` mean that it does not identify any of them. */
  private readonly repMapToKeys = new Map<number, Set<number>>();
  private readonly protoToRepMaps = new Map<number, Set<number>>();
  /** Prototypes without a tile, the one without for longest first. */
  private readonly unused = new Set<number>();
  private nextProtoKey = 1;

  constructor(pool: UnboundedGpuPagePool) {
    this.pool = pool;
  }

  get size(): number { return this.map.size; }
  hasHash(hashLo: number, hashHi: number): boolean { return this.hashToKey.has(hashPairKey(hashLo, hashHi)); }
  hasRepMap(repMapId: number): boolean { return this.repMapToKeys.has(repMapId); }
  getKeyByHash(hashLo: number, hashHi: number): number | undefined { return this.hashToKey.get(hashPairKey(hashLo, hashHi)); }

  /** Resolve an unambiguous file-local `repMapId`, or `undefined` if unknown or collided across distinct hashes. */
  getUniqueKeyByRepMap(repMapId: number): number | undefined {
    const keys = this.repMapToKeys.get(repMapId);
    return keys?.size === 1 ? keys.values().next().value : undefined;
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
   * Unused prototypes are then retired, so that a later attempt may find room.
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
    pinRefs = true,
  ): number[] {
    const committedKeys: number[] = [];
    for (const plan of plans) {
      const hKey = hashPairKey(plan.payload.hashLo, plan.payload.hashHi);
      const existing = plan.existingKey ?? this.hashToKey.get(hKey);
      if (existing !== undefined) {
        this.recordRepMap(plan.payload.repMapId, existing);
        if (pinRefs) this.addRef(existing);
        else if (this.unused.delete(existing)) this.unused.add(existing);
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
      });
      if (!pinRefs) this.unused.add(protoKey);
      this.hashToKey.set(hKey, protoKey);
      this.recordRepMap(plan.payload.repMapId, protoKey);
      committedKeys.push(protoKey);
    }
    this.reclaimToHighWater(committedKeys.at(-1));
    return committedKeys;
  }

  register(payload: UnboundedPrototypePayload): number | null {
    const plan = this.planRegisterBatch([payload]);
    if (!plan) return null;
    const [key] = this.commitPlannedBatch(plan, false);
    return key ?? null;
  }

  /** Release an uncommitted prototype slice on upload rollback. */
  releaseUnusedSlice(slice: GpuPageSlice): void {
    this.pool.releaseUnused(slice);
  }

  addRef(protoKey: number): void {
    const p = this.map.get(protoKey);
    if (!p) return;
    p.refCount++;
    this.unused.delete(protoKey);
  }

  releaseRef(protoKey: number): void {
    const p = this.map.get(protoKey);
    if (!p) return;
    p.refCount = Math.max(0, p.refCount - 1);
    if (p.refCount > 0) return;
    this.unused.add(protoKey);
    this.reclaimToHighWater();
  }

  /** Run `change` while these prototypes count as used, so that it reclaims none of them. */
  hold<T>(protoKeys: Iterable<number>, change: () => T): T {
    const held = [...protoKeys].flatMap((key) => this.map.get(key) ?? []);
    for (const { protoKey } of held) this.addRef(protoKey);
    try { return change(); } finally {
      for (const p of held) if (!--p.refCount) this.unused.add(p.protoKey);
    }
  }

  /** Reclaim oldest unused (`refCount === 0`) prototypes until `retiringBytes >= neededBytes`. */
  retireUnusedForBytes(neededBytes: number): number {
    let reclaimed = 0;
    while (this.pool.retiringBytes < neededBytes && this.reclaimOneUnused()) {
      reclaimed++;
    }
    return reclaimed;
  }

  /** Reclaim oldest unused prototypes while live ones take more than `bytes`. Returns whether there were any. */
  retireUnusedAbove(bytes: number): boolean {
    let any = false;
    while (this.pool.usedBytes > bytes && this.reclaimOneUnused()) any = true;
    return any;
  }

  private reclaimToHighWater(protectKey?: number): void {
    const high = Math.floor(this.pool.budgetBytes * 0.8);
    const low = Math.floor(this.pool.budgetBytes * 0.75);
    if (this.pool.usedBytes < high) return;
    while (this.pool.usedBytes > low && this.reclaimOneUnused(protectKey)) { /* free headroom */ }
  }

  private reclaimOneUnused(protectKey?: number): boolean {
    const [oldest] = this.unused;
    return oldest !== undefined && oldest !== protectKey && this.retireUnused(oldest);
  }

  /** Reclaim this prototype unless a tile uses it. Returns whether it did. */
  retireUnused(protoKey: number): boolean {
    const victim = this.unused.has(protoKey) ? this.map.get(protoKey) : undefined;
    if (!victim) return false;
    this.unused.delete(victim.protoKey);
    this.map.delete(victim.protoKey);
    this.hashToKey.delete(hashPairKey(victim.hashLo, victim.hashHi));
    for (const repMapId of this.protoToRepMaps.get(victim.protoKey) ?? []) {
      const keys = this.repMapToKeys.get(repMapId);
      keys?.delete(victim.protoKey);
      if (!keys?.size) this.repMapToKeys.delete(repMapId);
    }
    this.protoToRepMaps.delete(victim.protoKey);
    this.pool.release(victim.vb);
    this.pool.release(victim.ib);
    return true;
  }

  private recordRepMap(repMapId: number, protoKey: number): void {
    const add = (map: Map<number, Set<number>>, key: number, value: number) => {
      const values = map.get(key);
      if (values) values.add(value);
      else map.set(key, new Set([value]));
    };
    add(this.protoToRepMaps, protoKey, repMapId);
    add(this.repMapToKeys, repMapId, protoKey);
  }

  clear(): void {
    this.map.clear();
    this.hashToKey.clear();
    this.repMapToKeys.clear();
    this.unused.clear();
    this.protoToRepMaps.clear();
  }
}
