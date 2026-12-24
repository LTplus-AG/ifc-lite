/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** Clears the entries of `ifc-lite-cache` that belong to no open model (#14851). */

import { heldLocks, whenUnused, type Cleared, type StoredSpace } from '../lib/storage/in-use-lock.js';
import { oneShotWorkerRun } from '../lib/workers/one-shot-worker.js';
import { beginTransaction, STORE_NAME } from './ifc-cache-connection.js';
import type { RecordSize, SizesReply } from './ifc-cache-sizes.worker.js';
import { forgetLockedUse, isLockKnown, storedModelLock } from './stored-model-lock.js';

interface Row { key: string; createdAt: number }

/** Walks the index, which reads no record. Every row, or only those written at `createdAt`. */
async function walkRows(mode: IDBTransactionMode, visit: (row: Row, store: IDBObjectStore) => void, createdAt?: number): Promise<void> {
  const tx = await beginTransaction(mode);
  return new Promise((resolve, reject) => {
    const store = tx.objectStore(STORE_NAME);
    const request = store.index('createdAt').openKeyCursor(createdAt === undefined ? null : IDBKeyRange.only(createdAt));
    request.onsuccess = () => {
      const cursor = request.result;
      if (!cursor) return;
      visit({ key: String(cursor.primaryKey), createdAt: Number(cursor.key) }, store);
      cursor.continue();
    };
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error);
  });
}

async function listRows(): Promise<Row[]> {
  const rows: Row[] = [];
  await walkRows('readonly', row => { rows.push(row); });
  return rows;
}

const readSizes = (keys: string[]): Promise<RecordSize[]> => oneShotWorkerRun<Worker, SizesReply, RecordSize[]>({
  createWorker: () => new Worker(new URL('./ifc-cache-sizes.worker.ts', import.meta.url), { type: 'module' }),
  createStartError: error => error,
  createCrashError: ({ message }) => new Error(`The sizes of the stored models were not read: ${message || 'the worker stopped'}`),
  onMessage: (reply, { resolve, reject }) => { if ('sizes' in reply) resolve(reply.sizes); else reject(new Error(reply.error)); },
  post: worker => worker.postMessage(keys),
});

/** Records that are expensive to read are read once in the life of the page. */
const remembered = new Map<string, RecordSize>();

async function listSizes(): Promise<RecordSize[]> {
  const rows = await listRows();
  const known = ({ key, createdAt }: Row) => { const size = remembered.get(key); return size?.createdAt === createdAt ? size : undefined; };
  const sizes = rows.flatMap(row => known(row) ?? []), unread = rows.filter(row => !known(row));
  if (!unread.length) return sizes;
  const read = await readSizes(unread.map(({ key }) => key));
  for (const size of read) if (size.inMemory) remembered.set(size.key, size);
  return [...sizes, ...read];
}

/** Resolves to false when the entry is no longer the one that was looked at. */
async function removeRow({ key, createdAt }: Row): Promise<boolean> {
  let removed = false;
  await walkRows('readwrite', (row, store) => {
    if (row.key !== key) return;
    store.delete(key);
    removed = true;
  }, createdAt);
  return removed;
}

export async function measureIfcCache(locks: LockManager | undefined): Promise<StoredSpace> {
  const space: StoredSpace = { used: 0, free: 0, inUse: 0, unchecked: 0 };
  const sizes = await listSizes();
  const held = locks && await heldLocks(locks);
  for (const { key, createdAt, bytes } of sizes) {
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
  for (const row of await listSizes()) {
    try {
      const outcome = await whenUnused(locks, [storedModelLock(row.key)], async () => {
        if (!isLockKnown(row.key, row.createdAt)) return 'unchecked';
        return await removeRow(row) ? 'removed' : 'inUse';
      }) ?? 'inUse';
      if (outcome !== 'removed') { result[outcome]++; continue; }
      forgetLockedUse(row.key);
      remembered.delete(row.key);
      result.freed += row.bytes;
    } catch (error) {
      console.warn('[IFC Cache] entry not cleared:', error);
      result.failed++;
    }
  }
  return result;
}
