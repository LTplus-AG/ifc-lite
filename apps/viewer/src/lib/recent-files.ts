/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Track recently opened model files via localStorage + IndexedDB.
 *
 * localStorage: metadata (name, size, timestamp) — for palette display.
 * IndexedDB:    actual file blobs — so recent files can be loaded instantly
 *               without the user re-selecting them from the file picker.
 *
 * Shared between the ribbon's file commands (writes) and CommandPalette (reads).
 */

import { useMemo, useSyncExternalStore } from 'react';
import { rememberInitialHistory } from './model-load-history.js';
import { markLocalModelFiles } from './reload-resume.js';

const KEY = 'ifc-lite:recent-files';
const DB_NAME = 'ifc-lite-file-cache';
// v2 adds a `timestamp` index so eviction can order records newest-first via a
// key cursor — without deserializing every stored blob (see cacheFileBlobs).
const DB_VERSION = 2;
const STORE_NAME = 'files';
const TIMESTAMP_INDEX = 'timestamp';
const MAX_CACHED_FILES = 5;
const MAX_RECENT_FILES = 10;
/** Max file size to cache (150 MB) — avoids filling IndexedDB quota */
const MAX_CACHE_SIZE = 150 * 1024 * 1024;

/**
 * One stored file. `blob` is the File itself for records written since the
 * blob cache stopped copying files into ArrayBuffers; records written before
 * that hold an ArrayBuffer. Both are valid `BlobPart`s, so reads accept either.
 */
interface CachedFileRecord {
  name: string;
  blob: Blob | ArrayBuffer;
  size: number;
  type: string;
  timestamp: number;
  /** The file's own date. Records written before #14864 lack it. */
  lastModified?: number;
}

export interface RecentFileEntry {
  name: string;
  size: number;
  timestamp: number;
}

export type RecentFileInput = {
  name: string;
  size: number;
};

// ── localStorage (metadata) ─────────────────────────────────────────────

const listeners = new Set<() => void>();

function subscribeRecentFiles(notify: () => void) {
  const changed = (event: StorageEvent) => {
    if (event.key === KEY || event.key === null) notify();
  };
  listeners.add(notify);
  window.addEventListener('storage', changed);
  return () => {
    listeners.delete(notify);
    window.removeEventListener('storage', changed);
  };
}

function recentSnapshot(): string | null {
  try {
    return localStorage.getItem(KEY);
  } catch {
    // swallow-ok: the optional recent list is unavailable when storage is blocked.
    return null;
  }
}

function isRecentFile(entry: unknown): entry is RecentFileEntry {
  if (!entry || typeof entry !== 'object') return false;
  return 'name' in entry && typeof entry.name === 'string' && entry.name.trim().length > 0
    && 'size' in entry && typeof entry.size === 'number' && Number.isSafeInteger(entry.size) && entry.size >= 0
    && 'timestamp' in entry && typeof entry.timestamp === 'number' && Number.isFinite(new Date(entry.timestamp).getTime());
}

function parseRecentFiles(value: string | null): RecentFileEntry[] {
  try {
    // Only usable rows count as load history for browsers predating the
    // completion marker. A corrupt row must not hide its valid siblings, and a
    // tampered or legacy value is capped like a write.
    const parsed: unknown = JSON.parse(value ?? '[]');
    return Array.isArray(parsed) ? parsed.filter(isRecentFile).slice(0, MAX_RECENT_FILES) : [];
  } catch { return []; }
}

export function getRecentFiles(): RecentFileEntry[] {
  return parseRecentFiles(recentSnapshot());
}

/** Keep the displayed rows and the pre-marker onboarding fallback in sync. */
export function useRecentFiles(): RecentFileEntry[] {
  const snapshot = useSyncExternalStore(subscribeRecentFiles, recentSnapshot, () => null);
  return useMemo(() => parseRecentFiles(snapshot), [snapshot]);
}

// Browser uploads don't expose filesystem paths, so the file name is the
// dedup key.
function recentKey(f: { name: string }): string {
  return `name:${f.name}`;
}

export function recordRecentFiles(files: RecentFileInput[]) {
  try {
    const incomingKeys = new Set(files.map(recentKey));
    const previous = getRecentFiles();
    if (files.length) rememberInitialHistory(previous.length > 0);
    const existing = previous.filter(f => !incomingKeys.has(recentKey(f)));
    const entries: RecentFileEntry[] = files.map(f => ({
      name: f.name,
      size: f.size,
      timestamp: Date.now(),
    }));
    localStorage.setItem(KEY, JSON.stringify([...entries, ...existing].slice(0, MAX_RECENT_FILES)));
  } catch (err) {
    console.warn('[recent-files] failed to persist recent files metadata', err);
    return;
  }
  // The browser only sends storage events to other tabs.
  for (const notify of listeners) notify();
}

/** Format bytes into human-readable size */
export function formatFileSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(0)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

// ── IndexedDB (file blob cache) ─────────────────────────────────────────

function openDB(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      // The versionchange transaction — needed to reach an existing store when
      // upgrading v1 → v2 (createObjectStore only runs on a fresh create).
      const tx = req.transaction;
      const store = db.objectStoreNames.contains(STORE_NAME)
        ? tx!.objectStore(STORE_NAME)
        : db.createObjectStore(STORE_NAME, { keyPath: 'name' });
      // Records have always carried a `timestamp`; the index just lets eviction
      // walk them ordered without reading the blobs.
      if (!store.indexNames.contains(TIMESTAMP_INDEX)) {
        store.createIndex(TIMESTAMP_INDEX, 'timestamp', { unique: false });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
    // `blocked` fires when another connection still holds the database at an
    // older version. It is not an outcome: it fires IN ADDITION TO success or
    // error, and earlier — the request stays pending until the blocking
    // connection goes away, and only then does it run upgradeneeded/success.
    // Left unhandled, the promise sits unsettled for as long as the other tab
    // lives, and every awaiting caller parks with it (a click on a recent file
    // would simply do nothing, with no error). Reject so the callers reach
    // their catch and degrade to "no cache" now instead of waiting.
    req.onblocked = () => {
      reject(
        new Error(`[recent-files] IndexedDB upgrade to v${DB_VERSION} blocked by another open connection`),
      );
      // Having rejected, nobody is left to receive the connection this request
      // will still deliver once the blocker closes — so close it here. An
      // orphan holds the database at DB_VERSION and blocks the NEXT upgrade,
      // which would trade the hang above for a hang one version later. This
      // handler replaces the resolver only on the path that already rejected;
      // an open that never reported `blocked` keeps resolving normally.
      req.onsuccess = () => req.result.close();
    };
  });
}

/** Cache file blobs in IndexedDB for instant reload from palette. */
export async function cacheFileBlobs(files: File[]): Promise<void> {
  // Every caller hands over files the user just opened from disk: those are the
  // models a stale-deployment reload may bring back (./reload-resume.ts).
  markLocalModelFiles(files);
  let db: IDBDatabase | undefined;
  try {
    // Only stage up to the cache capacity. The store keeps at most
    // MAX_CACHED_FILES entries, so writing every file of a large multi-file drop
    // just to evict most of them afterwards is wasteful — keep the last-selected
    // ones (the eviction below keeps newest by timestamp anyway).
    const eligible = files.filter((f) => f.size <= MAX_CACHE_SIZE).slice(-MAX_CACHED_FILES);

    // Store the File itself, not its bytes. IndexedDB persists a Blob by
    // reference into its own disk-backed blob store, so the write never
    // materialises the file on the main-thread heap. The previous
    // `await file.arrayBuffer()` read every eligible file (up to 5 x 150 MB)
    // into memory a second time, on top of the copy the loader already holds,
    // and kept it alive until the transaction committed. The records are built
    // synchronously, so nothing is awaited inside the transaction and its
    // auto-commit (TransactionInactiveError on the next put) cannot fire early.
    const records: CachedFileRecord[] = eligible.map((file) => ({
      name: file.name,
      blob: file,
      size: file.size,
      type: file.type,
      timestamp: Date.now(),
      lastModified: file.lastModified,
    }));
    if (records.length === 0) return;

    db = await openDB();
    const tx = db.transaction(STORE_NAME, 'readwrite');
    const store = tx.objectStore(STORE_NAME);

    for (const record of records) {
      store.put(record);
    }

    // Evict old entries beyond MAX_CACHED_FILES. Walk the `timestamp` index
    // newest-first with a KEY cursor — it yields only the index key + primary
    // key, never the record value, so legacy records holding ArrayBuffers (up
    // to ~750 MB) are never deserialized just to sort by timestamp.
    const cursorReq = store.index(TIMESTAMP_INDEX).openKeyCursor(null, 'prev');
    let kept = 0;
    cursorReq.onsuccess = () => {
      const cursor = cursorReq.result;
      if (!cursor) return;
      kept++;
      if (kept > MAX_CACHED_FILES) {
        store.delete(cursor.primaryKey);
      }
      cursor.continue();
    };

    await new Promise<void>((resolve, reject) => {
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  } catch (err) {
    console.warn('[recent-files] failed to cache file blobs', err);
  } finally {
    // Every early exit from the block above used to skip this, leaving the
    // connection open for the life of the tab. An orphaned connection at the
    // current version also blocks the next DB_VERSION upgrade — see openDB's
    // `onblocked`. Close on every path.
    db?.close();
  }
}

/**
 * List the names of files currently in the blob cache (keys only, no blobs).
 * Cheap enough to call on every palette open so callers can decide cache
 * hit/miss synchronously, without an `await` that would drop the user
 * activation a file dialog needs.
 */
export async function getCachedFileNames(): Promise<string[]> {
  let db: IDBDatabase | undefined;
  try {
    db = await openDB();
    const tx = db.transaction(STORE_NAME, 'readonly');
    const req = tx.objectStore(STORE_NAME).getAllKeys();
    const keys = await new Promise<IDBValidKey[]>((resolve, reject) => {
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
    return keys.map(String);
  } catch (err) {
    // Called on every palette open, but only ONCE per open — not a render loop.
    console.warn('[recent-files] could not list the cached files', err);
    return [];
  } finally {
    db?.close();
  }
}

/** Retrieve a cached file blob and reconstruct a File object. */
export async function getCachedFile(target: string | RecentFileEntry): Promise<File | null> {
  const name = typeof target === 'string' ? target : target.name;
  let db: IDBDatabase | undefined;
  try {
    db = await openDB();
    const tx = db.transaction(STORE_NAME, 'readonly');
    const store = tx.objectStore(STORE_NAME);
    const req = store.get(name);
    const result = await new Promise<CachedFileRecord | undefined>((resolve, reject) => {
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
    if (!result) return null;
    // Without its date the file would count as changed now, and its stored model would be deleted (#14864).
    // 0 stands for an unknown date: the stored model is then checked by content.
    const lastModified = result.lastModified ?? (result.blob instanceof File ? result.blob.lastModified : 0);
    const file = new File([result.blob], result.name, { type: result.type || 'application/octet-stream', lastModified });
    markLocalModelFiles([file]);
    return file;
  } catch (err) {
    // The caller falls back to the file picker, which looks to the user like
    // the cache simply missed — name the real cause here. One per click.
    console.warn(`[recent-files] could not read "${name}" from the blob cache`, err);
    return null;
  } finally {
    db?.close();
  }
}
