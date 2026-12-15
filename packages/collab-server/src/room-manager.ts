/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Room manager.
 *
 * Each room owns:
 *   - one in-memory Y.Doc that all peers in the room sync against
 *   - a set of WebSocket connections
 *   - an Awareness instance forwarded over the same connections
 *
 * Updates are persisted via the supplied `Persistence`. Compaction kicks
 * in every `compactEvery` updates per spec §12.2.
 */

import { sweepExpiredAcrossRooms } from './principal-expiry.js';
import { Room } from './room.js';
import type { VerifyDecision, VerifyMessageFn, RoomOptions, PeerConnection } from './room-types.js';

// Public surface lives in room-types.ts and room.ts (module-size budget, AGENTS.md);
// re-exported here unchanged so this split is not a public API move.
export { Room };
export type { VerifyDecision, VerifyMessageFn, RoomOptions, PeerConnection };

export interface RoomManagerOptions extends RoomOptions {
  /** Soft cap on simultaneous rooms (default 1024). */
  maxRooms?: number;
}

export interface RoomCounters {
  update?: () => void;
  reject?: (reason: string) => void;
}

export class RoomManager {
  private readonly rooms = new Map<string, Promise<Room>>();
  /** Wall-clock ms when a room last had >0 peers, or 0 if never observed. */
  private readonly lastActiveAt = new Map<string, number>();
  private readonly options: RoomManagerOptions;
  /** In-flight unloads by id; a reload waits for the final compaction. */
  private readonly unloading = new Map<string, Promise<void>>();
  private idleTimer: ReturnType<typeof setInterval> | null = null;
  private counters: RoomCounters = {};
  private closed = false; // set by shutdown(): a join mid-setup must not load a room it missed

  constructor(options: RoomManagerOptions) {
    this.options = options;
    if (options.idleUnloadMs && options.idleUnloadMs > 0) {
      // Sweep at half the idle window so eviction granularity is reasonable.
      const sweepMs = Math.max(1_000, Math.floor(options.idleUnloadMs / 2));
      this.idleTimer = setInterval(() => {
        void this.sweepIdle();
      }, sweepMs);
      // Don't keep the Node event loop alive solely for this timer.
      this.idleTimer.unref?.();
    }
  }

  async getOrCreate(roomId: string): Promise<Room> {
    if (this.closed) throw new Error('@ifc-lite/collab-server: room manager is shut down');
    let pending = this.rooms.get(roomId);
    if (pending) {
      this.lastActiveAt.set(roomId, Date.now());
      return pending;
    }
    const max = this.options.maxRooms ?? 1024;
    if (this.rooms.size >= max) {
      throw new Error(`@ifc-lite/collab-server: room limit (${max}) reached`);
    }
    const counters = this.counters;
    const verifyMessage = this.options.verifyMessage;
    pending = (async () => {
      // The old instance's final compaction REPLACES the persisted log (every
      // backend), so loading and appending before it lands loses our appends.
      await this.unloading.get(roomId);
      const room = new Room(roomId, { ...this.options, counters, verifyMessage });
      // `new Room(...)` already started disposables (notably y-protocols'
      // `Awareness`, which self-starts a `setInterval` renewal/eviction
      // timer in its constructor) and wired `doc`/`awareness` listeners.
      // If loadFromDisk() throws, `room` is never returned to any caller,
      // so nothing outside this closure can reach it to dispose those
      // handles — they would otherwise leak for the life of the process.
      // Tear the half-built room down here, where we still hold the only
      // reference, then rethrow so the promise still rejects as before.
      //
      // Use disposeUnloaded(), NOT destroy(): destroy() ends with a final
      // compact() of `room.doc` onto the persisted log, and on this path
      // `room.doc` is empty or partial (that is what loadFromDisk() failing
      // means). A transient EMFILE/ENOSPC blip -- or a corrupt log -- would
      // otherwise be turned into permanent data loss by the "cleanup" that
      // runs right here.
      try {
        await room.loadFromDisk();
      } catch (err) {
        await room.disposeUnloaded().catch((disposeErr) => {
          console.error(`[collab-server] disposeUnloaded error for ${roomId} (original error wins):`, disposeErr);
        });
        throw err;
      }
      return room;
    })();
    // Evict the cached promise if initialization fails so a transient load
    // error or a corrupt persisted log does not permanently brick the room
    // (and does not keep occupying a maxRooms slot / break sweepIdle's await).
    pending.catch((err) => {
      // Surface the failure: a broken loadFromDisk() (corrupt persisted log or
      // a transient init error) must stay diagnosable, not vanish silently.
      console.error(`[collab-server] room load failed (room=${roomId}):`, err);
      // Only delete if it is still the same poisoned promise (avoid clobbering
      // a successful re-create that may have replaced it concurrently).
      if (this.rooms.get(roomId) === pending) {
        this.rooms.delete(roomId);
        this.lastActiveAt.delete(roomId);
      }
    });
    this.rooms.set(roomId, pending);
    this.lastActiveAt.set(roomId, Date.now());
    return pending;
  }

  /**
   * Inject counters used by `Room.handleMessage` to bump metric values.
   * The manager forwards them to every newly-loaded room.
   */
  setCounters(counters: RoomCounters): void {
    this.counters = counters;
    // Apply to already-loaded rooms via their internal hook.
    for (const pending of this.rooms.values()) {
      void pending.then((room) => room.setCounters(counters));
    }
  }

  /** Server stop only: refuse loads for good (from this call on), then unloadAll(). */
  async shutdown(): Promise<void> {
    if (this.idleTimer) clearInterval(this.idleTimer); // the manager never serves again
    this.closed = true;
    await this.unloadAll();
  }

  list(): string[] {
    return Array.from(this.rooms.keys());
  }

  /** The pending Room for a loaded room id, or undefined when not loaded.
   *  Unlike `getOrCreate` this never creates: admin actions (kick) target only
   *  rooms that actually exist. */
  peek(roomId: string): Promise<Room> | undefined {
    return this.rooms.get(roomId);
  }

  /** Snapshot of `(roomId, peerCount)` for diagnostics / tests. */
  async stats(): Promise<Array<{ roomId: string; peerCount: number; idleMs: number }>> {
    const out: Array<{ roomId: string; peerCount: number; idleMs: number }> = [];
    const now = Date.now();
    for (const [roomId, pending] of this.rooms) {
      let room: Room;
      try {
        room = await pending;
      } catch {
        // A poisoned (rejected) load promise is evicted by getOrCreate's
        // own .catch handler; skip it here so one bad room can't abort stats.
        continue;
      }
      out.push({
        roomId,
        peerCount: room.peerCount,
        idleMs: now - (this.lastActiveAt.get(roomId) ?? now),
      });
    }
    return out;
  }

  async unload(roomId: string): Promise<void> {
    const pending = this.rooms.get(roomId);
    if (!pending) return;
    this.rooms.delete(roomId);
    this.lastActiveAt.delete(roomId);
    await this.trackUnload(roomId, pending.then((room) => room.destroy()));
  }

  private trackUnload(roomId: string, task: Promise<void>): Promise<void> {
    const settled = task.catch((err) => {
      console.error(`[collab-server] unload failed for ${roomId}:`, err);
    });
    this.unloading.set(roomId, settled);
    void settled.then(() => {
      if (this.unloading.get(roomId) === settled) this.unloading.delete(roomId);
    });
    return task;
  }

  /** Evict every room; manager and idle sweep keep serving. All settle, each failure is logged, the first rethrown. */
  async unloadAll(): Promise<void> {
    const settled = await Promise.allSettled(Array.from(this.rooms.keys(), (id) => this.unload(id)));
    // Unloads the idle sweep already started: their compaction must land too.
    // Drain until empty so an unload tracked after this snapshot still counts.
    while (this.unloading.size > 0) await Promise.all(this.unloading.values());
    const failed = settled.flatMap((r) => (r.status === 'rejected' ? [r.reason] : []));
    for (const err of failed) console.error('[collab-server] room unload failed:', err);
    if (failed.length > 0) throw failed[0];
  }

  /**
   * Unload any room with zero peers that has been idle longer than
   * `idleUnloadMs`. The persistence layer holds the durable copy, so
   * unloading is non-destructive — the room is rehydrated on next
   * connect.
   */
  async sweepIdle(): Promise<string[]> {
    const idleMs = this.options.idleUnloadMs;
    if (!idleMs || idleMs <= 0) return [];
    const now = Date.now();
    const candidates: Array<[string, Promise<Room>]> = [];
    for (const [roomId, pending] of this.rooms) {
      let room: Room;
      try {
        room = await pending;
      } catch {
        // A poisoned (rejected) load promise is evicted by getOrCreate's
        // own .catch handler; skip it so one bad room can't abort the sweep.
        continue;
      }
      if (room.peerCount > 0) {
        // Active rooms reset the idle clock.
        this.lastActiveAt.set(roomId, now);
        continue;
      }
      const lastActive = this.lastActiveAt.get(roomId) ?? now;
      if (now - lastActive >= idleMs) candidates.push([roomId, pending]);
    }
    const unloaded: string[] = [];
    for (const [roomId, pending] of candidates) {
      // Re-check at unload time: a peer may have joined while an earlier
      // candidate compacted, and unloading it would close a live socket.
      const room = await pending;
      if (this.rooms.get(roomId) !== pending || room.peerCount > 0) continue;
      if (Date.now() - (this.lastActiveAt.get(roomId) ?? 0) < idleMs) continue;
      this.rooms.delete(roomId);
      this.lastActiveAt.delete(roomId);
      // destroy() marks the room destroyed synchronously: no join slips in.
      await this.trackUnload(roomId, room.destroy());
      unloaded.push(roomId);
    }
    return unloaded;
  }

  /** Across every loaded room; see principal-expiry.ts. Timer: server.ts. */
  sweepExpiredPrincipals(now: number = Date.now()): Promise<number> {
    return sweepExpiredAcrossRooms(this.rooms.values(), now);
  }
}
