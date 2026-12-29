/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */


import { oneShotWorkerRun } from '../workers/one-shot-worker';
import { workerCrash, workerMessageError, type Job, type Update } from './run';
import { modelFingerprint, parseBinding, rebindStudy } from './study-binding';
import { validStudy, validStudyName } from './study-schema';
import type { Study } from './types';

export { modelFingerprint, rebindStudy } from './study-binding';

const DATABASE = 'ifc-lite-solar-analysis';
const STORE = 'studies';
const MAX_STUDIES = 32;
// Far longer than any accepted extract needs, even on a slow phone.
const CHECK_TIMEOUT_MS = 120_000;

function request<T>(operation: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    operation.onsuccess = () => resolve(operation.result);
    operation.onerror = () => reject(operation.error);
  });
}

async function transaction<T>(mode: IDBTransactionMode, run: (store: IDBObjectStore) => Promise<T>): Promise<T> {
  const open = indexedDB.open(DATABASE, 1);
  const db = await new Promise<IDBDatabase>((resolve, reject) => {
    let blocked = false;
    open.onblocked = () => {
      blocked = true;
      reject(new Error('Solar study storage is blocked by another open connection.'));
    };
    open.onupgradeneeded = () => open.result.createObjectStore(STORE);
    open.onsuccess = () => {
      if (blocked) open.result.close();
      else resolve(open.result);
    };
    open.onerror = () => reject(open.error);
  });
  try {
    const tx = db.transaction(STORE, mode);
    const committed = new Promise<void>((resolve, reject) => {
      tx.oncomplete = () => resolve();
      tx.onabort = () => reject(tx.error ?? new Error('Solar study storage transaction aborted.'));
    });
    const [result] = await Promise.all([run(tx.objectStore(STORE)), committed]);
    return result;
  } finally {
    db.close();
  }
}

function validStoredStudy(study: unknown): study is Study {
  if (!validStudy(study)) return false;
  // Empty fingerprints explicitly mark archive-only studies from dirty models.
  const binding = parseBinding(study.fingerprint);
  if (study.fingerprint !== '' && !binding) return false;
  return study.faces.every(face => face.guid.trim() !== '' && (!binding || binding.participants.has(face.model)));
}

/**
 * Ask the solver itself whether it can build these surroundings again, with the study's input but
 * without the model's roofs, which a saved study does not hold. Returns its reason if it cannot.
 * A large extract takes about half a second, so this runs in the study worker.
 */
async function unsolvable({ context, options }: Study): Promise<string | null> {
  if (!context) return null;
  const { osm, terrain, settings, latitude, longitude } = context.snapshot;
  return oneShotWorkerRun<Worker, Update, string | null>({
    createWorker: () => new Worker(new URL('../../workers/solar.worker.ts', import.meta.url), { type: 'module' }),
    timeoutMs: CHECK_TIMEOUT_MS,
    createStartError: error => error,
    createTimeoutError: () => new Error('The solar study worker stopped responding.'),
    createCrashError: workerCrash,
    createMessageError: workerMessageError,
    post: worker => worker.postMessage({
      check: { site: options.site, settings, latitude, longitude, osm, ground: terrain.near },
    } satisfies Job),
    onMessage(data, { resolve, reject }) {
      if ('refused' in data) resolve(data.refused);
      else if ('error' in data) reject(new Error(data.error));
    },
  });
}

let writes: Promise<unknown> = Promise.resolve();
/**
 * Saves and deletes take effect in the order they were asked for, however long each check
 * takes. The order belongs to the library, because the panel can close and open in between.
 */
function inOrder<T>(write: () => Promise<T>): Promise<T> {
  const result = writes.then(write);
  writes = result.catch(() => { /* swallow-ok: the caller gets the error through `result`; the queue only waits */ });
  return result;
}

export async function saveStudy(study: Study): Promise<void> {
  if (!validStoredStudy(study)) throw new Error('Invalid solar study or study size exceeds storage limits.');
  // Check ownership against the original workspace only. A stale snapshot
  // may still be archived after the user edits or closes its models.
  const binding = parseBinding(study.fingerprint);
  if (binding && study.fingerprint === modelFingerprint([...binding.participants])) {
    const rebound = rebindStudy(study);
    if (!rebound || rebound.faces.some((face, i) =>
      face.id !== study.faces[i].id || face.model !== study.faces[i].model)) {
      throw new Error('Invalid solar study receiver identity.');
    }
  }
  const snapshot = structuredClone(study);
  await inOrder(async () => {
    const reason = await unsolvable(snapshot);
    if (reason) throw new Error(`Invalid solar study surroundings: ${reason}`);
    await transaction('readwrite', async store => {
      if (await request(store.count()) >= MAX_STUDIES && await request(store.getKey(snapshot.name)) === undefined) {
        throw new Error('Solar study library is full. Delete a study before saving a new one.');
      }
      await request(store.put(snapshot, snapshot.name));
    });
  });
}

export async function listStudies(): Promise<string[]> {
  return transaction('readonly', async store => {
    const keys = await request(store.getAllKeys(undefined, MAX_STUDIES + 1));
    if (keys.length > MAX_STUDIES || !keys.every(validStudyName)) throw new Error('Invalid solar study library index.');
    return keys;
  });
}

export async function loadStudy(name: string): Promise<Study> {
  if (!validStudyName(name)) throw new Error('Invalid solar study name.');
  await writes; // a save of this study may still be on its way
  const study = await transaction<unknown>('readonly', store => request(store.get(name)));
  if (study === undefined) throw new Error('Saved solar study was not found.');
  if (!validStoredStudy(study) || study.name !== name) throw new Error('Invalid saved solar study.');
  const reason = await unsolvable(study);
  if (reason) throw new Error(`Invalid saved solar study surroundings: ${reason}`);
  return study;
}

export async function deleteStudy(name: string): Promise<void> {
  if (!validStudyName(name)) throw new Error('Invalid solar study name.');
  await inOrder(() => transaction('readwrite', async store => {
    await request(store.delete(name));
  }));
}
