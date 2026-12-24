/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * "Clear stored models" (#14851). Exactly three stores, all built by the viewer from the user's file: the streamed
 * files, the copies for fast reopening, and the geometry cache. Nothing else is opened here. Copies of a model that
 * is open or loading in any tab stay, and so does whatever cannot be told apart from them.
 */

import { OPFS_CACHE_ROOT_DIR, OPFS_GENERATION_LOCK_PREFIX } from '../../services/opfs-cache/opfs-format.js';
import { forgetOpfsSnapshots } from '../../services/opfs-cache/opfs-store.js';
import { clearIfcCache, measureIfcCache } from '../../services/ifc-cache-clear.js';
import { storedModelLock } from '../../services/stored-model-lock.js';
import { clearFolders, measureFolders, type FolderKind, type StorageEnv } from '../unbounded/opfs-folder-cleanup.js';
import { UNBOUNDED_OPFS_ROOT_DIR } from '../unbounded/opfs-storage-host.js';
import type { Cleared, StoredSpace } from './in-use-lock.js';

/** `entryDirName` puts the start of the cache key first, which names the file. */
const FILE_OF_FOLDER = /^e_(ifc-\d+-[0-9a-f]+)-/;
/** A copy without its first file is never opened. */
const SNAPSHOTS: FolderKind = {
  name: /^e_[A-Za-z0-9_-]+$/,
  files: ['gpu.bin', 'meta.bin', 'source.bin', 'cpu.bin'],
  locks: name => {
    const file = FILE_OF_FOLDER.exec(name)?.[1];
    return [OPFS_GENERATION_LOCK_PREFIX + name, ...(file ? [storedModelLock(`${file}-`)] : [])];
  },
  // Writing a copy takes this lock, so none is removed half written.
  turn: OPFS_CACHE_ROOT_DIR,
};

/** Private windows of some browsers refuse the folder. Then nothing is stored in it. */
async function hasFolders(env: StorageEnv): Promise<boolean> {
  if (typeof env.storage?.getDirectory !== 'function') return false;
  try {
    await env.storage.getDirectory();
    return true;
  } catch (error) {
    if ((error as { name?: string } | null)?.name === 'SecurityError') return false;
    throw error;
  }
}

/** A store that cannot be read must not stop the others. It counts as one entry that nobody could look at. */
async function each<T extends object>(work: Array<() => Promise<T>>, unread: T): Promise<T[]> {
  const results = await Promise.allSettled(work.map(run => run()));
  return results.map(result => {
    if (result.status === 'fulfilled') return result.value;
    console.warn('[storage] a store of models cannot be read:', result.reason);
    return unread;
  });
}

export async function measureStoredModels(env: StorageEnv = navigator): Promise<StoredSpace> {
  const empty: StoredSpace = { used: 0, free: 0, inUse: 0, unchecked: 0 };
  const folders = (rootDir: string, kind?: FolderKind) => async () => (await hasFolders(env) ? measureFolders(env, rootDir, kind) : empty);
  const spaces = await each([
    folders(UNBOUNDED_OPFS_ROOT_DIR), folders(OPFS_CACHE_ROOT_DIR, SNAPSHOTS), () => measureIfcCache(env.locks),
  ], { ...empty, unchecked: 1 });
  return spaces.reduce((sum, space) => ({
    used: sum.used + space.used, free: sum.free + space.free, inUse: sum.inUse + space.inUse, unchecked: sum.unchecked + space.unchecked,
  }), empty);
}

export async function clearStoredModels(env: StorageEnv = navigator): Promise<Cleared> {
  const empty: Cleared = { freed: 0, inUse: 0, unchecked: 0, failed: 0 };
  const results = await each<Cleared>([
    async () => (await hasFolders(env) ? clearFolders(env, UNBOUNDED_OPFS_ROOT_DIR) : empty),
    async () => {
      if (!await hasFolders(env)) return empty;
      const { touched, ...cleared } = await clearFolders(env, OPFS_CACHE_ROOT_DIR, SNAPSHOTS);
      if (touched.size) await forgetOpfsSnapshots(touched).catch((error: unknown) => {
        console.warn('[storage] list of copies not updated:', error);
        cleared.failed++; // it still names the files
      });
      return cleared;
    },
    () => clearIfcCache(env.locks),
  ], { ...empty, failed: 1 });
  return results.reduce((sum, result) => ({
    freed: sum.freed + result.freed, inUse: sum.inUse + result.inUse, unchecked: sum.unchecked + result.unchecked, failed: sum.failed + result.failed,
  }), empty);
}
