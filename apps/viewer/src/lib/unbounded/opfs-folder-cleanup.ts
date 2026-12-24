/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Removes the stored indexes of streamed files that nobody has open, oldest use first (#14767).
 *
 * A folder is in use while a storage worker holds its Web Lock, from before its first read until the worker ends.
 * Removal needs that lock for itself and never waits for it. Tabs on an older version hold no lock, but their files
 * are open, and the browser refuses to remove an open file: `CACHE_FILES` starts with the ones they open first.
 */

import { RING_SEGMENT_COUNT } from './tile-cache-ring.js';

/**
 * What all folders together should stay below. A target, not a ceiling: folders in use are never removed for it, and it
 * is looked at only when a new index is complete.
 */
export const STORED_FOLDERS_TARGET_BYTES = 10 * 1024 ** 3;
/** Enough to open a file whose index is complete. Chrome gives a file at least 1 MiB at a time. */
const OPEN_BYTES = 16 * 1024 ** 2;
/** The load waits this long for a lock or a removal. What takes longer goes on beside it. */
const WAIT_MS = 5_000;

const LAST_USED_FILE = 'last_used';
/**
 * Every file of a folder, in the order of removal. All of them are made from the user's IFC file. The manifest goes
 * first: without it a folder that is only half removed is never read. A folder with anything else in it stays.
 */
const CACHE_FILES: readonly string[] = [
  'manifest.json',
  ...['props', 'types', 'voids', 'styles', 'materials', 'tile_products', 'guid'].flatMap(name => [`${name}.run`, `${name}.sst`]),
  ...Array.from({ length: RING_SEGMENT_COUNT }, (_, i) => `tiles_cache_${i}.bin`),
  'blocks.bin', 'tiles_meta.bin', 'hlod.bin', 'protos.bin', 'spatial_tree.bin', LAST_USED_FILE,
];
/** `x_` is a `spareFolder`. */
const FOLDER_NAME = /^[mx]_[0-9a-f]{64}$/;
const CLEANUP_LOCK = 'ifc-lite:unbounded-cleanup';
const folderLock = (name: string) => `ifc-lite:unbounded:${name}`;

type Directory = FileSystemDirectoryHandle & { values(): AsyncIterable<FileSystemHandle> };
export type StorageEnv = Pick<Navigator, 'storage' | 'locks'>;
interface StoredFolder { name: string; bytes: number; lastUsed: number; finished: boolean }

async function waitFor(work: Promise<void>): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<void>(resolve => { timer = setTimeout(resolve, WAIT_MS); });
  try {
    await Promise.race([work, late]);
  } finally {
    clearTimeout(timer);
    work.catch((error: unknown) => console.debug('[opfs-storage] clean-up of stored folders:', error));
  }
}

/**
 * Keep a folder from being removed for as long as this worker lives. False when another tab does not let go of it: it
 * is removing the folder, and may go on at any time. The folder must then not be read or written.
 */
export function holdFolder(locks: LockManager | undefined, name: string): Promise<boolean> {
  if (!locks) return Promise.resolve(true); // Then `makeRoom` removes nothing either.
  return new Promise(resolve => {
    let late = false;
    const timer = setTimeout(() => { late = true; resolve(false); }, WAIT_MS);
    locks.request(folderLock(name), { mode: 'shared' }, () => {
      if (late) return undefined;
      clearTimeout(timer);
      resolve(true);
      return new Promise<never>(() => {});
    }).catch((error: unknown) => {
      // No tab gets a lock then, so none removes anything.
      console.warn('[opfs-storage] folder lock failed:', error);
      clearTimeout(timer);
      resolve(true);
    });
  });
}

/** A folder for one session that no other tab knows. It is never found again, so it is among the first to go. */
export function spareFolder(): string {
  return `x_${Array.from(crypto.getRandomValues(new Uint8Array(32)), byte => byte.toString(16).padStart(2, '0')).join('')}`;
}

/** Opening a finished folder writes nothing else, so its files would keep their old dates. */
export async function markUsed(dir: { writeSmallFile(name: string, data: Uint8Array): Promise<void> }): Promise<void> {
  await dir.writeSmallFile(LAST_USED_FILE, Uint8Array.of(1));
}

/** Null for a folder that is not only our cache. Its last use is the date of its newest file. */
async function inspect(dir: Directory): Promise<StoredFolder | null> {
  const folder: StoredFolder = { name: dir.name, bytes: 0, lastUsed: 0, finished: false };
  for await (const entry of dir.values()) {
    if (entry.kind !== 'file' || !CACHE_FILES.includes(entry.name)) return null;
    const file = await (entry as FileSystemFileHandle).getFile();
    folder.bytes += file.size;
    folder.lastUsed = Math.max(folder.lastUsed, file.lastModified);
    if (entry.name === 'manifest.json') folder.finished = file.size > 0 && dir.name.startsWith('m_');
  }
  return folder;
}

async function listFolders(base: Directory): Promise<StoredFolder[]> {
  const folders: StoredFolder[] = [];
  for await (const entry of base.values()) {
    if (entry.kind !== 'directory' || !FOLDER_NAME.test(entry.name)) continue;
    try {
      const folder = await inspect(entry as Directory);
      if (folder) folders.push(folder);
    } catch (error) {
      console.debug('[opfs-storage] skipped a stored folder that cannot be read:', error);
    }
  }
  return folders;
}

function removeUnused(base: Directory, locks: LockManager, name: string): Promise<boolean> {
  return locks.request(folderLock(name), { ifAvailable: true }, async lock => {
    if (!lock) return false;
    try {
      const dir = await base.getDirectoryHandle(name);
      for (const file of CACHE_FILES) {
        await dir.removeEntry(file).catch((error: unknown) => {
          if ((error as { name?: string } | null)?.name !== 'NotFoundError') throw error;
        });
      }
      // Not recursive: whatever else has appeared in it stays.
      await base.removeEntry(name);
      return true;
    } catch (error) {
      console.debug('[opfs-storage] a stored folder stays:', error);
      return false;
    }
  });
}

async function openBase(env: StorageEnv, rootDir: string): Promise<Directory | null> {
  const root = await env.storage.getDirectory();
  try {
    return await root.getDirectoryHandle(rootDir) as Directory;
  } catch (error) {
    if ((error as { name?: string } | null)?.name === 'NotFoundError') return null;
    throw error;
  }
}

/** All stored folders, and the ones that nobody uses in the order in which they go. */
async function survey(env: StorageEnv, base: Directory): Promise<{ all: StoredFolder[]; idle: StoredFolder[] }> {
  const { held = [] } = await env.locks.query();
  const inUse = new Set(held.map(lock => lock.name));
  const all = await listFolders(base);
  // Without a finished index there is nothing to open again, so those go first.
  const idle = all.filter(folder => !inUse.has(folderLock(folder.name)))
    .sort((a, b) => Number(a.finished) - Number(b.finished) || a.lastUsed - b.lastUsed);
  return { all, idle };
}

const sizeOf = (list: StoredFolder[]) => list.reduce((total, folder) => total + folder.bytes, 0);

/** Remove folders from the front until `bytes` are free. Nothing (more) goes once it is clear that they never will be. */
async function free(env: StorageEnv, base: Directory, folders: StoredFolder[], bytes: number): Promise<void> {
  let freed = 0, left = sizeOf(folders);
  for (const folder of folders) {
    if (freed >= bytes || freed + left < bytes) return;
    left -= folder.bytes;
    if (await removeUnused(base, env.locks, folder.name)) freed += folder.bytes;
  }
}

/**
 * What to remove for `requiredBytes`: `bytes` of these folders, from the front. No folders and 0 bytes when there is
 * room already, null when removing them all would not be enough.
 */
async function planRoom(
  env: StorageEnv, base: Directory, own: string, requiredBytes: number, full: boolean,
): Promise<{ folders: StoredFolder[]; bytes: number } | null> {
  const { all, idle } = await survey(env, base);
  const mine = all.find(folder => folder.name === own);
  const mineIdle = idle.filter(folder => folder === mine);
  const others = idle.filter(folder => folder !== mine);
  let bytes = requiredBytes;
  if (full) {
    // What a stopped scan has written is there again for the next one.
    if (mine && !mine.finished && !mineIdle.length && mine.bytes < requiredBytes) bytes -= mine.bytes;
  } else {
    const { quota, usage } = await env.storage.estimate();
    if (quota === undefined || usage === undefined) return null;
    bytes -= quota - usage;
  }
  if (bytes <= 0) return { folders: [], bytes: 0 };
  // Its own finished index is worth keeping: it opens without a scan.
  const enough = full ? OPEN_BYTES : bytes;
  if (mine?.finished && sizeOf(others) >= enough) return { folders: others, bytes: enough };
  const folders = [...mineIdle, ...others];
  return sizeOf(folders) >= bytes ? { folders, bytes } : null;
}

async function makeRoomFor(env: StorageEnv, rootDir: string, own: string, requiredBytes: number, full: boolean): Promise<void> {
  const base = await openBase(env, rootDir);
  const plan = base && await planRoom(env, base, own, requiredBytes, full);
  if (plan) await free(env, base, plan.folders, plan.bytes);
}

/** Whether `makeRoom` would do any good. Only looks, so it is safe to ask before anything else about the load is known. */
export async function canMakeRoom(env: StorageEnv, rootDir: string, own: string, requiredBytes: number, full: boolean): Promise<boolean> {
  if (!env.locks) return false;
  let possible = false;
  await waitFor(openBase(env, rootDir).then(async base => {
    possible = base !== null && await planRoom(env, base, own, requiredBytes, full) !== null;
  }));
  return possible;
}

/** Back to the target size, now that the folder `own` has been filled. */
async function trim(env: StorageEnv, rootDir: string, own: string): Promise<void> {
  const base = await openBase(env, rootDir);
  if (!base) return;
  const { all, idle } = await survey(env, base);
  await free(env, base, idle.filter(folder => folder.name !== own), sizeOf(all) - STORED_FOLDERS_TARGET_BYTES);
}

/** One tab at a time, or two would each remove a folder where one is enough. */
async function alone(env: StorageEnv, work: () => Promise<void>): Promise<void> {
  if (env.locks) await waitFor(env.locks.request(CLEANUP_LOCK, work));
}

/**
 * Make `requiredBytes` available for the file `own` by removing the folders that were opened longest ago, or remove
 * nothing when that is not enough. `full`: the browser has refused a write, whatever its estimate says.
 */
export const makeRoom = (env: StorageEnv, rootDir: string, own: string, requiredBytes: number, full: boolean): Promise<void> =>
  alone(env, () => makeRoomFor(env, rootDir, own, requiredBytes, full));

/** Keep all folders together below `STORED_FOLDERS_TARGET_BYTES`, as far as the ones in use allow. */
export const trimFolders = (env: StorageEnv, rootDir: string, own: string): Promise<void> =>
  alone(env, () => trim(env, rootDir, own));
