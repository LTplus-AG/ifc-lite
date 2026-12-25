/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { IfcDataStore } from '@ifc-lite/parser';
import { heldLocks, whenUnused } from '../lib/storage/in-use-lock.js';
import { STORE_NAME } from './ifc-cache-connection.js';
import { forgetLockedUse, storedModelLock } from './stored-model-lock.js';

export interface CacheEntry {
  key: string;
  /** The serialized .ifc-lite cache. Written as a Blob since the v13 cold
   *  tier (issue #1682 phase 3b): IndexedDB Blobs are disk-backed, so a
   *  retained handle enables `slice()` PARTIAL reads of geometry chunks
   *  without holding the whole entry in memory. Older entries hold an
   *  ArrayBuffer — readers accept both. */
  buffer: Blob | ArrayBuffer;
  sourceBuffer?: ArrayBuffer; // Original IFC source for on-demand property extraction
  fileName: string;
  fileSize: number;
  createdAt: number;
  /** Per-write token so a same-millisecond replacement never matches a planned eviction or clear (#14851). Absent on legacy entries. */
  writeId?: string;
  /**
   * The source File's `lastModified` (ms epoch) at write. On a mesh-only hit,
   * a differing fresh mtime means the on-disk file changed → treat as a miss.
   * `0`/absent = unknown (fall back to the full-hash revalidation).
   */
  lastModified?: number;
  /**
   * TRUE full-file content hash of the source (SHA-256 hex) at write. Used to
   * VALIDATE a mesh-only hit against the fresh buffer in the background — this is
   * the source-of-truth guard the O(1) spread key can't provide. Stored here in
   * the record, DISTINCT from the header's `sourceHash` and the key's spread
   * fingerprint. Absent when Web Crypto was unavailable at write.
   */
  fullSourceHash?: string;
  /** The source's `IfcSourceBytes.contentKey` at write, so a hit need not re-hash the source on the main thread. */
  sourceContentKey?: string;
  /** Meshed against its own offset, not another model's (#14592); absent on entries from before that was recorded. */
  ownFrame?: boolean;
  /** What the load retained and skipped. Absent on an entry written before #14738: unknown, not "nothing skipped". */
  dropCensus?: IfcDataStore['dropCensus'];
  /** The finished scene, attached after finalize (`putSceneSnapshot`). A second Blob, so deleting the record purges both and old readers ignore it. */
  sceneSnapshot?: Blob;
  /** The renderer policy `sceneSnapshot` was built under. */
  sceneSnapshotKey?: string;
}

/**
 * Per-entry hard ceiling (1.5GB). A single cache record above this is refused so
 * one pathological model can't blow the whole origin quota. The mesh-only tier
 * caps source at 400MB but its decoded geometry can be larger, so the ceiling is
 * comfortably above that while still catching a runaway blob.
 */
export const PER_ENTRY_MAX_BYTES = 1.5 * 1024 * 1024 * 1024;

/**
 * Free-space headroom to keep below the origin quota after a write, so we never
 * write right up to the limit (a full quota fails future writes app-wide and can
 * trip browser eviction of the whole origin). A fixed 128MB is enough to clear
 * the edge without over-reserving on large quotas.
 */
export const QUOTA_HEADROOM_BYTES = 128 * 1024 * 1024;

/** Bytes a cache record occupies on disk (cache buffer + optional source). */
export function entryBytes(buffer: Blob | ArrayBuffer, sourceBuffer?: ArrayBuffer, sceneSnapshot?: Blob): number {
  const bufferBytes = buffer instanceof Blob ? buffer.size : buffer.byteLength;
  return bufferBytes + (sourceBuffer?.byteLength ?? 0) + (sceneSnapshot?.size ?? 0);
}

/**
 * Best-effort free bytes remaining in the origin's storage quota. Returns
 * `Infinity` when the Storage API is unavailable (older Safari / blocked) so the
 * caller falls back to the per-entry ceiling alone rather than refusing writes.
 */
export async function availableQuotaBytes(): Promise<number> {
  try {
    if (typeof navigator !== 'undefined' && navigator.storage?.estimate) {
      const { quota, usage } = await navigator.storage.estimate();
      if (typeof quota === 'number' && typeof usage === 'number') {
        return Math.max(0, quota - usage);
      }
    }
  } catch (err) {
    console.warn('[IFC Cache] storage.estimate() failed; skipping quota guard', err);
  }
  return Infinity;
}

/**
 * Free at least `targetBytes` by evicting least-recently-created entries (oldest
 * `createdAt` first), skipping `keepKey` (the entry we're about to (over)write)
 * and the entries of models that are open in any tab.
 *
 * NON-DESTRUCTIVE ON FAILURE: it first walks the eligible entries oldest-first
 * and only deletes them if their combined size actually reaches `targetBytes`.
 * If even evicting every eligible entry would fall short, it deletes NOTHING and
 * returns `false`. This matters for a large model on a tight-quota device (e.g.
 * mobile Safari): without it, we would throw away the user's other cached models
 * to make room for a write that can't fit anyway — a pure loss. Returns whether
 * enough room was freed. All deletions commit in one transaction, and until then nobody can open their models: a load
 * waits for the lock (`holdStoredModel`) before it reads.
 */
export async function evictToFree(db: IDBDatabase, targetBytes: number, keepKey: string): Promise<boolean> {
  const locks = globalThis.navigator?.locks;
  // A model may be opened after its lock was looked at. Then this plans again without it.
  for (let round = 0; round < EVICTION_ROUNDS; round++) {
    const held = locks && await heldLocks(locks);
    const victims = await planEviction(db, targetBytes, key => key !== keepKey && !held?.has(storedModelLock(key)));
    if (!victims) return false;
    if (!victims.length) return true;
    const remove = () => deleteVictims(db, victims, targetBytes);
    // Browsers without Web Locks evict as before #14851: with no other way to free space, a full cache would never take
    // a new entry again.
    if (await (locks ? whenUnused(locks, [...new Set(victims.map(({ key }) => storedModelLock(key)))], remove) : remove())) return true;
  }
  return false;
}

const EVICTION_ROUNDS = 3;
interface Victim { key: string; createdAt: number; writeId?: string }

/** The oldest entries that together have `targetBytes`, or null when all that may go have less. */
function planEviction(db: IDBDatabase, targetBytes: number, mayGo: (key: string) => boolean): Promise<Victim[] | null> {
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, 'readonly');
    const cursorReq = tx.objectStore(STORE_NAME).index('createdAt').openCursor(); // ascending = oldest first
    const victims: Victim[] = [];
    let bytes = 0;
    cursorReq.onsuccess = () => {
      const cursor = cursorReq.result;
      if (!cursor || bytes >= targetBytes) return;
      const { key, createdAt, writeId, buffer, sourceBuffer, sceneSnapshot } = cursor.value as CacheEntry;
      if (mayGo(key)) {
        bytes += entryBytes(buffer, sourceBuffer, sceneSnapshot);
        victims.push({ key, createdAt, writeId });
      }
      cursor.continue();
    };
    tx.oncomplete = () => resolve(bytes >= targetBytes ? victims : null);
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error);
  });
}

/** Delete all victims, or none when they are no longer the entries that were planned or no longer enough. */
function deleteVictims(db: IDBDatabase, victims: readonly Victim[], targetBytes: number): Promise<boolean> {
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, 'readwrite');
    const store = tx.objectStore(STORE_NAME);
    let bytes = 0, seen = 0, same = 0, deleted = false;
    for (const { key, createdAt, writeId } of victims) {
      const read = store.get(key);
      read.onsuccess = () => {
        const entry = read.result as CacheEntry | undefined;
        if (entry?.createdAt === createdAt && entry.writeId === writeId) {
          same++;
          bytes += entryBytes(entry.buffer, entry.sourceBuffer, entry.sceneSnapshot);
        }
        if (++seen < victims.length || same < seen || bytes < targetBytes) return;
        for (const victim of victims) store.delete(victim.key);
        deleted = true;
      };
    }
    tx.oncomplete = () => {
      if (deleted) for (const { key } of victims) forgetLockedUse(key);
      resolve(deleted);
    };
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error);
  });
}

/**
 * Make room for a `bytes`-sized entry: refuse oversized records, then (if the
 * Storage API reports a tight quota) LRU-evict older entries until it fits.
 * Returns `true` when the write should proceed, `false` when it must be skipped.
 */
export async function ensureRoomForEntry(db: IDBDatabase, bytes: number, keepKey: string): Promise<boolean> {
  if (bytes > PER_ENTRY_MAX_BYTES) {
    console.warn(`[IFC Cache] Entry ${(bytes / 1024 / 1024).toFixed(0)}MB exceeds per-entry ceiling; skipping cache write`);
    return false;
  }

  const available = await availableQuotaBytes();
  if (available === Infinity) return true; // no quota signal — rely on the ceiling
  const required = bytes + QUOTA_HEADROOM_BYTES;
  if (available >= required) return true;

  const need = required - available;
  try {
    const freedEnough = await evictToFree(db, need, keepKey);
    if (freedEnough) return true;
  } catch (err) {
    console.warn('[IFC Cache] LRU eviction failed; skipping cache write', err);
    return false;
  }

  console.warn(`[IFC Cache] Insufficient quota headroom (need ${(need / 1024 / 1024).toFixed(0)}MB after eviction); skipping cache write`);
  return false;
}
