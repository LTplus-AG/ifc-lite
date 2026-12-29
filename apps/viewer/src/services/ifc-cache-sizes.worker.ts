/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The sizes of `ifc-lite-cache` records. Up to #1707 a record held its data in memory instead of in a file on disk, and
 * reading one only for its size copies all of it, up to hundreds of MB. So it is not done on the page (#15134).
 */

import { isDedicatedWorkerScope, postWorkerMessage } from '../workers/workerScope.js';
import { beginTransaction, openDatabase, STORE_NAME } from './ifc-cache-connection.js';
import { entryBytes, type CacheEntry } from './ifc-cache-quota.js';

export interface RecordSize {
  key: string;
  createdAt: number;
  writeId?: string;
  bytes: number;
  /** Pre-#1707 in-memory record without a scene snapshot: neither `putSceneSnapshot` nor `clearSceneSnapshot` can change its size, so remembering it by `(key, createdAt)` stays exact across tabs. */
  inMemory: boolean;
}

export type CacheWorkerRequest =
  | { kind: 'sizes'; keys: string[] }
  | { kind: 'delete'; key: string; createdAt: number; writeId?: string };

export type CacheWorkerReply =
  | { kind: 'sizes'; sizes: RecordSize[]; failed: string[] }
  | { kind: 'delete'; removed: boolean; freed: number }
  | { error: string };

/** One record at a time, so that only one is in memory. A per-key read failure leaves that key intact and continues; whole-DB open failure still rejects. */
async function readSizes(keys: string[]): Promise<{ sizes: RecordSize[]; failed: string[] }> {
  const sizes: RecordSize[] = [];
  const failed: string[] = [];
  if (!keys.length) return { sizes, failed };
  await openDatabase();
  for (const key of keys) {
    try {
      const tx = await beginTransaction('readonly');
      const record = await new Promise<RecordSize | null>((resolve, reject) => {
        let found: RecordSize | null = null;
        const read = tx.objectStore(STORE_NAME).get(key);
        read.onsuccess = () => {
          const entry = read.result as CacheEntry | undefined;
          if (!entry) return;
          const { createdAt, writeId, buffer, sourceBuffer, sceneSnapshot } = entry;
          found = {
            key,
            createdAt,
            writeId,
            bytes: entryBytes(buffer, sourceBuffer, sceneSnapshot),
            inMemory: !(buffer instanceof Blob) && sceneSnapshot === undefined,
          };
        };
        read.onerror = () => reject(read.error);
        tx.oncomplete = () => resolve(found);
        tx.onerror = () => reject(tx.error);
        tx.onabort = () => reject(tx.error);
      });
      if (record) sizes.push(record);
    } catch (error) {
      console.warn('[IFC Cache] entry size not read:', error);
      failed.push(key);
    }
  }
  return { sizes, failed };
}

/** Atomically verify identity, measure actual current bytes, and delete inside one worker transaction (no page-thread payload read). */
async function deleteMatchingRecord({ key, createdAt, writeId }: Extract<CacheWorkerRequest, { kind: 'delete' }>): Promise<{ removed: boolean; freed: number }> {
  const tx = await beginTransaction('readwrite');
  return new Promise((resolve, reject) => {
    let removed = false;
    let freed = 0;
    const store = tx.objectStore(STORE_NAME);
    const read = store.get(key);
    read.onsuccess = () => {
      const entry = read.result as CacheEntry | undefined;
      if (!entry || entry.createdAt !== createdAt || entry.writeId !== writeId) return;
      freed = entryBytes(entry.buffer, entry.sourceBuffer, entry.sceneSnapshot);
      store.delete(key);
      removed = true;
    };
    read.onerror = () => reject(read.error);
    tx.oncomplete = () => resolve({ removed, freed });
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error);
  });
}

export async function answerCacheRequest(request: CacheWorkerRequest): Promise<CacheWorkerReply> {
  try {
    if (request.kind === 'sizes') return { kind: 'sizes', ...(await readSizes(request.keys)) };
    return { kind: 'delete', ...(await deleteMatchingRecord(request)) };
  } catch (error) {
    return { error: String(error) };
  }
}

if (isDedicatedWorkerScope()) {
  self.onmessage = ({ data }: MessageEvent<CacheWorkerRequest>) => { void answerCacheRequest(data).then(reply => postWorkerMessage(reply)); };
}
