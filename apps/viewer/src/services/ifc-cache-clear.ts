/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** Clears the entries of `ifc-lite-cache` that belong to no open model (#14851). */

import { heldLocks, whenUnused, type Cleared, type StoredSpace } from '../lib/storage/in-use-lock.js';
import { oneShotWorkerRun } from '../lib/workers/one-shot-worker.js';
import { beginTransaction, STORE_NAME } from './ifc-cache-connection.js';
import type { CacheWorkerReply, CacheWorkerRequest, RecordSize } from './ifc-cache-sizes.worker.js';
import { forgetLockedUse, isLockKnown, matchesRememberedWrite, storedModelLock } from './stored-model-lock.js';

interface Row { key: string; createdAt: number }

/** Walks the index, which reads no record. */
async function listRows(): Promise<Row[]> {
  const rows: Row[] = [];
  const tx = await beginTransaction('readonly');
  await new Promise<void>((resolve, reject) => {
    const request = tx.objectStore(STORE_NAME).index('createdAt').openKeyCursor();
    request.onsuccess = () => {
      const cursor = request.result;
      if (!cursor) return;
      rows.push({ key: String(cursor.primaryKey), createdAt: Number(cursor.key) });
      cursor.continue();
    };
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error);
  });
  return rows;
}

function runCacheWorker<K extends CacheWorkerRequest['kind']>(
  request: Extract<CacheWorkerRequest, { kind: K }>,
): Promise<Extract<CacheWorkerReply, { kind: K }>> {
  return oneShotWorkerRun<Worker, CacheWorkerReply, Extract<CacheWorkerReply, { kind: K }>>({
    createWorker: () => new Worker(new URL('./ifc-cache-sizes.worker.ts', import.meta.url), { type: 'module' }),
    createStartError: error => error,
    createCrashError: ({ message }) => new Error(`The stored models cache worker stopped: ${message || 'worker error'}`),
    onMessage: (reply, { resolve, reject }) => {
      if ('error' in reply) reject(new Error(reply.error));
      else if (reply.kind === request.kind) resolve(reply as Extract<CacheWorkerReply, { kind: K }>);
      else reject(new Error(`Unexpected cache worker reply: ${reply.kind}`));
    },
    post: worker => worker.postMessage(request),
  });
}

/** Records that are expensive to read are read once in the life of the page. */
const remembered = new Map<string, RecordSize>();

async function listSizes(): Promise<{ sizes: RecordSize[]; failed: string[] }> {
  const rows = await listRows();
  const sizes: RecordSize[] = [], unread: Row[] = [];
  for (const row of rows) {
    const cached = remembered.get(row.key);
    if (cached && cached.createdAt === row.createdAt && matchesRememberedWrite(row.key, row.createdAt, cached.writeId)) {
      sizes.push(cached);
    } else {
      remembered.delete(row.key);
      unread.push(row);
    }
  }
  if (!unread.length) return { sizes, failed: [] };
  const read = await runCacheWorker({ kind: 'sizes', keys: unread.map(({ key }) => key) });
  for (const size of read.sizes) if (size.inMemory) remembered.set(size.key, size);
  return { sizes: [...sizes, ...read.sizes], failed: read.failed };
}

export async function measureIfcCache(locks: LockManager | undefined): Promise<StoredSpace> {
  const space: StoredSpace = { used: 0, free: 0, inUse: 0, unchecked: 0 };
  const { sizes, failed } = await listSizes();
  space.unchecked += failed.length;
  const held = locks && await heldLocks(locks);
  for (const { key, createdAt, writeId, bytes } of sizes) {
    space.used += bytes;
    if (held?.has(storedModelLock(key))) space.inUse++;
    else if (!held || !isLockKnown(key, createdAt, writeId)) space.unchecked++;
    else space.free += bytes;
  }
  return space;
}

export async function clearIfcCache(locks: LockManager | undefined): Promise<Cleared> {
  const result: Cleared = { freed: 0, inUse: 0, unchecked: 0, failed: 0 };
  if (!locks) return { ...result, unchecked: (await listRows()).length };
  const { sizes, failed } = await listSizes();
  result.failed += failed.length;
  for (const row of sizes) {
    try {
      const outcome = await whenUnused(locks, [storedModelLock(row.key)], async () => {
        if (!isLockKnown(row.key, row.createdAt, row.writeId)) return { kind: 'unchecked' as const };
        const deleted = await runCacheWorker({ kind: 'delete', key: row.key, createdAt: row.createdAt, writeId: row.writeId });
        if (!deleted.removed) {
          remembered.delete(row.key);
          return { kind: 'inUse' as const };
        }
        forgetLockedUse(row.key);
        remembered.delete(row.key);
        return { kind: 'removed' as const, freed: deleted.freed };
      }) ?? { kind: 'inUse' as const };
      if (outcome.kind !== 'removed') { result[outcome.kind]++; continue; }
      result.freed += outcome.freed;
    } catch (error) {
      console.warn('[IFC Cache] entry not cleared:', error);
      result.failed++;
    }
  }
  return result;
}
