/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Segmented append-only OPFS tile cache ring (Opus S7): 3 × 512 MiB segments
 * (`<= 1.5 GiB` disk cap). When the active segment fills or `QuotaExceededError`
 * occurs, the oldest whole segment is truncated and recycled — zero internal
 * free-space fragmentation and constant O(1) RAM directory.
 */

import type { SyncAccessHandleLike } from './sorted-run-table.js';

export const RING_SEGMENT_COUNT = 3;
export const RING_SEGMENT_MAX_BYTES = 512 * 1024 * 1024;
const SEG_HEADER_MAGIC = 0x31524354; // 'TCR1'
const SEG_HEADER_BYTES = 8; // magic u32 + generation u32

export interface RingTileLocation {
  seg: number;
  offset: number;
  length: number;
}

export interface SerializedRingState {
  activeSeg: number;
  segSizes: number[];
  segGens?: number[];
  entries: Array<[number, number, number, number]>; // [tileId, seg, offset, length]
}

function encodeSegHeader(gen: number): Uint8Array {
  const buf = new ArrayBuffer(SEG_HEADER_BYTES);
  const dv = new DataView(buf);
  dv.setUint32(0, SEG_HEADER_MAGIC, true);
  dv.setUint32(4, gen >>> 0, true);
  return new Uint8Array(buf);
}

function readSegHeaderGen(h: SyncAccessHandleLike): number {
  if (h.getSize() < SEG_HEADER_BYTES) return 0;
  const buf = new ArrayBuffer(SEG_HEADER_BYTES);
  if (h.read(buf, { at: 0 }) !== SEG_HEADER_BYTES) return 0;
  const dv = new DataView(buf);
  return dv.getUint32(0, true) === SEG_HEADER_MAGIC ? (dv.getUint32(4, true) >>> 0) : 0;
}

export function isQuotaExceededError(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false;
  const e = err as { name?: unknown; code?: unknown };
  return e.name === 'QuotaExceededError' || e.code === 22 || e.code === 1014;
}

export class SegmentedTileCacheRing {
  private readonly handles: SyncAccessHandleLike[];
  private readonly segSizes: number[];
  private readonly segGens: number[];
  private activeSeg = 0;
  private rotations = 0;
  private readonly index = new Map<number, RingTileLocation>();
  private readonly segMaxBytes: number;

  constructor(handles: SyncAccessHandleLike[], segMaxBytes = RING_SEGMENT_MAX_BYTES) {
    this.handles = handles;
    this.segGens = handles.map((h) => readSegHeaderGen(h));
    this.segSizes = handles.map((h, i) => (this.segGens[i]! > 0 ? h.getSize() : 0));
    this.segMaxBytes = segMaxBytes;
  }

  get tileCount(): number { return this.index.size; }
  get rotationCount(): number { return this.rotations; }

  restore(state: SerializedRingState): void {
    this.activeSeg = Math.max(0, Math.min(this.handles.length - 1, state.activeSeg | 0));
    this.index.clear();
    const validSeg = new Uint8Array(this.handles.length);
    for (let i = 0; i < this.handles.length; i++) {
      const h = this.handles[i]!;
      const diskGen = readSegHeaderGen(h);
      const saved = state.segSizes[i];
      const savedGen = state.segGens?.[i];
      const savedGenFloor = typeof savedGen === 'number' && Number.isSafeInteger(savedGen) && savedGen > 0 ? savedGen : 0;
      const genMatches = savedGenFloor > 0 && diskGen === savedGenFloor;
      if (genMatches && typeof saved === 'number' && Number.isSafeInteger(saved) && saved >= SEG_HEADER_BYTES && saved <= h.getSize()) {
        this.segGens[i] = diskGen;
        this.segSizes[i] = saved;
        validSeg[i] = 1;
      } else {
        // Retain the saved generation as a recovery lower bound so a corrupt/missing disk header never reuses a stale generation.
        this.segGens[i] = Math.max(diskGen, savedGenFloor);
        this.segSizes[i] = diskGen > 0 ? h.getSize() : 0;
      }
    }
    for (const [tileId, seg, offset, length] of state.entries) {
      if (
        Number.isInteger(seg) && seg >= 0 && seg < this.handles.length && validSeg[seg] === 1
        && Number.isInteger(offset) && offset >= SEG_HEADER_BYTES
        && Number.isInteger(length) && length > 0
        && offset + length <= this.segSizes[seg]!
      ) {
        this.index.set(tileId, { seg, offset, length });
      }
    }
  }

  serialize(): SerializedRingState {
    const entries: Array<[number, number, number, number]> = [];
    for (const [tileId, loc] of this.index) entries.push([tileId, loc.seg, loc.offset, loc.length]);
    return { activeSeg: this.activeSeg, segSizes: [...this.segSizes], segGens: [...this.segGens], entries };
  }

  has(tileId: number): boolean { return this.index.has(tileId); }

  read(tileId: number): ArrayBuffer | null {
    const loc = this.index.get(tileId);
    if (!loc) return null;
    const h = this.handles[loc.seg];
    if (!h) return null;
    const buf = new ArrayBuffer(loc.length);
    const got = h.read(buf, { at: loc.offset });
    return got === loc.length ? buf : null;
  }

  private ensureSegmentHeader(seg: number): boolean {
    if (this.segSizes[seg]! >= SEG_HEADER_BYTES && this.segGens[seg]! > 0) return true;
    const nextGen = ((this.segGens[seg]! + 1) >>> 0) || 1;
    const h = this.handles[seg]!;
    h.truncate(0);
    if (h.write(encodeSegHeader(nextGen), { at: 0 }) !== SEG_HEADER_BYTES) return false;
    this.segGens[seg] = nextGen;
    this.segSizes[seg] = SEG_HEADER_BYTES;
    return true;
  }

  /** Append one binary tile payload; rotates & truncates oldest segment when full or on quota error. */
  write(tileId: number, payload: ArrayBuffer): boolean {
    const len = payload.byteLength;
    if (len === 0 || len > this.segMaxBytes - SEG_HEADER_BYTES || this.handles.length === 0) return false;
    const needed = (this.segSizes[this.activeSeg]! < SEG_HEADER_BYTES ? SEG_HEADER_BYTES : this.segSizes[this.activeSeg]!) + len;
    if (needed > this.segMaxBytes) {
      if (!this.rotateSegment()) return false;
    }
    try {
      const seg = this.activeSeg;
      if (!this.ensureSegmentHeader(seg)) return false;
      const offset = this.segSizes[seg]!;
      const written = this.handles[seg]!.write(payload, { at: offset });
      if (written !== len) return false;
      this.segSizes[seg] = offset + len;
      this.index.set(tileId, { seg, offset, length: len });
      return true;
    } catch (err) {
      if (!isQuotaExceededError(err)) return false;
      try {
        if (!this.rotateSegment()) return false;
        const seg = this.activeSeg;
        const offset = this.segSizes[seg]!;
        const written = this.handles[seg]!.write(payload, { at: offset });
        if (written !== len) return false;
        this.segSizes[seg] = offset + len;
        this.index.set(tileId, { seg, offset, length: len });
        return true;
      } catch {
        // swallow-ok: OPFS quota exhausted after evicting oldest segment; tile stays live in GPU cache
        return false;
      }
    }
  }

  flush(): void {
    for (const h of this.handles) h.flush();
  }

  /** Make the oldest segment the active one, empty. An empty one that cannot even take its header frees nothing: go on to the next oldest. */
  private rotateSegment(): boolean {
    const active = this.activeSeg;
    for (let step = 1; step <= this.handles.length; step++) {
      const victim = (active + step) % this.handles.length, wasEmpty = this.segSizes[victim]! <= SEG_HEADER_BYTES;
      const recycled = this.recycleSegment(victim);
      if (recycled !== 'no space') return recycled;
      if (!wasEmpty) return false;
    }
    return false;
  }

  private recycleSegment(victim: number): boolean | 'no space' {
    const nextGen = ((this.segGens[victim]! + 1) >>> 0) || 1;
    const h = this.handles[victim]!;
    try {
      h.truncate(0);
    } catch {
      // swallow-ok: truncation failed, so existing victim bytes and index entries stay intact
      return false;
    }
    // Truncation already deleted victim's old payloads: invalidate victim entries and advance generation immediately.
    this.segSizes[victim] = 0;
    this.segGens[victim] = nextGen;
    this.rotations++;
    for (const [id, loc] of this.index) {
      if (loc.seg === victim) this.index.delete(id);
    }
    try {
      if (h.write(encodeSegHeader(nextGen), { at: 0 }) !== SEG_HEADER_BYTES) return false;
      this.activeSeg = victim;
      this.segSizes[victim] = SEG_HEADER_BYTES;
      h.flush();
    } catch (err) {
      // swallow-ok: victim entries already invalidated with bumped generation; report rotation failure to caller
      return isQuotaExceededError(err) && 'no space';
    }
    return true;
  }
}
