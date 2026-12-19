/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */


import { compute, ready } from './engine';
import { modelFingerprint, parseBinding, rebindStudy } from './study-binding';
import { validStudy, validStudyName } from './study-schema';
import type { Study } from './types';

export { modelFingerprint, rebindStudy } from './study-binding';

const DATABASE = 'ifc-lite-solar-analysis';
const STORE = 'studies';
const MAX_STUDIES = 32;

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
 * Ask the solver itself whether it can build these surroundings again, with the worker's input but
 * without the model's roofs, which a saved study does not hold. Returns its reason if it cannot.
 */
async function unsolvable({ context, options }: Study): Promise<string | null> {
  if (!context) return null;
  const { osm, terrain, settings, latitude, longitude } = context.snapshot;
  await ready();
  try {
    compute<null>('surroundings', { ...options.site, ...settings, latitude, longitude, osm: JSON.parse(osm), ground: terrain.near });
    return null;
  } catch (error) {
    return error instanceof Error ? error.message : String(error);
  }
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
  const reason = await unsolvable(snapshot);
  if (reason) throw new Error(`Invalid solar study surroundings: ${reason}`);
  await transaction('readwrite', async store => {
    if (await request(store.count()) >= MAX_STUDIES && await request(store.getKey(snapshot.name)) === undefined) {
      throw new Error('Solar study library is full. Delete a study before saving a new one.');
    }
    await request(store.put(snapshot, snapshot.name));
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
  const study = await transaction<unknown>('readonly', store => request(store.get(name)));
  if (study === undefined) throw new Error('Saved solar study was not found.');
  if (!validStoredStudy(study) || study.name !== name) throw new Error('Invalid saved solar study.');
  const reason = await unsolvable(study);
  if (reason) throw new Error(`Invalid saved solar study surroundings: ${reason}`);
  return study;
}

export async function deleteStudy(name: string): Promise<void> {
  if (!validStudyName(name)) throw new Error('Invalid solar study name.');
  await transaction('readwrite', async store => {
    await request(store.delete(name));
  });
}
