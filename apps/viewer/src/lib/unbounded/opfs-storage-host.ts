/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Browser OPFS host adapter and manifest types/validation for `OpfsStorageController`.
 */

import { GEOMETRY_OUTPUT_REVISION } from '../geometry-output-revision.js';
import { holdFolder, makeRoom, makeRoomAfterScan, markUsed, spareFolder, trimFolders, type StorageEnv } from './opfs-folder-cleanup.js';
import { shortWrite } from './opfs-storage-error.js';
import type { SavedUnitClasses } from './project-unit-classes.js';
import { SHADOWED_RECORD_BYTES } from './shadowed-record-file.js';
import type { SyncAccessHandleLike } from './sorted-run-table.js';
import { isQuotaExceededError, type SerializedRingState } from './tile-cache-ring.js';

export const UNBOUNDED_OPFS_ROOT_DIR = 'ifc-lite-unbounded-v1';
export const folderOf = (key: string) => `m_${key}`;
/**
 * 2: `TMT2` (`suppressHlod`) and `UTL2` (prototype hash) write-format changes (#13206).
 * 3: the manifest names its `geometryRevision` (#14048). A version-2 viewer (a rollback, a tab still open) does not
 * compare that field: it would add its own tiles to the entry and write the revision it read back unchanged.
 * Later geometry revisions need no raise here, because this build compares the field.
 * 4: products are assigned to tiles by placements that the scanner alone cannot follow. A version-3 index has a tile
 * for each such product, at the origin.
 * 5: products without a known position share tiles that are marked as such.
 * 6: a product number that appears twice in the file is in one tile. A version-5 index can have it in two.
 * 7: units defined through other units are read as in whole files. A version-6 index can have the wrong size or angles.
 * 8: duplicate records replay from their last definition; shadowed.bin masks the older definitions.
 * 9: a product without an ObjectPlacement is indexed as unplaced. A version-8 index assigns it to the origin (#14994).
 * 10: a version-9 index may have used metres for a length chain outside the scout windows (#15458).
 * 11: a version-10 index can frame displaced face sets at their placements instead of their drawn bounds (#14545).
 * 12: displaced products share a tile with their neighbours. A version-11 index has them in the order of the file.
 * 13: each project of a merged file is in its own units (#14634). A version-12 index has all of them in one.
 */
export const UNBOUNDED_MANIFEST_VERSION = 13;

export interface OpfsDirLike {
  openSync(name: string): Promise<SyncAccessHandleLike>;
  readFile?(name: string): Promise<File | null>;
  readSmallFile(name: string): Promise<ArrayBuffer | null>;
  writeSmallFile(name: string, data: ArrayBuffer | Uint8Array): Promise<void>;
  removeEntry(name: string): Promise<void>;
}

export interface OpfsStorageHost {
  /** Remove old folders so that the file `key` fits, or none if it never does. */
  makeRoom(key: string, requiredBytes: number): Promise<void>;
  /** The same for the next try, after the scan of `key` has been refused a write. */
  makeRoomAfterScan(key: string, requiredBytes: number): Promise<void>;
  /** Remove the oldest folders above the limit for all of them, now that the one of `key` is complete. */
  trim(key: string): Promise<void>;
  /** The finished folder of `key` has been opened now. */
  markUsed(key: string): Promise<void>;
  /**
   * From the first call on, no tab removes this folder until the worker ends. While another tab is removing it, this is
   * an empty folder of its own instead, so the file is read from its source. `folder` is the one that an earlier worker
   * of this tab used.
   */
  getKeyDir(key: string, create: boolean, folder?: string): Promise<OpfsDirLike>;
  /** The name of the folder that this worker uses for `key`. */
  folderFor(key: string): string;
  probeSyncAccessHandle(): Promise<{ supported: boolean; reason?: string }>;
}

export interface PairFenceMeta {
  count: number;
  fences: number[];
}

export interface UnboundedManifest {
  version: number;
  /** `GEOMETRY_OUTPUT_REVISION` of the build that meshed the tiles; any other value, or none, is a cache miss. */
  geometryRevision: number;
  fingerprint: string;
  fileName: string;
  fileSize: number;
  lastModified: number;
  stripeHashes: string[];
  schema: string;
  lengthScale: number;
  planeAngleToRadians: number;
  /** What the scan reported about the units. A load from this index does not read them, so it repeats the reports. */
  unitReports?: string[];
  /** The unit of each element, for a file whose projects do not share one. */
  projectUnits?: SavedUnitClasses;
  /** The projects of a file with several. */
  projectIds?: number[];
  rtcZup: [number, number, number];
  needsShift: boolean;
  totalEntities: number;
  oversizedIdCount: number;
  truncatedRecordCount: number;
  shadowedRecordBytes?: number;
  /** True when repeated IFC record definitions were present but the scanner could not open storage to resolve them. */
  unresolvedDuplicates?: boolean;
  totalProducts: number;
  boundsMinYup: [number, number, number];
  boundsMaxYup: [number, number, number];
  preambleBase64: string;
  knownRepMapIds: number[];
  tileCount: number;
  tableFences: {
    props: PairFenceMeta;
    types: PairFenceMeta;
    voids: PairFenceMeta;
    styles: PairFenceMeta;
    materials: PairFenceMeta;
    tileProducts: PairFenceMeta;
    guid: { count: number; fenceHi: number[]; fenceLo: number[] };
  };
  tileRing: SerializedRingState;
}

export interface AppendScanPayload {
  /** Start the duplicate replay after all tentative first-pass batches. */
  restart?: true;
  guidHashLo?: Uint32Array; guidHashHi?: Uint32Array; guidIds?: Uint32Array;
  propKeys?: Uint32Array; propVals?: Uint32Array;
  typeKeys?: Uint32Array; typeVals?: Uint32Array;
  voidKeys?: Uint32Array; voidVals?: Uint32Array;
  styleKeys?: Uint32Array; styleVals?: Uint32Array;
  matKeys?: Uint32Array; matVals?: Uint32Array;
  tileKeys?: Uint32Array; tileProductIds?: Uint32Array;
}

export interface FinalizeColdPayload {
  manifestBase: Omit<UnboundedManifest, 'version' | 'geometryRevision' | 'tableFences' | 'tileRing'>;
  blocksBuf: ArrayBuffer;
  tilesMetaBuf: ArrayBuffer;
  hlodBuf?: ArrayBuffer;
  spatialTreeBuf?: ArrayBuffer;
}

export interface WarmCheckResult {
  hit: boolean;
  /** The files are there, but this tab or another one has them open. */
  inUse?: boolean;
  manifest?: UnboundedManifest;
  blocksBuf?: ArrayBuffer;
  tilesMetaBuf?: ArrayBuffer;
  hlodBuf?: ArrayBuffer;
  protosBuf?: ArrayBuffer;
  spatialTreeBuf?: ArrayBuffer;
  shadowedRecords?: File;
  transfers?: Transferable[];
}

type OpfsFileHandleWithSync = FileSystemFileHandle & {
  createSyncAccessHandle?: () => Promise<SyncAccessHandleLike>;
};

export function isOpfsNotFoundError(err: unknown): boolean {
  return typeof err === 'object' && err !== null && (err as { name?: unknown }).name === 'NotFoundError';
}

/** Replace everything in an open file. It is emptied first, so a shorter content leaves no old bytes behind. */
export function replaceContent(h: SyncAccessHandleLike, name: string, data: ArrayBuffer | Uint8Array): void {
  h.truncate(0);
  if (data.byteLength > 0) {
    const written = h.write(data, { at: 0 });
    if (written !== data.byteLength) throw shortWrite(`OPFS short write for ${name}`, written, data.byteLength);
  }
  h.flush();
}

/** Whether an open file holds exactly these bytes. */
export function holdsContent(h: SyncAccessHandleLike, data: ArrayBuffer): boolean {
  if (h.getSize() !== data.byteLength) return false;
  const stored = new Uint8Array(data.byteLength), wanted = new Uint8Array(data);
  return h.read(stored, { at: 0 }) === wanted.length && stored.every((byte, i) => byte === wanted[i]);
}

/**
 * Called before each step that can stop for good, such as closing a file the browser has dropped (#14704). The step, or
 * the next sign of life, is due within `limitMs`.
 */
export type SignOfLife = (limitMs?: number) => void;
/** Silence does not tell a slow step from one that never ends, so this is more than any step takes on a slow disk. */
export const STEP_LIMIT_MS = 600_000;
/** For closing a file, which writes nothing, and until the first test of the storage is over, which can be repeated. */
export const SHORT_LIMIT_MS = 30_000;

/** `h`, with a sign of life at each step. */
export function reportSteps(h: SyncAccessHandleLike, alive: SignOfLife): SyncAccessHandleLike {
  return {
    getSize: () => { alive(); return h.getSize(); },
    read: (target, options) => { alive(); return h.read(target, options); },
    write: (source, options) => { alive(); return h.write(source, options); },
    truncate: size => { alive(); h.truncate(size); },
    flush: () => { alive(); h.flush(); alive(); },
    close: () => { alive(SHORT_LIMIT_MS); try { h.close(); } finally { alive(); } },
  };
}

/** Send a sign of life at most once a second, unless its limit is a new one. */
export function signsOfLife(send: (limitMs: number) => void, now = () => performance.now()): SignOfLife {
  let sent = -Infinity, last = 0;
  return (limitMs = STEP_LIMIT_MS) => {
    if (limitMs === last && now() - sent < 1000) return;
    sent = now();
    send(last = limitMs);
  };
}

export function wrapBrowserDir(dir: FileSystemDirectoryHandle, alive: SignOfLife = () => {}): OpfsDirLike {
  const step = async <T>(result: Promise<T>): Promise<T> => { alive(); try { return await result; } finally { alive(); } };
  const openSync = async (name: string): Promise<SyncAccessHandleLike> => {
    const fh = await step(dir.getFileHandle(name, { create: true })) as OpfsFileHandleWithSync;
    if (typeof fh.createSyncAccessHandle !== 'function') {
      throw new Error('OPFS FileSystemSyncAccessHandle unavailable in this browser context');
    }
    return reportSteps(await step(fh.createSyncAccessHandle()), alive);
  };
  const readFile = async (name: string): Promise<File | null> => {
    try {
      return await step((await step(dir.getFileHandle(name))).getFile());
    } catch (err) {
      if (isOpfsNotFoundError(err)) return null;
      throw err;
    }
  };
  return {
    openSync,
    readFile,
    async readSmallFile(name: string): Promise<ArrayBuffer | null> {
      const file = await readFile(name);
      return file ? await step(file.arrayBuffer()) : null;
    },
    async writeSmallFile(name: string, data: ArrayBuffer | Uint8Array): Promise<void> {
      const h = await openSync(name);
      try {
        replaceContent(h, name, data);
      } finally {
        h.close();
      }
    },
    async removeEntry(name: string): Promise<void> {
      try {
        await step(dir.removeEntry(name));
      } catch (err) {
        if (isOpfsNotFoundError(err)) return;
        throw err;
      }
    },
  };
}

/**
 * Open an already-held session folder by name without `getKeyDir` or its Web Lock.
 * The storage worker holds the folder's lock for the lifetime of the cold session;
 * taking it again in another worker would conflict or pick a spare folder.
 */
export async function openHeldFolder(
  folder: string,
  alive: SignOfLife = () => {},
  storage: Pick<StorageManager, 'getDirectory'> | undefined = globalThis.navigator?.storage,
): Promise<OpfsDirLike> {
  if (!folder) throw new Error('Missing IFC scan folder');
  if (!storage || typeof storage.getDirectory !== 'function') {
    throw new Error('OPFS storage unavailable in IFC scanner worker');
  }
  alive();
  const root = await storage.getDirectory();
  alive();
  const base = await root.getDirectoryHandle(UNBOUNDED_OPFS_ROOT_DIR, { create: false });
  alive();
  return wrapBrowserDir(await base.getDirectoryHandle(folder, { create: false }), alive);
}

const PROBE_FILE = /^_ifc_lite_sync_probe\..+\.tmp$/;
const DAY_MS = 86_400_000;

/** Remove test files that a closed tab or a stopped worker left behind. One of today can belong to a test in another tab. */
async function removeOldProbeFiles(root: FileSystemDirectoryHandle): Promise<void> {
  for await (const [name, entry] of root.entries()) {
    if (entry.kind !== 'file' || !PROBE_FILE.test(name)) continue;
    try {
      const { lastModified } = await (entry as FileSystemFileHandle).getFile();
      if (Date.now() - lastModified > DAY_MS) await root.removeEntry(name);
    } catch (error) {
      if (!isOpfsNotFoundError(error)) throw error; // Another tab has removed it.
    }
  }
}

export function createBrowserOpfsHost(alive: SignOfLife = () => {}, env: StorageEnv = navigator): OpfsStorageHost {
  const names = new Map<string, string>();
  const nameOf = (key: string) => names.get(key) ?? folderOf(key);
  return {
    makeRoom(key, requiredBytes) {
      const isFull = () => this.probeSyncAccessHandle().then(() => false, (error: unknown) => {
        if (isQuotaExceededError(error)) return true;
        throw error;
      });
      return makeRoom(env, UNBOUNDED_OPFS_ROOT_DIR, nameOf(key), requiredBytes, isFull);
    },
    makeRoomAfterScan: (key, requiredBytes) => makeRoomAfterScan(env, UNBOUNDED_OPFS_ROOT_DIR, nameOf(key), requiredBytes),
    trim: key => trimFolders(env, UNBOUNDED_OPFS_ROOT_DIR, nameOf(key)),
    async markUsed(key: string): Promise<void> { await markUsed(await this.getKeyDir(key, false)); },
    folderFor: nameOf,
    async getKeyDir(key: string, create: boolean, folder?: string): Promise<OpfsDirLike> {
      let name = names.get(key) ?? folder ?? folderOf(key);
      alive();
      if (!names.has(key)) {
        if (!(await holdFolder(env.locks, name))) {
          name = spareFolder();
          // With this name the user is told that the stored files cannot be read, and can retry.
          if (!(await holdFolder(env.locks, name))) throw new DOMException('The browser gives no lock for the stored files', 'UnknownError');
        }
        names.set(key, name);
      }
      const root = await env.storage.getDirectory();
      alive();
      const base = await root.getDirectoryHandle(UNBOUNDED_OPFS_ROOT_DIR, { create });
      alive();
      return wrapBrowserDir(await base.getDirectoryHandle(name, { create }), alive);
    },
    async probeSyncAccessHandle(): Promise<{ supported: boolean; reason?: string }> {
      // Another tab may do the same now, and an open file is locked.
      const probeName = `_ifc_lite_sync_probe.${crypto.randomUUID()}.tmp`;
      let root: FileSystemDirectoryHandle | undefined;
      const step = () => alive(SHORT_LIMIT_MS);
      try {
        step();
        root = await env.storage.getDirectory();
        step();
        const fh = await root.getFileHandle(probeName, { create: true }) as OpfsFileHandleWithSync;
        if (typeof fh.createSyncAccessHandle !== 'function') {
          return { supported: false, reason: 'FileSystemSyncAccessHandle is unavailable in this browser context.' };
        }
        step();
        const h = reportSteps(await fh.createSyncAccessHandle(), step);
        try {
          h.truncate(0);
          const written = h.write(new Uint8Array([1]), { at: 0 });
          if (written !== 1) throw shortWrite('OPFS short write in the storage test', written, 1);
          h.flush();
        } finally {
          h.close();
        }
        return { supported: true };
      } catch (err) {
        // The browser forbids it here, as in a private window. Any other error can pass.
        if (err instanceof Error && err.name === 'SecurityError') return { supported: false, reason: err.message };
        throw err;
      } finally {
        step();
        await root?.removeEntry(probeName).catch(() => { /* swallow-ok: probe cleanup */ });
        alive();
        // Nothing waits for this: a load must not fail or stop over old files.
        if (root) void removeOldProbeFiles(root).catch(error => console.debug('[opfs-storage] old test files stay:', error));
      }
    },
  };
}

function isNonNegSafeInt(v: unknown): v is number {
  return typeof v === 'number' && Number.isSafeInteger(v) && v >= 0;
}

function isValidPairFence(v: unknown): v is PairFenceMeta {
  return typeof v === 'object' && v !== null
    && isNonNegSafeInt((v as PairFenceMeta).count)
    && Array.isArray((v as PairFenceMeta).fences);
}

export function isValidUnboundedManifest(
  m: unknown,
  expectedFileSize: number,
  expectedLastModified?: number,
): m is UnboundedManifest {
  if (typeof m !== 'object' || m === null) return false;
  const cand = m as UnboundedManifest;
  if (cand.version !== UNBOUNDED_MANIFEST_VERSION || cand.fileSize !== expectedFileSize) return false;
  if (cand.geometryRevision !== GEOMETRY_OUTPUT_REVISION) return false;
  if (expectedLastModified !== undefined && cand.lastModified !== expectedLastModified) return false;
  if (!Array.isArray(cand.stripeHashes)) return false;
  if (!isNonNegSafeInt(cand.totalEntities) || !isNonNegSafeInt(cand.totalProducts)
    || !isNonNegSafeInt(cand.oversizedIdCount) || !isNonNegSafeInt(cand.truncatedRecordCount)
    || !isNonNegSafeInt(cand.tileCount)) return false;
  if (cand.shadowedRecordBytes !== undefined && (!isNonNegSafeInt(cand.shadowedRecordBytes)
    || !cand.shadowedRecordBytes || cand.shadowedRecordBytes % SHADOWED_RECORD_BYTES !== 0)) return false;
  if (cand.unresolvedDuplicates !== undefined && typeof cand.unresolvedDuplicates !== 'boolean') return false;
  const tf = cand.tableFences;
  if (!tf || !isValidPairFence(tf.props) || !isValidPairFence(tf.types)
    || !isValidPairFence(tf.voids) || !isValidPairFence(tf.styles)
    || !isValidPairFence(tf.materials) || !isValidPairFence(tf.tileProducts)) return false;
  if (!tf.guid || !isNonNegSafeInt(tf.guid.count) || !Array.isArray(tf.guid.fenceHi) || !Array.isArray(tf.guid.fenceLo)) return false;
  return typeof cand.tileRing === 'object' && cand.tileRing !== null && Array.isArray(cand.tileRing.entries);
}
