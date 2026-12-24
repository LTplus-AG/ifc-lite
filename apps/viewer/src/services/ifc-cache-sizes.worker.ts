/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The sizes of `ifc-lite-cache` records. Up to #1707 a record held its data in memory instead of in a file on disk, and
 * reading one only for its size copies all of it, up to hundreds of MB. So it is not done on the page (#15134).
 */

import { isDedicatedWorkerScope, postWorkerMessage } from '../workers/workerScope.js';
import { beginTransaction, STORE_NAME } from './ifc-cache-connection.js';
import { entryBytes, type CacheEntry } from './ifc-cache-quota.js';

export interface RecordSize {
  key: string;
  createdAt: number;
  bytes: number;
  /** Pre-#1707 in-memory record without a scene snapshot: neither `putSceneSnapshot` nor `clearSceneSnapshot` can change its size, so remembering it by `(key, createdAt)` stays exact across tabs. */
  inMemory: boolean;
}
export type SizesReply = { sizes: RecordSize[] } | { error: string };

/** One record at a time, so that only one is in memory. What is gone meanwhile is left out. */
async function readSizes(keys: string[]): Promise<RecordSize[]> {
  const sizes: RecordSize[] = [];
  for (const key of keys) {
    const tx = await beginTransaction('readonly');
    await new Promise<void>((resolve, reject) => {
      const read = tx.objectStore(STORE_NAME).get(key);
      read.onsuccess = () => {
        const entry = read.result as CacheEntry | undefined;
        if (!entry) return;
        const { createdAt, buffer, sourceBuffer, sceneSnapshot } = entry;
        sizes.push({ key, createdAt, bytes: entryBytes(buffer, sourceBuffer, sceneSnapshot), inMemory: !(buffer instanceof Blob) && sceneSnapshot === undefined });
      };
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
      tx.onabort = () => reject(tx.error);
    });
  }
  return sizes;
}

export async function answerSizes(keys: string[]): Promise<SizesReply> {
  try {
    return { sizes: await readSizes(keys) };
  } catch (error) {
    return { error: String(error) };
  }
}

if (isDedicatedWorkerScope()) {
  self.onmessage = ({ data }: MessageEvent<string[]>) => { void answerSizes(data).then(reply => postWorkerMessage(reply)); };
}
