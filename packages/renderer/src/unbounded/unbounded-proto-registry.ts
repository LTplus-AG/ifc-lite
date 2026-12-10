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

import { pageRoundedBytes, type UnboundedGpuPagePool } from './unbounded-gpu-pool.js';
import type { SharedPrototypeGpu, UnboundedPrototypePayload } from './unbounded-tile-types.js';

const AMBIGUOUS_REP_MAP = -1;

export function hashPairKey(hashLo: number, hashHi: number): string {
  return `${hashLo >>> 0}:${hashHi >>> 0}`;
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

  register(payload: UnboundedPrototypePayload, frameCounter: number): number | null {
    const hKey = hashPairKey(payload.hashLo, payload.hashHi);
    const existing = this.hashToKey.get(hKey);
    if (existing !== undefined) {
      const p = this.map.get(existing);
      if (p) p.lastUsedFrame = frameCounter;
      this.recordRepMap(payload.repMapId, existing);
      return existing;
    }

    const idxBytes = new Uint8Array(payload.indices.buffer, payload.indices.byteOffset, payload.indices.byteLength);
    const vb = this.pool.allocate(payload.vertices.byteLength);
    const ib = vb ? this.pool.allocate(idxBytes.byteLength) : null;
    if (!vb || !ib) {
      if (vb) this.pool.releaseUnused(vb);
      const needed = pageRoundedBytes(payload.vertices.byteLength) + pageRoundedBytes(idxBytes.byteLength);
      this.retireUnusedForBytes(needed);
      return null;
    }

    this.pool.upload(vb, payload.vertices);
    this.pool.upload(ib, idxBytes);
    const protoKey = this.nextProtoKey++;
    this.map.set(protoKey, {
      protoKey,
      repMapId: payload.repMapId,
      hashLo: payload.hashLo >>> 0,
      hashHi: payload.hashHi >>> 0,
      vb,
      ib,
      indexCount: payload.indices.length,
      triangles: Math.floor(payload.indices.length / 3),
      refCount: 0,
      lastUsedFrame: frameCounter,
    });
    this.hashToKey.set(hKey, protoKey);
    this.recordRepMap(payload.repMapId, protoKey);
    this.reclaimToHighWater(protoKey);
    return protoKey;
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
