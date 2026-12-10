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

export interface RingTileLocation {
  seg: number;
  offset: number;
  length: number;
}

export interface SerializedRingState {
  activeSeg: number;
  segSizes: number[];
  entries: Array<[number, number, number, number]>; // [tileId, seg, offset, length]
}

function isQuotaExceededError(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false;
  const e = err as { name?: unknown; code?: unknown };
  return e.name === 'QuotaExceededError' || e.code === 22 || e.code === 1014;
}

export class SegmentedTileCacheRing {
  private readonly handles: SyncAccessHandleLike[];
  private readonly segSizes: number[];
  private activeSeg = 0;
  private readonly index = new Map<number, RingTileLocation>();
  private readonly segMaxBytes: number;

  constructor(handles: SyncAccessHandleLike[], segMaxBytes = RING_SEGMENT_MAX_BYTES) {
    this.handles = handles;
    this.segSizes = handles.map((h) => h.getSize());
    this.segMaxBytes = segMaxBytes;
  }

  get tileCount(): number { return this.index.size; }

  restore(state: SerializedRingState): void {
    this.activeSeg = Math.max(0, Math.min(this.handles.length - 1, state.activeSeg | 0));
    this.index.clear();
    const validSeg = new Uint8Array(this.handles.length);
    for (let i = 0; i < this.handles.length; i++) {
      const saved = state.segSizes[i];
      if (typeof saved === 'number' && Number.isSafeInteger(saved) && saved >= 0) {
        this.segSizes[i] = Math.min(saved, this.handles[i]!.getSize());
        validSeg[i] = 1;
      } else {
        this.segSizes[i] = 0;
        try { this.handles[i]!.truncate(0); } catch { /* swallow-ok: corrupted segment reset */ }
      }
    }
    for (const [tileId, seg, offset, length] of state.entries) {
      if (
        Number.isInteger(seg) && seg >= 0 && seg < this.handles.length && validSeg[seg] === 1
        && Number.isInteger(offset) && offset >= 0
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
    return { activeSeg: this.activeSeg, segSizes: [...this.segSizes], entries };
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

  /** Append one binary tile payload; rotates & truncates oldest segment when full or on quota error. */
  write(tileId: number, payload: ArrayBuffer): boolean {
    const len = payload.byteLength;
    if (len === 0 || len > this.segMaxBytes || this.handles.length === 0) return false;
    if (this.segSizes[this.activeSeg]! + len > this.segMaxBytes) {
      if (!this.rotateSegment()) return false;
    }
    try {
      const seg = this.activeSeg;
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
        const written = this.handles[seg]!.write(payload, { at: 0 });
        if (written !== len) return false;
        this.segSizes[seg] = len;
        this.index.set(tileId, { seg, offset: 0, length: len });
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

  private rotateSegment(): boolean {
    const victim = (this.activeSeg + 1) % this.handles.length;
    try {
      this.handles[victim]!.truncate(0);
    } catch {
      // swallow-ok: preserve active segment and existing index entries if truncation fails
      return false;
    }
    this.activeSeg = victim;
    this.segSizes[victim] = 0;
    for (const [id, loc] of this.index) {
      if (loc.seg === victim) this.index.delete(id);
    }
    try {
      this.handles[victim]!.flush();
    } catch {
      // swallow-ok: victim already truncated and cleared; report rotation failure to caller
      return false;
    }
    return true;
  }
}
