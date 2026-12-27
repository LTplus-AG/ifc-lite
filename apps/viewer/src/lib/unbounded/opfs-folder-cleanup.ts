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

import { heldLocks, holdShared, limited, whenUnused, type Cleared, type StoredSpace } from '../storage/in-use-lock.js';
import { RING_SEGMENT_COUNT } from './tile-cache-ring.js';

/**
 * What all folders together should stay below. A target, not a ceiling: folders in use are never removed for it, and it
 * is looked at only when a new index is complete.
 */
export const STORED_FOLDERS_TARGET_BYTES = 10 * 1024 ** 3;
/** Enough to open a file whose index is complete. Chrome gives a file at least 1 MiB at a time. */
const OPEN_BYTES = 16 * 1024 ** 2;

const LAST_USED_FILE = 'last_used';
/**
 * Every file of a folder, in the order of removal. All of them are made from the user's IFC file. The manifest goes
 * first: without it a folder that is only half removed is never read. A folder with anything else in it stays.
 */
const CACHE_FILES: readonly string[] = [
  'manifest.json',
  ...['props', 'types', 'voids', 'styles', 'materials', 'tile_products', 'guid'].flatMap(name => [`${name}.run`, `${name}.sst`]),
  ...Array.from({ length: RING_SEGMENT_COUNT }, (_, i) => `tiles_cache_${i}.bin`),
  'blocks.bin', 'tiles_meta.bin', 'hlod.bin', 'protos.bin', 'spatial_tree.bin',
  'shadowed.bin', 'duplicate-ids.tmp', LAST_USED_FILE,
];
/** `x_` is a `spareFolder`. */
const FOLDER_NAME = /^[mx]_[0-9a-f]{64}$/;
const CLEANUP_LOCK = 'ifc-lite:unbounded-cleanup';
const folderLock = (name: string) => `ifc-lite:unbounded:${name}`;

/** Folders of stored data, one for each model file. */
export interface FolderKind {
  /** Only a folder with such a name is looked at. */
  name: RegExp;
  /** Every file of a folder, in the order of removal. */
  files: readonly string[];
  /** Whoever uses a folder holds one of these. */
  locks(name: string): string[];
  /** Whoever removes folders holds this one, so that only one tab does. */
  turn: string;
}
const STREAMED: FolderKind = { name: FOLDER_NAME, files: CACHE_FILES, locks: name => [folderLock(name)], turn: CLEANUP_LOCK };

type Directory = FileSystemDirectoryHandle & { values(): AsyncIterable<FileSystemHandle> };
export type StorageEnv = Pick<Navigator, 'storage' | 'locks'>;
interface StoredFolder { name: string; bytes: number; lastUsed: number; finished: boolean }

/**
 * Keep a folder from being removed for as long as this worker lives. False without the lock: another tab may be
 * removing the folder, or do so at any time. It must then not be read or written.
 */
export async function holdFolder(locks: LockManager | undefined, name: string): Promise<boolean> {
  if (!locks) return true; // Then `makeRoom` removes nothing either.
  return await holdShared(locks, folderLock(name)) !== null;
}

/** Keep a folder from being removed until the returned function is called. Asks for its lock at once and waits for nothing. */
export function keepFolder(locks: LockManager | undefined, name: string): () => void {
  let release = () => {};
  const kept = new Promise<void>(resolve => { release = resolve; });
  locks?.request(folderLock(name), { mode: 'shared' }, () => kept)
    .catch((error: unknown) => console.debug('[opfs-storage] no lock on a stored folder:', error));
  return release;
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
async function inspect(dir: Directory, { files } = STREAMED): Promise<StoredFolder | null> {
  const folder: StoredFolder = { name: dir.name, bytes: 0, lastUsed: 0, finished: false };
  for await (const entry of dir.values()) {
    if (entry.kind !== 'file' || !files.includes(entry.name)) return null;
    const file = await (entry as FileSystemFileHandle).getFile();
    folder.bytes += file.size;
    folder.lastUsed = Math.max(folder.lastUsed, file.lastModified);
    if (entry.name === 'manifest.json') folder.finished = file.size > 0 && dir.name.startsWith('m_');
  }
  return folder;
}

async function listFolders(base: Directory, kind = STREAMED, onSkipped?: () => void): Promise<StoredFolder[]> {
  const folders: StoredFolder[] = [];
  for await (const entry of base.values()) {
    if (entry.kind !== 'directory' || !kind.name.test(entry.name)) continue;
    try {
      const folder = await inspect(entry as Directory, kind);
      if (folder) folders.push(folder);
      else onSkipped?.();
    } catch (error) {
      onSkipped?.();
      console.debug('[opfs-storage] skipped a stored folder that cannot be read:', error);
    }
  }
  return folders;
}

/**
 * Remove a folder, unless somebody uses it or has used it since `folder` was looked at.
 *
 * A tab on an older version takes no lock. When it begins to index the same file again in the middle of a removal, it
 * may lose the files it has already closed. Its model stays whole, and the next visit indexes the file once more.
 */
async function removeUnused(
  base: Directory, locks: LockManager, folder: StoredFolder, late?: AbortSignal, kind = STREAMED,
): Promise<'removed' | 'in-use' | 'failed'> {
  return await whenUnused(locks, kind.locks(folder.name), async () => {
    try {
      const dir = await base.getDirectoryHandle(folder.name) as Directory;
      if ((await inspect(dir, kind))?.lastUsed !== folder.lastUsed || late?.aborted) return 'in-use';
      for (const file of kind.files) {
        await dir.removeEntry(file).catch((error: unknown) => {
          if ((error as { name?: string } | null)?.name !== 'NotFoundError') throw error;
        });
      }
      // Not recursive: whatever else has appeared in it stays.
      await base.removeEntry(folder.name);
      return 'removed';
    } catch (error) {
      console.debug('[opfs-storage] a stored folder stays:', error);
      return 'failed';
    }
  }) ?? 'in-use';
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

interface Survey { all: StoredFolder[]; idle: StoredFolder[]; inUse: Set<string | undefined> }

/** All stored folders, and the ones that nobody uses in the order in which they go. */
async function survey(env: StorageEnv, base: Directory): Promise<Survey> {
  const inUse = await heldLocks(env.locks);
  const all = await listFolders(base);
  // Without a finished index there is nothing to open again, so those go first.
  const idle = all.filter(folder => !inUse.has(folderLock(folder.name)))
    .sort((a, b) => Number(a.finished) - Number(b.finished) || a.lastUsed - b.lastUsed);
  return { all, idle, inUse };
}

const sizeOf = (list: StoredFolder[]) => list.reduce((total, folder) => total + folder.bytes, 0);

/**
 * `missing` tells how many bytes still have to go when all folders together have `now` bytes, and `choose` which folders
 * may, from the front. `own` is the file of a load that has not opened its folder yet.
 */
interface Plan { missing: (now: number) => number; choose: (idle: StoredFolder[]) => StoredFolder[]; own?: string }

/**
 * Remove folders until enough has gone, whoever removed it. Everything is looked at again before each folder, so what
 * a removal freed before it failed counts too. Nothing (more) goes once it is clear that it will not be enough, or that
 * another tab has opened the file of this load.
 */
async function carryOut(env: StorageEnv, base: Directory, { missing, choose, own }: Plan, late?: AbortSignal): Promise<void> {
  const tried = new Set<string>();
  for (;;) {
    const { all, idle, inUse } = await survey(env, base);
    if (late?.aborted || (own !== undefined && inUse.has(folderLock(own)))) return;
    const bytes = missing(sizeOf(all));
    const left = choose(idle).filter(folder => !tried.has(folder.name));
    if (bytes <= 0 || sizeOf(left) < bytes) return;
    const next = left[0]!;
    tried.add(next.name);
    await removeUnused(base, env.locks, next, late);
  }
}

/** What to remove for a load of the file `own`, or null when nothing helps. `full`: the browser refuses a write. */
async function planRoom(
  env: StorageEnv, base: Directory, own: string, requiredBytes: number, full: boolean,
): Promise<Plan | null> {
  const { all, idle, inUse } = await survey(env, base);
  // Another tab has this file open, so its files are locked and this load fails anyway.
  if (inUse.has(folderLock(own))) return null;
  const { quota, usage } = await env.storage.estimate();
  if (quota === undefined || usage === undefined) return null;
  // The storage check comes again after this. It asks the browser for the space, and then writes.
  const short = requiredBytes - (quota - usage), before = sizeOf(all);
  const missing = (bytes: number) => (now: number) => bytes - (before - now);
  const others = (list: StoredFolder[]) => list.filter(folder => folder.name !== own);
  // Its own finished index is worth keeping: it opens without a scan.
  const forIndex = Math.max(short, full ? OPEN_BYTES : 0);
  if (all.some(folder => folder.name === own && folder.finished) && sizeOf(others(idle)) >= forIndex) {
    return { missing: missing(forIndex), choose: others, own };
  }
  const bytes = Math.max(short, full ? requiredBytes : 0);
  const ownFirst = (list: StoredFolder[]) => [...list.filter(folder => folder.name === own), ...others(list)];
  return sizeOf(idle) >= bytes ? { missing: missing(bytes), choose: ownFirst, own } : null;
}

/**
 * `work` for a load, which waits `WAIT_MS` for it. Then it goes on with `otherwise`, and nothing more is removed for it
 * but the folder that was begun.
 */
async function forLoad<T>(
  env: StorageEnv, rootDir: string, otherwise: T, work: (base: Directory, late: AbortSignal) => Promise<T>,
): Promise<T> {
  if (!env.locks) return otherwise;
  return limited(late => Promise.race([
    new Promise<T>(resolve => { late.addEventListener('abort', () => resolve(otherwise)); }),
    openBase(env, rootDir).then(base => (base ? work(base, late) : otherwise)),
  ]));
}

/** One tab at a time, or two would each remove a folder where one is enough. */
const alone = async <T>(env: StorageEnv, late: AbortSignal, work: () => Promise<T>): Promise<T> =>
  await env.locks.request(CLEANUP_LOCK, { signal: late }, work);

/**
 * Whether `makeRoom` would do any good. Only looks, so it is safe to ask before anything else about the load is known.
 * While another tab removes folders it waits, since that may be all this load needs.
 */
export const canMakeRoom = (env: StorageEnv, rootDir: string, own: string, requiredBytes: number, full: boolean): Promise<boolean> =>
  forLoad(env, rootDir, false, (base, late) =>
    alone(env, late, async () => await planRoom(env, base, own, requiredBytes, full) !== null));

/**
 * Make `requiredBytes` available for a load of the file `own` by removing the folders that were opened longest ago, or
 * remove nothing when that is not enough. `isFull`: whether the browser refuses a write now, whatever its estimate says.
 */
export const makeRoom = (
  env: StorageEnv, rootDir: string, own: string, requiredBytes: number, isFull: () => Promise<boolean>,
): Promise<void> => forLoad(env, rootDir, undefined, (base, late) => alone(env, late, async () => {
  const plan = await planRoom(env, base, own, requiredBytes, await isFull());
  if (plan) await carryOut(env, base, plan, late);
}));

/** Make room for the next try of a scan that has just run out of space. It has filled the folder `own` up to there. */
export const makeRoomAfterScan = (env: StorageEnv, rootDir: string, own: string, requiredBytes: number): Promise<void> =>
  forLoad(env, rootDir, undefined, async (base, late) => {
    // Now, and not when it is this tab's turn: what others remove until then counts.
    const all = await listFolders(base), written = all.find(folder => folder.name === own)?.bytes ?? 0;
    const goal = sizeOf(all) - (written < requiredBytes ? requiredBytes - written : requiredBytes);
    await alone(env, late, () => carryOut(env, base, { missing: now => now - goal, choose: idle => idle }, late));
  });

/**
 * Bring all folders together below `STORED_FOLDERS_TARGET_BYTES`. When the idle folders other than `own` are too small
 * for that, none is removed: the total then stays above the target. No load waits for this.
 */
export async function trimFolders(env: StorageEnv, rootDir: string, own: string): Promise<void> {
  await env.locks?.request(CLEANUP_LOCK, async () => {
    const base = await openBase(env, rootDir);
    if (base) await carryOut(env, base, { missing: now => now - STORED_FOLDERS_TARGET_BYTES, choose: idle => idle.filter(folder => folder.name !== own) });
  });
}

/** The space of all folders of this kind, and how much of it `clearFolders` would free now. */
export async function measureFolders(env: StorageEnv, rootDir: string, kind = STREAMED): Promise<StoredSpace> {
  const space: StoredSpace = { used: 0, free: 0, inUse: 0, unchecked: 0 };
  const base = await openBase(env, rootDir);
  if (!base) return space;
  const folders = await listFolders(base, kind, () => { space.unchecked++; });
  const held = env.locks && await heldLocks(env.locks);
  for (const { name, bytes } of folders) {
    space.used += bytes;
    if (!held) space.unchecked++;
    else if (kind.locks(name).some(lock => held.has(lock))) space.inUse++;
    else space.free += bytes;
  }
  return space;
}

/** Remove every folder that nobody uses. `touched` names the ones that are gone or no longer whole. */
export async function clearFolders(env: StorageEnv, rootDir: string, kind = STREAMED): Promise<Cleared & { touched: Set<string> }> {
  const result = { freed: 0, inUse: 0, unchecked: 0, failed: 0, touched: new Set<string>() };
  // Without Web Locks nobody can tell what is in use.
  if (!env.locks) return { ...result, unchecked: (await measureFolders(env, rootDir, kind)).unchecked };
  await env.locks.request(kind.turn, async () => {
    const base = await openBase(env, rootDir);
    if (!base) return;
    for (const folder of await listFolders(base, kind, () => { result.unchecked++; })) {
      const outcome = await removeUnused(base, env.locks, folder, undefined, kind);
      if (outcome === 'in-use') { result.inUse++; continue; }
      let left = 0;
      if (outcome === 'failed') {
        result.failed++;
        left = await base.getDirectoryHandle(folder.name).then(dir => inspect(dir as Directory, kind)).then(now => now?.bytes ?? folder.bytes, (error: unknown) => {
          console.debug('[opfs-storage] what is left of a stored folder is not known:', error);
          return folder.bytes;
        });
      }
      result.freed += folder.bytes - left;
      if (left < folder.bytes || outcome === 'removed') result.touched.add(folder.name);
    }
  });
  return result;
}
