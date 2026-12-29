/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * IndexedDB cache service for IFC files
 *
 * Stores parsed IFC data and geometry in IndexedDB for fast subsequent loads.
 * Uses xxhash64 of the source file as the cache key.
 */

import type { IfcDataStore } from '@ifc-lite/parser';
import { STORE_NAME, beginTransaction, liveConnection } from './ifc-cache-connection.js';
import {
  type CacheEntry,
  QUOTA_HEADROOM_BYTES,
  availableQuotaBytes,
  ensureRoomForEntry,
  entryBytes,
} from './ifc-cache-quota.js';
import type { SceneSnapshotWrite } from './cacheService.js';
import { forgetLockedUse, noteCacheWrite, noteLockedUse } from './stored-model-lock.js';

export { openDatabase } from './ifc-cache-connection.js';
export {
  PER_ENTRY_MAX_BYTES,
  QUOTA_HEADROOM_BYTES,
  availableQuotaBytes,
  evictToFree,
  ensureRoomForEntry,
} from './ifc-cache-quota.js';

export interface CacheResult {
  /** Blob for cold-tier-era entries (disk-backed, sliceable); ArrayBuffer for older ones. */
  buffer: Blob | ArrayBuffer;
  sourceBuffer?: ArrayBuffer;
  /** Source File `lastModified` (ms) stored at write; see {@link CacheEntry}. */
  lastModified?: number;
  /** True full-file content hash (SHA-256 hex) stored at write; see {@link CacheEntry}. */
  fullSourceHash?: string;
  /** The source's `IfcSourceBytes.contentKey` at write, so a hit need not re-hash the source on the main thread. */
  sourceContentKey?: string;
  /** Meshed against its own offset, not another model's (#14592); absent on entries from before that was recorded. */
  ownFrame?: boolean;
  /** What the load retained and skipped. Absent on an entry written before #14738: unknown, not "nothing skipped". */
  dropCensus?: IfcDataStore['dropCensus'];
  /** When this entry was written; a scene snapshot only attaches to the same write. */
  createdAt?: number;
  sceneSnapshot?: Blob;
  sceneSnapshotKey?: string;
}

/** Extra validation metadata persisted alongside a cache entry (mesh-only tier). */
export interface CacheEntryMeta {
  lastModified?: number;
  fullSourceHash?: string;
  /** The source's `IfcSourceBytes.contentKey` at write, so a hit need not re-hash the source on the main thread. */
  sourceContentKey?: string;
  /** Meshed against its own offset, not another model's (#14592); absent on entries from before that was recorded. */
  ownFrame?: boolean;
  /** What the load retained and skipped. Absent on an entry written before #14738: unknown, not "nothing skipped". */
  dropCensus?: IfcDataStore['dropCensus'];
}

/**
 * Get a cached model by hash key
 */
export async function getCached(key: string): Promise<CacheResult | null> {
  try {
    const tx = await beginTransaction('readonly');
    // `return await` is load-bearing: a bare `return promise` inside a try
    // hands the promise straight to the caller, so its rejection would bypass
    // the catch below and break the load instead of degrading to a miss.
    return await new Promise((resolve, reject) => {
      const store = tx.objectStore(STORE_NAME);
      const request = store.get(key);

      request.onsuccess = () => {
        const entry = request.result as CacheEntry | undefined;
        if (entry) {
          noteLockedUse(key, entry.createdAt, entry.writeId);
          resolve({
            buffer: entry.buffer,
            sourceBuffer: entry.sourceBuffer,
            lastModified: entry.lastModified,
            fullSourceHash: entry.fullSourceHash,
            sourceContentKey: entry.sourceContentKey,
            ownFrame: entry.ownFrame,
            dropCensus: entry.dropCensus,
            createdAt: entry.createdAt,
            sceneSnapshot: entry.sceneSnapshot,
            sceneSnapshotKey: entry.sceneSnapshotKey,
          });
        } else {
          resolve(null);
        }
      };

      request.onerror = () => {
        console.error('[IFC Cache] Failed to get cache entry:', request.error);
        reject(request.error);
      };
    });
  } catch (err) {
    console.warn('[IFC Cache] Cache read failed:', err);
    return null;
  }
}

let writeSeq = 0;
const randomToken = () => {
  const bytes = globalThis.crypto?.getRandomValues?.(new Uint8Array(16));
  return bytes ? Array.from(bytes, b => b.toString(16).padStart(2, '0')).join('') : `${Math.random().toString(36).slice(2)}${Math.random().toString(36).slice(2)}`;
};
const writeIdFor = (createdAt: number) => globalThis.crypto?.randomUUID?.() ?? `${createdAt}-${++writeSeq}-${randomToken()}`;

/**
 * Store a model in the cache
 */
export async function setCached(
  key: string,
  buffer: ArrayBuffer,
  fileName: string,
  fileSize: number,
  sourceBuffer?: ArrayBuffer,
  meta?: CacheEntryMeta,
): Promise<SceneSnapshotWrite | null> {
  try {
    // A connection verified live, so a write does not silently skip just
    // because the memo was holding a closed one (the quota guard below opens
    // its own transactions, so it needs the connection, not a transaction).
    const db = await liveConnection();

    // Quota/eviction guard (prerequisite for the mesh-only tier — entries can be
    // 100s of MB): refuse oversized records and LRU-evict older entries when the
    // origin quota is tight, so a large write can't blow the quota app-wide.
    const roomOk = await ensureRoomForEntry(db, entryBytes(buffer, sourceBuffer), key);
    if (!roomOk) return null; // non-fatal: a cache miss next open is a slow load, not a crash

    // A cache write must NEVER break the load (AGENTS.md; task blocker #2): every
    // failure mode here is caught and turned into a non-fatal skip. We resolve
    // (not reject) on failure so callers can `await` without a try/catch, and we
    // wire the transaction's abort/error too — a QuotaExceededError or a
    // blob-too-large record on Safari often surfaces as a tx abort rather than a
    // request error, and without this the promise would hang forever.
    // The write's identity, once its transaction committed: a scene snapshot attaches to exactly this write.
    return await new Promise<SceneSnapshotWrite | null>((resolve) => {
      let settled = false;
      const createdAt = Date.now();
      const done = (stored = false) => {
        if (settled) return;
        settled = true;
        resolve(stored ? { createdAt, fullSourceHash: meta?.fullSourceHash } : null);
      };
      let tx: IDBTransaction;
      try {
        tx = db.transaction(STORE_NAME, 'readwrite');
      } catch (err) {
        // The connection was verified live above, so reaching here means it
        // died inside the quota guard's await. Not retried: a retry would also
        // re-run eviction, and a skipped write is a slow next load, not a
        // failure. The next operation reopens.
        console.warn('[IFC Cache] Could not open write transaction; skipping cache write', err);
        done();
        return;
      }
      const store = tx.objectStore(STORE_NAME);

      const writeId = writeIdFor(createdAt);
      const entry: CacheEntry = {
        key,
        // Blob = disk-backed in IDB → enables partial chunk reads later.
        buffer: new Blob([buffer]),
        sourceBuffer,
        fileName,
        fileSize,
        createdAt,
        writeId,
        lastModified: meta?.lastModified,
        fullSourceHash: meta?.fullSourceHash,
        sourceContentKey: meta?.sourceContentKey,
        ownFrame: meta?.ownFrame,
        dropCensus: meta?.dropCensus,
      };

      tx.oncomplete = () => { noteCacheWrite(key, createdAt, writeId); noteLockedUse(key, createdAt, writeId); done(true); };
      tx.onabort = () => {
        console.warn('[IFC Cache] Cache write transaction aborted (quota / blob too large); skipping', tx.error);
        done();
      };
      tx.onerror = () => {
        console.warn('[IFC Cache] Cache write transaction error; skipping', tx.error);
        done();
      };

      try {
        const request = store.put(entry);
        request.onerror = () => {
          // Prevent the error from also aborting the tx as an unhandled error;
          // the tx.onabort above still resolves us non-fatally.
          console.warn('[IFC Cache] Failed to cache entry (quota / blob too large); skipping', request.error);
        };
      } catch (err) {
        // Synchronous throw from put() (e.g. DataCloneError on an unclonable value).
        console.warn('[IFC Cache] Cache put threw; skipping cache write', err);
        try { tx.abort(); } catch { /* swallow-ok: IndexedDB transaction already inactive */ }
        done();
      }
    });
  } catch (err) {
    console.warn('[IFC Cache] Cache write failed:', err);
    return null;
  }
}

/**
 * Check if a cache entry exists
 */
export async function hasCached(key: string): Promise<boolean> {
  try {
    const tx = await beginTransaction('readonly');
    return await new Promise((resolve, reject) => {
      const store = tx.objectStore(STORE_NAME);
      const request = store.count(IDBKeyRange.only(key));

      request.onsuccess = () => {
        resolve(request.result > 0);
      };

      request.onerror = () => {
        reject(request.error);
      };
    });
  } catch (err) {
    console.warn('[IFC Cache] Cache existence check failed; treating as a miss:', err);
    return false;
  }
}

/**
 * Delete a cache entry; with `write`, only if it is still the one from that write
 */
export async function deleteCached(key: string, write?: SceneSnapshotWrite): Promise<void> {
  try {
    if (write) {
      if (await updateEntryOfWrite(key, write, () => 'delete')) forgetLockedUse(key);
      return;
    }
    const tx = await beginTransaction('readwrite');
    await new Promise<void>((resolve, reject) => {
      const store = tx.objectStore(STORE_NAME);
      store.delete(key);

      tx.oncomplete = () => resolve();
      tx.onabort = () => reject(tx.error);
    });
    forgetLockedUse(key);
  } catch (err) {
    console.warn('[IFC Cache] Failed to delete cache entry:', err);
  }
}

/**
 * Clear all cached models
 */
export async function clearCache(): Promise<void> {
  if (typeof navigator !== 'undefined' && typeof navigator.storage?.getDirectory === 'function') {
    await import('./opfs-cache/opfs-store.js').then((m) => m.clearOpfsSnapshotCache())
      .catch((err: unknown) => { console.warn('[IFC Cache] Failed to clear OPFS snapshot cache:', err); });
  }
  try {
    const tx = await beginTransaction('readwrite');
    await new Promise<void>((resolve, reject) => {
      const store = tx.objectStore(STORE_NAME);
      store.clear();
      tx.oncomplete = () => resolve();
      tx.onabort = () => reject(tx.error);
    });
    forgetLockedUse();
  } catch (err) {
    console.warn('[IFC Cache] Failed to clear cache:', err);
  }
}

/**
 * Get cache statistics
 */
export async function getCacheStats(): Promise<{
  entryCount: number;
  totalSize: number;
  entries: Array<{ fileName: string; fileSize: number; createdAt: Date }>;
}> {
  try {
    const tx = await beginTransaction('readonly');
    return await new Promise((resolve, reject) => {
      const store = tx.objectStore(STORE_NAME);
      const request = store.getAll();

      request.onsuccess = () => {
        const entries = request.result as CacheEntry[];
        resolve({
          entryCount: entries.length,
          totalSize: entries.reduce((sum, e) => sum + entryBytes(e.buffer), 0),
          entries: entries.map((e) => ({
            fileName: e.fileName,
            fileSize: e.fileSize,
            createdAt: new Date(e.createdAt),
          })),
        });
      };

      request.onerror = () => reject(request.error);
    });
  } catch (err) {
    console.warn('[IFC Cache] Cache stats read failed; reporting an empty cache:', err);
    return { entryCount: 0, totalSize: 0, entries: [] };
  }
}

/** Rewrite or delete the record if it is still the one from `write`, in one transaction. Resolves whether it was. */
async function updateEntryOfWrite(key: string, write: SceneSnapshotWrite, update: (entry: CacheEntry) => CacheEntry | 'delete' | null): Promise<boolean> {
  const tx = await beginTransaction('readwrite');
  return new Promise<boolean>((resolve, reject) => {
    let stored = false;
    const store = tx.objectStore(STORE_NAME);
    const read = store.get(key);
    read.onsuccess = () => {
      const entry = read.result as CacheEntry | undefined;
      if (!entry || entry.createdAt !== write.createdAt || entry.fullSourceHash !== write.fullSourceHash) return;
      const next = update(entry);
      if (!next) return;
      if (next === 'delete') store.delete(key); else store.put(next);
      stored = true;
    };
    tx.oncomplete = () => resolve(stored);
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error);
  });
}

/**
 * Attach a finished scene to the write it was built from. Compare and set in
 * one transaction: a purged or replaced entry keeps no snapshot of another
 * write's geometry. The hash separates two writes in one millisecond. Resolves
 * whether it was stored.
 */
export async function putSceneSnapshot(key: string, write: SceneSnapshotWrite, snapshot: Blob, snapshotKey: string): Promise<boolean> {
  try {
    // Optional, so it never evicts another model: the entry serves without it.
    if (await availableQuotaBytes() < snapshot.size + QUOTA_HEADROOM_BYTES) return false;
    return await updateEntryOfWrite(key, write, (entry) => (entry.buffer instanceof Blob ? { ...entry, sceneSnapshot: snapshot, sceneSnapshotKey: snapshotKey } : null));
  } catch (err) {
    console.warn('[IFC Cache] Scene snapshot write failed:', err);
    return false;
  }
}

/** Remove a snapshot that hydration refused, keeping the entry. Same write check as {@link putSceneSnapshot}. */
export async function clearSceneSnapshot(key: string, write: SceneSnapshotWrite): Promise<boolean> {
  try {
    return await updateEntryOfWrite(key, write, ({ sceneSnapshot, sceneSnapshotKey: _sceneSnapshotKey, ...entry }) => (sceneSnapshot ? entry : null));
  } catch (err) {
    console.warn('[IFC Cache] Scene snapshot removal failed:', err);
    return false;
  }
}
