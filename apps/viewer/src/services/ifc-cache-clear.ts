/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** Clears the entries of `ifc-lite-cache` that belong to no open model (#14851). */

import { heldLocks, whenUnused, type Cleared, type StoredSpace } from '../lib/storage/in-use-lock.js';
import { beginTransaction, STORE_NAME } from './ifc-cache-connection.js';
import { entryBytes, type CacheEntry } from './ifc-cache-quota.js';
import { forgetLockedUse, isLockKnown, storedModelLock } from './stored-model-lock.js';

interface Row { key: string; createdAt: number; bytes: number }

/** One record at a time: an old one can hold a whole file in memory. */
async function listRows(): Promise<Row[]> {
  const tx = await beginTransaction('readonly');
  return new Promise((resolve, reject) => {
    const rows: Row[] = [];
    const request = tx.objectStore(STORE_NAME).openCursor();
    request.onsuccess = () => {
      const cursor = request.result;
      if (!cursor) return;
      const { key, createdAt, buffer, sourceBuffer, sceneSnapshot } = cursor.value as CacheEntry;
      rows.push({ key, createdAt, bytes: entryBytes(buffer, sourceBuffer, sceneSnapshot) });
      cursor.continue();
    };
    tx.oncomplete = () => resolve(rows);
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error);
  });
}

/** Resolves to false when the entry is no longer the one that was looked at. */
async function removeRow({ key, createdAt }: Row): Promise<boolean> {
  const tx = await beginTransaction('readwrite');
  return new Promise((resolve, reject) => {
    const store = tx.objectStore(STORE_NAME);
    let removed = false;
    const read = store.get(key);
    read.onsuccess = () => {
      if ((read.result as CacheEntry | undefined)?.createdAt !== createdAt) return;
      store.delete(key);
      removed = true;
    };
    tx.oncomplete = () => resolve(removed);
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error);
  });
}

export async function measureIfcCache(locks: LockManager | undefined): Promise<StoredSpace> {
  const space: StoredSpace = { used: 0, free: 0, inUse: 0, unchecked: 0 };
  const held = locks && await heldLocks(locks);
  for (const { key, createdAt, bytes } of await listRows()) {
    space.used += bytes;
    if (held?.has(storedModelLock(key))) space.inUse++;
    else if (!held || !isLockKnown(key, createdAt)) space.unchecked++;
    else space.free += bytes;
  }
  return space;
}

export async function clearIfcCache(locks: LockManager | undefined): Promise<Cleared> {
  const result: Cleared = { freed: 0, inUse: 0, unchecked: 0, failed: 0 };
  if (!locks) return { ...result, unchecked: (await listRows()).length };
  for (const row of await listRows()) {
    try {
      const outcome = await whenUnused(locks, [storedModelLock(row.key)], async () => {
        if (!isLockKnown(row.key, row.createdAt)) return 'unchecked';
        return await removeRow(row) ? 'removed' : 'inUse';
      }) ?? 'inUse';
      if (outcome !== 'removed') { result[outcome]++; continue; }
      forgetLockedUse(row.key);
      result.freed += row.bytes;
    } catch (error) {
      console.warn('[IFC Cache] entry not cleared:', error);
      result.failed++;
    }
  }
  return result;
}
