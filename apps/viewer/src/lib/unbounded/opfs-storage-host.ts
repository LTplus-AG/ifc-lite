/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Browser OPFS host adapter and manifest types/validation for `OpfsStorageController`.
 */

import { GEOMETRY_OUTPUT_REVISION } from '../geometry-output-revision.js';
import type { SyncAccessHandleLike } from './sorted-run-table.js';
import type { SerializedRingState } from './tile-cache-ring.js';

export const UNBOUNDED_OPFS_ROOT_DIR = 'ifc-lite-unbounded-v1';
/**
 * 2: `TMT2` (`suppressHlod`) and `UTL2` (prototype hash) write-format changes (#13206).
 * 3: the manifest names its `geometryRevision` (#14048). A version-2 viewer (a rollback, a tab still open) does not
 * compare that field: it would add its own tiles to the entry and write the revision it read back unchanged.
 * Later geometry revisions need no raise here, because this build compares the field.
 * 4: products are assigned to tiles by placements that the scanner alone cannot follow. A version-3 index has a tile
 * for each such product, at the origin.
 * 5: a product number that appears twice in the file is in one tile. A version-4 index can have it in two.
 */
export const UNBOUNDED_MANIFEST_VERSION = 5;

export interface OpfsDirLike {
  openSync(name: string): Promise<SyncAccessHandleLike>;
  readSmallFile(name: string): Promise<ArrayBuffer | null>;
  writeSmallFile(name: string, data: ArrayBuffer | Uint8Array): Promise<void>;
  removeEntry(name: string): Promise<void>;
}

export interface OpfsStorageHost {
  getKeyDir(key: string, create: boolean): Promise<OpfsDirLike>;
  probeSyncAccessHandle(): Promise<{ supported: boolean; reason?: string }>;
  estimateQuota(): Promise<{ quotaBytes: number; usageBytes: number }>;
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
  rtcZup: [number, number, number];
  needsShift: boolean;
  totalEntities: number;
  oversizedIdCount: number;
  truncatedRecordCount: number;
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
  manifest?: UnboundedManifest;
  blocksBuf?: ArrayBuffer;
  tilesMetaBuf?: ArrayBuffer;
  hlodBuf?: ArrayBuffer;
  protosBuf?: ArrayBuffer;
  spatialTreeBuf?: ArrayBuffer;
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
    if (written !== data.byteLength) {
      throw new Error(`OPFS short write for ${name}: wrote ${written} of ${data.byteLength} bytes`);
    }
  }
  h.flush();
}

export function wrapBrowserDir(dir: FileSystemDirectoryHandle): OpfsDirLike {
  const openSync = async (name: string): Promise<SyncAccessHandleLike> => {
    const fh = await dir.getFileHandle(name, { create: true }) as OpfsFileHandleWithSync;
    if (typeof fh.createSyncAccessHandle !== 'function') {
      throw new Error('OPFS FileSystemSyncAccessHandle unavailable in this browser context');
    }
    return fh.createSyncAccessHandle();
  };
  return {
    openSync,
    async readSmallFile(name: string): Promise<ArrayBuffer | null> {
      try {
        const fh = await dir.getFileHandle(name);
        return (await fh.getFile()).arrayBuffer();
      } catch (err) {
        if (isOpfsNotFoundError(err)) return null;
        throw err;
      }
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
        await dir.removeEntry(name);
      } catch (err) {
        if (isOpfsNotFoundError(err)) return;
        throw err;
      }
    },
  };
}

export function createBrowserOpfsHost(): OpfsStorageHost {
  return {
    async getKeyDir(key: string, create: boolean): Promise<OpfsDirLike> {
      const root = await navigator.storage.getDirectory();
      const base = await root.getDirectoryHandle(UNBOUNDED_OPFS_ROOT_DIR, { create });
      const dir = await base.getDirectoryHandle(`m_${key}`, { create });
      return wrapBrowserDir(dir);
    },
    async probeSyncAccessHandle(): Promise<{ supported: boolean; reason?: string }> {
      try {
        const root = await navigator.storage.getDirectory();
        const probeName = '_ifc_lite_sync_probe.tmp';
        const fh = await root.getFileHandle(probeName, { create: true }) as OpfsFileHandleWithSync;
        if (typeof fh.createSyncAccessHandle !== 'function') {
          return { supported: false, reason: 'FileSystemSyncAccessHandle is unavailable in this browser context.' };
        }
        const h = await fh.createSyncAccessHandle();
        try {
          h.truncate(0);
          h.write(new Uint8Array([1]), { at: 0 });
          h.flush();
        } finally {
          h.close();
        }
        try { await root.removeEntry(probeName); } catch { /* swallow-ok: probe cleanup */ }
        return { supported: true };
      } catch (err) {
        return { supported: false, reason: err instanceof Error ? err.message : String(err) };
      }
    },
    async estimateQuota(): Promise<{ quotaBytes: number; usageBytes: number }> {
      try {
        const est = await navigator.storage.estimate();
        return { quotaBytes: est.quota ?? 0, usageBytes: est.usage ?? 0 };
      } catch {
        // swallow-ok: navigator.storage.estimate optional
        return { quotaBytes: 0, usageBytes: 0 };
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
  const tf = cand.tableFences;
  if (!tf || !isValidPairFence(tf.props) || !isValidPairFence(tf.types)
    || !isValidPairFence(tf.voids) || !isValidPairFence(tf.styles)
    || !isValidPairFence(tf.materials) || !isValidPairFence(tf.tileProducts)) return false;
  if (!tf.guid || !isNonNegSafeInt(tf.guid.count) || !Array.isArray(tf.guid.fenceHi) || !Array.isArray(tf.guid.fenceLo)) return false;
  return typeof cand.tileRing === 'object' && cand.tileRing !== null && Array.isArray(cand.tileRing.entries);
}
