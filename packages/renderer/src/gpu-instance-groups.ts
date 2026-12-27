/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Bookkeeping of GPU-driven instancing (`gpu-instance-pool.ts`) that needs no
 * GPU: draw groups (templates with byte-identical geometry share one indirect
 * draw) and the override colour palette the occurrence state indexes.
 *
 * Draw groups (sampled hash, then a full compare of positions, normals and indices)
 * make the same window from forty worker batches one draw instead of forty,
 * raising effective instancing across batch calls without touching Rust.
 */
import { hashGeometry, sampleGeometryHash } from './mesh-geometry-hash.js';
import { POOL_PALETTE_MAX } from './gpu-instance-cull.js';
import type { InstancedRteDeltaStream } from './instanced-rte.js';

export interface PoolGeometry {
  vertexBuffer: GPUBuffer;
  indexBuffer: GPUBuffer;
  indexCount: number;
  positions: Float32Array;
  normals: Float32Array;
  indices: Uint32Array;
}

export interface PoolGroup {
  /** Both full geometry hashes, with `floats` the identity test once the members' CPU arrays are dropped (`DrawGroups.releaseCpu`); taken earlier in a crowded bucket. */
  hashes: [number, number] | null;
  floats: number;
  /** Template slots sharing this geometry; every member holds the group's one base mesh (`join`). */
  members: { slot: number; vertexBuffer: GPUBuffer; indexBuffer: GPUBuffer; positions: Float32Array; normals: Float32Array; indices: Uint32Array; count: number }[];
  indexCount: number;
  /** First occurrence of the group's compacted region, and its size (`layout`). */
  base: number;
  capacity: number;
}

const standIns = new WeakMap<GPUDevice, GPUBuffer>();
const standInBuffers = new WeakSet<GPUBuffer>();

/**
 * The 16 B stand-in for a pooled template's records and delta stream (the pool holds both). One per device:
 * D3D12 places each buffer at 64 KiB, so two per template cost ~0.5 GiB on 4141 templates (Holter, joint arm).
 * Lives as long as the device; `destroyTemplateBuffer` skips it.
 */
export function poolStandInBuffer(device: GPUDevice): GPUBuffer {
  let buffer = standIns.get(device);
  if (!buffer) {
    buffer = device.createBuffer({ label: 'instanced-pool-standin', size: 16, usage: GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST });
    standIns.set(device, buffer); standInBuffers.add(buffer);
  }
  return buffer;
}

/** A pooled template's empty delta stream on the shared stand-in (`poolStandInBuffer`). */
export function poolStandInDeltas(device: GPUDevice): InstancedRteDeltaStream {
  return { buffer: poolStandInBuffer(device), scratch: new Float32Array(0), camera: null, runs: [] };
}

/** Free a template's per-template buffer; the shared pool stand-in stays (other templates hold it). */
export function destroyTemplateBuffer(buffer: GPUBuffer | undefined): void {
  if (buffer && !standInBuffers.has(buffer)) buffer.destroy();
}

/** Pool tables grow and trim in steps of this many occurrences (244 B each: about 1 MiB a step). */
const POOL_CAPACITY_STEP = 4096;
export const roundCapacity = (n: number): number => Math.max(POOL_CAPACITY_STEP, Math.ceil(n / POOL_CAPACITY_STEP) * POOL_CAPACITY_STEP);

/** Element-wise equality; Float32Arrays compare bit patterns (so -0/NaN match exactly). */
export function sameArray(a: ArrayLike<number>, b: ArrayLike<number>): boolean {
  if (a.length !== b.length) return false;
  if (a instanceof Float32Array && b instanceof Float32Array) {
    const ua = new Uint32Array(a.buffer, a.byteOffset, a.length), ub = new Uint32Array(b.buffer, b.byteOffset, b.length);
    for (let i = 0; i < ua.length; i++) if (ua[i] !== ub[i]) return false;
    return true;
  }
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
}

/** A bucket with more groups than this holds geometry the sample cannot tell apart: full hashes sort it out before any full compare. */
const MAX_FULL_COMPARES = 8;

/** Draw groups: the same window from forty worker batches is one draw instead of forty. */
export class DrawGroups {
  private readonly groups: PoolGroup[] = [];
  private readonly byHash = new Map<number, number[]>();
  /** Crowded sample-hash buckets indexed by full-hash word 0 so `join` stays O(1) per template (#15098). */
  private readonly byFullHash = new Map<number, Map<number, number[]>>();
  private readonly memberIndex: (Map<number, number> | undefined)[] = [];
  private readonly duplicateSlotGroups = new Set<number>();

  get length(): number { return this.groups.length; }
  at(g: number): PoolGroup | undefined { return this.groups[g]; }

  /** Index a crowded sample-hash bucket by `hashes[0]`, populating full hashes for any group still holding CPU arrays and keeping groups whose arrays were already released (`hashes` already set). */
  private ensureFullIndex(hash: number, bucket: readonly number[]): Map<number, number[]> {
    let index = this.byFullHash.get(hash);
    if (index) return index;
    index = new Map();
    for (const g of bucket) {
      const candidate = this.groups[g]!;
      if (candidate.members.length === 0) continue;
      let hashes = candidate.hashes;
      if (!hashes) {
        const ref = candidate.members.find((m) => m.positions.length > 0);
        if (!ref) continue;
        hashes = hashGeometry(ref.positions, ref.normals, ref.indices);
        candidate.hashes = hashes;
      }
      const key = hashes[0];
      const list = index.get(key);
      if (list) list.push(g); else index.set(key, [g]);
    }
    this.byFullHash.set(hash, index);
    return index;
  }

  /** Add template `slot` (`count` occurrences) to the group of identical geometry, creating it if new; returns the group. */
  join(slot: number, geometry: PoolGeometry, count: number): number {
    const hash = sampleGeometryHash(geometry.positions, geometry.normals, geometry.indices);
    let full: [number, number] | undefined;
    let group = -1;
    const bucket = this.byHash.get(hash) ?? [];
    const crowded = bucket.length > MAX_FULL_COMPARES;
    const fullIndex = crowded ? this.ensureFullIndex(hash, bucket) : undefined;
    const candidates = fullIndex
      ? (fullIndex.get((full = hashGeometry(geometry.positions, geometry.normals, geometry.indices))[0]) ?? [])
      : bucket;
    for (const g of candidates) {
      const candidate = this.groups[g]!;
      if (candidate.members.length === 0) continue;
      if (candidate.indexCount !== geometry.indexCount || candidate.floats !== geometry.positions.length) continue;
      const ref = candidate.members.find((m) => m.positions.length > 0);
      if (crowded && ref && !sameArray(candidate.hashes ??= hashGeometry(ref.positions, ref.normals, ref.indices), full!)) continue;
      if (ref ? sameArray(ref.indices, geometry.indices) && sameArray(ref.positions, geometry.positions) && sameArray(ref.normals, geometry.normals)
        : candidate.hashes && sameArray(candidate.hashes, full ??= hashGeometry(geometry.positions, geometry.normals, geometry.indices))) {
        group = g;
        break;
      }
    }
    if (group < 0) {
      group = this.groups.length;
      this.groups.push({ hashes: full ?? null, floats: geometry.positions.length, members: [], indexCount: geometry.indexCount, base: 0, capacity: 0 });
      this.memberIndex.push(new Map());
      const list = this.byHash.get(hash);
      if (list) list.push(group); else this.byHash.set(hash, [group]);
      if (fullIndex && full) {
        const sub = fullIndex.get(full[0]);
        if (sub) sub.push(group); else fullIndex.set(full[0], [group]);
      }
    }
    // One base mesh per group: a joiner draws (and is drawn) with the first member's buffers, so its own copy can go.
    const members = this.groups[group]!.members;
    const first = members[0];
    let idxMap = this.memberIndex[group];
    if (!idxMap) { idxMap = new Map(); this.memberIndex[group] = idxMap; }
    if (idxMap.has(slot)) this.duplicateSlotGroups.add(group);
    idxMap.set(slot, members.length);
    members.push({ slot, vertexBuffer: first?.vertexBuffer ?? geometry.vertexBuffer, indexBuffer: first?.indexBuffer ?? geometry.indexBuffer, positions: geometry.positions, normals: geometry.normals, indices: geometry.indices, count });
    return group;
  }

  /** Drop every member's CPU geometry (the scene released its own); GPU buffers and grouping stay. */
  releaseCpu(): void {
    const none = { positions: new Float32Array(), normals: new Float32Array(), indices: new Uint32Array() };
    for (const g of this.groups) {
      const known = g.members.find((m) => m.positions.length > 0);
      if (known) g.hashes ??= hashGeometry(known.positions, known.normals, known.indices);
      for (const m of g.members) Object.assign(m, none);
    }
  }

  /** Drop `slot` from `group`; true when no member is left (the shared base mesh is then free to destroy). */
  leave(group: number, slot: number): boolean {
    const g = this.groups[group];
    if (!g) return true;
    const idxMap = this.memberIndex[group];
    if (!idxMap) return g.members.length === 0;
    if (this.duplicateSlotGroups.has(group)) {
      g.members = g.members.filter((m) => m.slot !== slot);
      if (g.members.length === 0) {
        this.memberIndex[group] = undefined;
        this.duplicateSlotGroups.delete(group);
        return true;
      }
      idxMap.clear();
      let hasDuplicates = false;
      for (let i = 0; i < g.members.length; i++) {
        const s = g.members[i]!.slot;
        if (idxMap.has(s)) hasDuplicates = true;
        idxMap.set(s, i);
      }
      if (!hasDuplicates) this.duplicateSlotGroups.delete(group);
      return false;
    }
    const idx = idxMap.get(slot);
    if (idx !== undefined && g.members[idx]?.slot === slot) {
      idxMap.delete(slot);
      const lastIdx = g.members.length - 1;
      if (idx !== lastIdx) {
        const moved = g.members[lastIdx]!;
        g.members[idx] = moved;
        idxMap.set(moved.slot, idx);
      }
      g.members.pop();
    }
    if (g.members.length === 0) {
      this.memberIndex[group] = undefined;
      return true;
    }
    return false;
  }

  /**
   * Lay out one compacted region per group (prefix sum of its live members'
   * counts) and return the `drawIndexedIndirect` args, `argsWords` per group,
   * with the index count filled and the instance count zero.
   */
  layout(argsWords: number): Uint32Array {
    let base = 0;
    for (const g of this.groups) {
      g.capacity = 0;
      for (const m of g.members) g.capacity += m.count;
      g.base = base;
      base += g.capacity;
    }
    const args = new Uint32Array(Math.max(1, this.groups.length) * argsWords);
    for (let g = 0; g < this.groups.length; g++) args[g * argsWords] = this.groups[g]!.indexCount;
    return args;
  }

  clear(): void { this.groups.length = 0; this.byHash.clear(); this.byFullHash.clear(); this.memberIndex.length = 0; this.duplicateSlotGroups.clear(); }
}

/** Override colours, rgba per entry; entry 0 means "the record's own colour". */
export class ColourPalette {
  readonly colours: number[] = [0, 0, 0, 0];
  /** Set when an entry was added since the last upload. */
  dirty = true;
  private readonly index = new Map<string, number>();
  private lastRef: Float32Array | null = null;
  private lastIndex = 0;

  /** Palette index of colour `c`, adding it when new; -1 when the palette is full (see `compact`). */
  indexOf(c: Float32Array): number {
    if (c === this.lastRef) return this.lastIndex;
    const key = `${c[0]},${c[1]},${c[2]},${c[3]}`;
    let idx = this.index.get(key);
    if (idx === undefined) {
      idx = this.colours.length / 4;
      if (idx > POOL_PALETTE_MAX) return -1;
      this.colours.push(c[0]!, c[1]!, c[2]!, c[3]!);
      this.index.set(key, idx);
      this.dirty = true;
    }
    this.lastRef = c;
    this.lastIndex = idx;
    return idx;
  }

  /** Live occurrences using each entry; an entry dropping to 0 can be reclaimed by compaction. */
  private readonly uses = new Uint32Array(POOL_PALETTE_MAX + 1);
  /** Set when an entry lost its last user since the last compaction. */
  private reclaimable = false;

  retain(idx: number): void { if (idx) this.uses[idx]!++; }
  release(idx: number): void { if (idx && this.uses[idx] && --this.uses[idx]! === 0) this.reclaimable = true; }

  /** Keep only entries still in use (0 always stays), renumbered densely in place; returns old -> new index. */
  compact(): Int32Array {
    const c = this.colours, n = c.length / 4, remap = new Int32Array(n);
    this.index.clear(); this.lastRef = null;
    let at = 1;
    for (let old = 1; old < n; old++) {
      if (!this.uses[old]) continue;
      for (let k = 0; k < 4; k++) c[at * 4 + k] = c[old * 4 + k]!;
      this.uses[at] = this.uses[old]!; remap[old] = at;
      this.index.set(`${c[at * 4]},${c[at * 4 + 1]},${c[at * 4 + 2]},${c[at * 4 + 3]}`, at++);
    }
    this.uses.fill(0, at);
    c.length = at * 4;
    this.dirty = true; this.reclaimable = false;
    return remap;
  }

  /**
   * Index for colour `c` (not yet retained). A full palette is compacted once
   * an entry has lost its last user, rewriting every `states` word that
   * references one (index in the bits above `shift`; removed occurrences hold
   * none) through `write`; a palette full of live colours yields 0 (the
   * record colour), warned once.
   */
  resolve(c: Float32Array, states: Uint32Array, shift: number, write: (i: number, value: number) => void): number {
    let idx = this.indexOf(c);
    if (idx >= 0) return idx;
    if (!this.reclaimable) { if (!this.warned) console.warn('[GpuInstancePool] colour palette full of live colours; further overrides fall back to the record colour'); this.warned = true; return 0; }
    const remap = this.compact(), low = (1 << shift) - 1;
    for (let i = 0; i < states.length; i++) {
      const old = states[i]! >>> shift;
      if (old) write(i, ((states[i]! & low) | (remap[old]! << shift)) >>> 0); // live and temporarily-DEAD occurrences alike
    }
    this.warned = false;
    idx = this.indexOf(c);
    return idx >= 0 ? idx : 0;
  }

  private warned = false;
}

/** Contiguous occurrence ranges of removed templates, handed out again first-fit. */
export class FreeRanges {
  /** Sorted by base, adjacent ranges merged, so a remove/add churn cannot fragment the pool. */
  private readonly ranges: { base: number; count: number }[] = [];
  release(base: number, count: number): void {
    let i = this.ranges.findIndex((r) => r.base > base);
    if (i < 0) i = this.ranges.length;
    this.ranges.splice(i, 0, { base, count });
    const next = this.ranges[i + 1];
    if (next && base + count === next.base) { this.ranges[i]!.count += next.count; this.ranges.splice(i + 1, 1); }
    const prev = this.ranges[i - 1];
    if (prev && prev.base + prev.count === base) { prev.count += this.ranges[i]!.count; this.ranges.splice(i, 1); }
  }
  /** The first id of a released range ending at `end` (dropping that range), else `end`. */
  popTail(end: number): number {
    const last = this.ranges[this.ranges.length - 1];
    if (!last || last.base + last.count !== end) return end;
    this.ranges.pop();
    return last.base;
  }
  /** First of `count` reused occurrences, or -1 when no released range fits. */
  take(count: number): number {
    const i = this.ranges.findIndex((r) => r.count >= count);
    if (i < 0) return -1;
    const r = this.ranges[i]!, base = r.base;
    if (r.count === count) this.ranges.splice(i, 1); else { r.base += count; r.count -= count; }
    return base;
  }
}
