/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { IdbConnectionLifecycle } from './idb-connection.js';

const DB_NAME = 'ifc-lite-cache';
const DB_VERSION = 1;
export const STORE_NAME = 'models';

const connection = new IdbConnectionLifecycle('[IFC Cache]');

/**
 * Open the IndexedDB database
 */
export function openDatabase(): Promise<IDBDatabase> {
  return connection.open(() => new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, DB_VERSION);

    request.onerror = () => {
      console.error('[IFC Cache] Failed to open database:', request.error);
      reject(request.error);
    };

    request.onsuccess = () => {
      const db = request.result;

      // Verify the object store exists (handles corrupted DB state)
      if (!db.objectStoreNames.contains(STORE_NAME)) {
        console.warn('[IFC Cache] Object store missing, recreating database...');
        db.close();
        connection.reset();

        // Delete and recreate the database
        const deleteRequest = indexedDB.deleteDatabase(DB_NAME);
        deleteRequest.onsuccess = () => {
          // Retry opening after deletion
          openDatabase().then(resolve).catch(reject);
        };
        deleteRequest.onerror = () => {
          reject(new Error('Failed to recreate database'));
        };
        return;
      }

      resolve(db);
    };

    request.onupgradeneeded = (event) => {
      const db = (event.target as IDBOpenDBRequest).result;

      // Create object store for cached models
      if (!db.objectStoreNames.contains(STORE_NAME)) {
        const store = db.createObjectStore(STORE_NAME, { keyPath: 'key' });
        store.createIndex('createdAt', 'createdAt', { unique: false });
        store.createIndex('fileName', 'fileName', { unique: false });
      }
    };
  }));
}

function withConnection<T>(use: (db: IDBDatabase) => T): Promise<T> {
  return connection.withConnection(openDatabase, use);
}

/**
 * Begin a transaction on a live connection, reopening once if needed.
 *
 * The caller must use the returned transaction IMMEDIATELY: an IndexedDB
 * transaction stays active only until control returns to the event loop, and
 * every `await` on the path here settles within the same microtask checkpoint
 * (either an already-memoised connection or the open event that just fired).
 * Awaiting anything else between this call and the first request would
 * deactivate it (`TransactionInactiveError`).
 */
export function beginTransaction(mode: IDBTransactionMode): Promise<IDBTransaction> {
  return withConnection((db) => db.transaction(STORE_NAME, mode));
}

/**
 * A connection that was live a moment ago, for the callers that need the
 * `IDBDatabase` itself (the quota guard opens its own transactions). The probe
 * is an empty read-only transaction: it does no I/O, and creating it is exactly
 * the operation that throws when the connection is closed.
 */
export function liveConnection(): Promise<IDBDatabase> {
  return withConnection((db) => {
    db.transaction(STORE_NAME, 'readonly').abort();
    return db;
  });
}
