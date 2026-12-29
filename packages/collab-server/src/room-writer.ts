/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * A room's persistence writes, one at a time and bounded (#9489).
 *
 * Compaction REPLACES the persisted log (FilePersistence tmp + rename, Redis
 * SET + LTRIM, S3 PUT + delete), so two writes in flight can roll the log
 * back: an older periodic compaction landing after a newer one, or after a
 * reloaded instance appended. So at most one write runs per room.
 *
 * Serializing alone would let a burst queue one append per update behind a
 * slow backend (an S3 compaction takes seconds), growing memory and the
 * unpersisted window without bound. Updates that arrive while a write runs
 * are therefore merged into ONE pending append (`mergeUpdateFrames`, never byte
 * concatenation; see AGENTS.md). To avoid O(N^2) re-encoding on every
 * `enqueue()` while still bounding queued memory, pending frames are folded in
 * a radix-64 level stack with a per-level byte threshold. Closing drops that
 * pending append: the final compaction is taken from the doc, which already
 * contains it.
 */

import type { Persistence } from './persistence.js';
import { mergeUpdateFrames } from './persistence.js';
import { isRoomReplacedError } from './s3-snap-meta.js';

const PENDING_CHUNK_SIZE = 64;
const LEVEL0_MAX_BYTES = 256 * 1024;
const MAX_LEVEL_BYTES = 4 * 1024 * 1024;

export interface RoomWriterOptions {
  roomId: string;
  persistence: Persistence;
  /** Compact after this many updates have been appended. */
  compactEvery: number;
  /** The room doc's full state, for compactions. */
  snapshot: () => Uint8Array;
}

export class RoomWriter {
  private readonly pendingLevels: Uint8Array[][] = [];
  private readonly levelBytes: number[] = [];
  private pendingCount = 0;
  private sinceCompact = 0;
  private active: Promise<void> | null = null;
  private closed = false;

  constructor(private readonly opts: RoomWriterOptions) {}

  /** Persist `update`: now if idle, else merged into the one pending append. */
  enqueue(update: Uint8Array): void {
    if (this.closed) return; // the final compaction carries it
    this.pushPending(update);
    this.pendingCount++;
    this.active ??= this.drain();
  }

  /**
   * Stop accepting writes, drop the pending append, wait for the write in
   * flight, then write the final compaction. If that compaction fails, the
   * full state is appended instead so the dropped updates still reach disk.
   */
  async closeAndCompact(): Promise<void> {
    this.closed = true;
    this.clearPending();
    await this.active;
    const { roomId, persistence } = this.opts;
    const state = this.opts.snapshot();
    try {
      await persistence.compact(roomId, state);
    } catch (err) {
      if (isRoomReplacedError(err)) {
        console.error(
          `[collab-server] room ${roomId} was deleted and recreated elsewhere; skipping fallback append to avoid mixing rooms`,
        );
        return;
      }
      console.error(`[collab-server] compact-on-destroy error for ${roomId}; appending full state instead:`, err);
      try {
        await persistence.append(roomId, state);
      } catch (appendErr) {
        console.error(`[collab-server] fallback append failed for ${roomId}; recent updates are not on disk:`, appendErr);
      }
    }
  }

  private pushPending(update: Uint8Array): void {
    let frame = update;
    let lvl = 0;
    while (true) {
      if (lvl >= this.pendingLevels.length) {
        this.pendingLevels.push([]);
        this.levelBytes.push(0);
      }
      const bucket = this.pendingLevels[lvl];
      bucket.push(frame);
      this.levelBytes[lvl] += frame.byteLength;
      const byteCap = Math.min(MAX_LEVEL_BYTES, LEVEL0_MAX_BYTES * (1 << Math.min(lvl, 4)));
      if (bucket.length < PENDING_CHUNK_SIZE && (bucket.length < 2 || this.levelBytes[lvl] < byteCap)) {
        break;
      }
      frame = mergeUpdateFrames(bucket);
      this.pendingLevels[lvl] = [];
      this.levelBytes[lvl] = 0;
      lvl++;
    }
  }

  private takePending(): Uint8Array {
    // Fast path: a single unmerged frame on level 0 (common uncontended write).
    if (this.pendingLevels.length === 1 && this.pendingLevels[0].length === 1) {
      const single = this.pendingLevels[0][0];
      this.clearPending();
      return single;
    }
    const frames: Uint8Array[] = [];
    // Highest level holds the oldest merged frames; level 0 holds the newest.
    for (let lvl = this.pendingLevels.length - 1; lvl >= 0; lvl--) {
      for (const f of this.pendingLevels[lvl]) frames.push(f);
    }
    this.clearPending();
    return mergeUpdateFrames(frames);
  }

  private clearPending(): void {
    this.pendingLevels.length = 0;
    this.levelBytes.length = 0;
    this.pendingCount = 0;
  }

  private async drain(): Promise<void> {
    try {
      while (this.pendingCount > 0) { // closeAndCompact() clears it
        const count = this.pendingCount;
        const update = this.takePending();
        await this.writeOne(update, count);
      }
    } finally {
      this.active = null;
    }
  }

  private async writeOne(update: Uint8Array, count: number): Promise<void> {
    const { roomId, persistence, compactEvery, snapshot } = this.opts;
    try {
      await persistence.append(roomId, update);
    } catch (err) {
      // Persistence failures are logged but never block sync — the
      // in-memory state is still consistent across peers, and the next
      // successful append/compact catches up.
      console.error(`[collab-server] persistence error for room ${roomId}:`, err);
      return;
    }
    this.sinceCompact += count;
    if (this.sinceCompact >= compactEvery) {
      // Reset before compacting so a conflict or transient failure backs off
      // for another compactEvery updates instead of retrying on every edit.
      this.sinceCompact = 0;
      try {
        await persistence.compact(roomId, snapshot());
      } catch (err) {
        console.error(`[collab-server] persistence error for room ${roomId}:`, err);
      }
    }
  }
}
