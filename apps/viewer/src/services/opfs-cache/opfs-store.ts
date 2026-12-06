/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Main-thread OPFS instant re-open snapshot store.
 *
 * Keeps the small OPFS manifest warm in RAM via a persistent dedicated worker
 * (`opfs-io.worker.ts`) so cache lookups cost 0 extra disk I/O (Tier A: match
 * `fileSize + lastModified + headHash(headBuf) + optionsKey`, falling back to
 * Tier B: 160 KB spread-sampled `computeSourceFingerprintFromBlob(file)`).
 *
 * Reads stream `gpu.bin` -> `meta.bin` -> `source.bin` with zero-copy
 * `ArrayBuffer` transfers so GPU upload overlaps metadata/source I/O.
 * Writes enforce per-entry size limits, quota headroom, and non-destructive
 * LRU eviction ordered by `lastAccessedAt`.
 */

import { computeSourceFingerprintFromBlob } from '@ifc-lite/cache';
import { availableQuotaBytes, PER_ENTRY_MAX_BYTES, QUOTA_HEADROOM_BYTES } from '../ifc-cache.js';
import {
  computeHeadHash,
  entryDirName,
  OPFS_SNAPSHOT_FORMAT_VERSION,
  type OpfsManifest,
  type OpfsManifestEntry,
} from './opfs-format.js';
import type { OpfsWorkerRequest, OpfsWorkerResponse } from './opfs-io.worker.js';

export interface OpfsLookupResult {
  entry: OpfsManifestEntry;
  matchTier: 'mtime-head' | 'sampled';
}

export interface OpfsStreamingRead {
  gpu: Promise<ArrayBuffer | null>;
  meta: Promise<ArrayBuffer | null>;
  source: Promise<ArrayBuffer | null>;
}

type WorkerCallRequest = OpfsWorkerRequest extends infer R ? (R extends OpfsWorkerRequest ? Omit<R, 'id'> : never) : never;

export function isOpfsAvailable(): boolean {
  return typeof navigator !== 'undefined' && typeof navigator.storage?.getDirectory === 'function' && typeof Worker === 'function';
}

interface PendingRpc {
  resolve: (value: unknown) => void;
  reject: (error: Error) => void;
  onFile?: (name: string, buffer: ArrayBuffer | null) => void;
}

class OpfsWorkerClient {
  private worker: Worker | null = null;
  private nextId = 1;
  private readonly pending = new Map<number, PendingRpc>();
  private manifest: OpfsManifest | null = null;
  private initPromise: Promise<OpfsManifest | null> | null = null;

  private ensureWorker(): Worker {
    if (this.worker) return this.worker;
    const worker = new Worker(new URL('./opfs-io.worker.ts', import.meta.url), { type: 'module' });
    worker.onmessage = (event: MessageEvent<OpfsWorkerResponse>) => {
      const msg = event.data;
      const rpc = this.pending.get(msg.id);
      if (!rpc) return;
      if (msg.kind === 'fileReady') {
        rpc.onFile?.(msg.name, msg.buffer);
        return;
      }
      this.pending.delete(msg.id);
      if (msg.kind === 'error') rpc.reject(new Error(msg.message));
      else if (msg.kind === 'init') rpc.resolve(msg.manifest);
      else rpc.resolve(undefined);
    };
    worker.onerror = (err: ErrorEvent) => {
      err.preventDefault();
      this.failAll(new Error(err.message || 'OPFS worker crashed'));
    };
    this.worker = worker;
    return worker;
  }

  private failAll(error: Error): void {
    const entries = [...this.pending.values()];
    this.pending.clear();
    this.worker?.terminate();
    this.worker = null;
    this.initPromise = null;
    for (const rpc of entries) rpc.reject(error);
  }

  private call<T>(req: WorkerCallRequest, transfer?: Transferable[], onFile?: (name: string, buf: ArrayBuffer | null) => void): Promise<T> {
    const id = this.nextId++;
    const worker = this.ensureWorker();
    return new Promise<T>((resolve, reject) => {
      this.pending.set(id, { resolve: resolve as (v: unknown) => void, reject, onFile });
      const payload = { ...req, id } as OpfsWorkerRequest;
      if (transfer && transfer.length > 0) worker.postMessage(payload, transfer);
      else worker.postMessage(payload);
    });
  }

  /** Synchronous snapshot of the already-loaded manifest, or null before init completes. */
  peekManifest(): OpfsManifest | null {
    return this.manifest;
  }

  /** Load manifest into memory (idempotent; safe to pre-warm at app boot). */
  async ensureManifest(): Promise<OpfsManifest | null> {
    if (!isOpfsAvailable()) return null;
    if (this.manifest) return this.manifest;
    if (!this.initPromise) {
      this.initPromise = this.call<OpfsManifest>({ kind: 'init' })
        .then((manifest) => { this.manifest = manifest; return manifest; })
        .catch((err: unknown) => {
          console.warn('[OPFS Cache] init failed; falling back:', err);
          this.initPromise = null;
          return null;
        });
    }
    return this.initPromise;
  }

  /** Read `gpu.bin`, `meta.bin`, and `source.bin` pipelined so GPU adoption runs immediately. */
  readSnapshotFiles(dirName: string): OpfsStreamingRead {
    let resolveGpu!: (b: ArrayBuffer | null) => void;
    let resolveMeta!: (b: ArrayBuffer | null) => void;
    let resolveSource!: (b: ArrayBuffer | null) => void;
    const gpu = new Promise<ArrayBuffer | null>((r) => { resolveGpu = r; });
    const meta = new Promise<ArrayBuffer | null>((r) => { resolveMeta = r; });
    const source = new Promise<ArrayBuffer | null>((r) => { resolveSource = r; });
    const received = new Set<string>();
    const dispatch = (name: string, buf: ArrayBuffer | null) => {
      received.add(name);
      if (name === 'gpu.bin') resolveGpu(buf);
      else if (name === 'meta.bin') resolveMeta(buf);
      else if (name === 'source.bin') resolveSource(buf);
    };
    void this.call<void>(
      { kind: 'readFiles', dirName, files: ['gpu.bin', 'meta.bin', 'source.bin'] },
      undefined,
      dispatch,
    ).catch((err: unknown) => {
      console.warn('[OPFS Cache] streaming read failed:', err);
    }).finally(() => {
      if (!received.has('gpu.bin')) resolveGpu(null);
      if (!received.has('meta.bin')) resolveMeta(null);
      if (!received.has('source.bin')) resolveSource(null);
    });
    return { gpu, meta, source };
  }

  async writeEntryFiles(
    entry: OpfsManifestEntry,
    files: Array<{ name: string; buffer: ArrayBuffer }>,
  ): Promise<boolean> {
    const manifest = await this.ensureManifest();
    if (!manifest) return false;
    const nextManifest: OpfsManifest = {
      version: OPFS_SNAPSHOT_FORMAT_VERSION,
      entries: { ...manifest.entries, [entry.key]: entry },
    };
    const transfer = files.map((f) => f.buffer);
    try {
      await this.call<void>({ kind: 'writeEntry', dirName: entry.dirName, files, manifest: nextManifest }, transfer);
      this.manifest = nextManifest;
      return true;
    } catch (err) {
      console.warn('[OPFS Cache] writeEntry failed:', err);
      return false;
    }
  }

  async deleteEntry(key: string): Promise<void> {
    const manifest = await this.ensureManifest();
    if (!manifest) return;
    const existing = manifest.entries[key];
    if (!existing) return;
    const entries = { ...manifest.entries };
    delete entries[key];
    const nextManifest: OpfsManifest = { version: OPFS_SNAPSHOT_FORMAT_VERSION, entries };
    this.manifest = nextManifest;
    try {
      await this.call<void>({ kind: 'deleteDir', dirName: existing.dirName, manifest: nextManifest });
    } catch (err) {
      console.warn('[OPFS Cache] deleteEntry failed:', err);
    }
  }

  touchEntry(key: string): void {
    const manifest = this.manifest;
    const entry = manifest?.entries[key];
    if (!manifest || !entry) return;
    entry.lastAccessedAt = Date.now();
    // Persist updated LRU timestamp lazily; never block the reopen critical path.
    void this.call<void>({ kind: 'writeManifest', manifest }).catch((err: unknown) => {
      console.warn('[OPFS Cache] manifest LRU update failed:', err);
    });
  }

  async clearAll(): Promise<void> {
    if (!isOpfsAvailable()) return;
    this.manifest = { version: OPFS_SNAPSHOT_FORMAT_VERSION, entries: {} };
    try {
      await this.call<void>({ kind: 'clearAll' });
    } catch (err) {
      console.warn('[OPFS Cache] clearAll failed:', err);
    }
  }
}

const client = new OpfsWorkerClient();

/** Pre-warm the OPFS worker, load the manifest into RAM, and preload the lazy reopen chunk at idle boot. */
export function warmOpfsCache(): void {
  if (!isOpfsAvailable()) return;
  void client.ensureManifest();
  void import('../../hooks/opfsReopen.js').catch(() => {
    // swallow-ok: reopen chunk loads on demand if idle preload fails
  });
}

/** Synchronous check for an already-loaded manifest candidate by size + mtime + options (0 I/O). */
export function peekOpfsMtimeCandidate(file: File, optionsKey: string): OpfsManifestEntry | null {
  const manifest = client.peekManifest();
  if (!manifest || file.lastModified <= 0) return null;
  for (const entry of Object.values(manifest.entries)) {
    if (entry.fileSize === file.size && entry.lastModified === file.lastModified && entry.optionsKey === optionsKey) {
      return entry;
    }
  }
  return null;
}

/** Synchronous check: true when manifest is loaded and has ZERO entries matching `file.size`. */
export function isDefiniteOpfsMissSync(file: File): boolean {
  const manifest = client.peekManifest();
  if (!manifest) return false;
  for (const entry of Object.values(manifest.entries)) {
    if (entry.fileSize === file.size) return false;
  }
  return true;
}

/** Update an entry's LRU timestamp lazily in the manifest without blocking reopen. */
export function touchOpfsEntry(key: string): void {
  client.touchEntry(key);
}

/**
 * Fast pre-read lookup for a local IFC `File` using the already-read `headBuf`.
 * - Tier A (0 extra disk reads): matches `fileSize + lastModified + headHash + optionsKey`.
 * - Tier B (160 KB spread sample): when mtime changed/unknown, matches `buildKey(sampledHex)`.
 */
export async function lookupOpfsSnapshot(opts: {
  file: File;
  headBuf: ArrayBuffer;
  optionsKey: string;
  buildKey: (sampledHex: string) => string;
}): Promise<OpfsLookupResult | null> {
  const manifest = await client.ensureManifest();
  if (!manifest) return null;
  const entries = Object.values(manifest.entries);
  if (entries.length === 0) return null;

  const { file, headBuf, optionsKey, buildKey } = opts;
  const headHash = computeHeadHash(headBuf);

  if (file.lastModified > 0) {
    for (const entry of entries) {
      if (entry.fileSize === file.size && entry.lastModified === file.lastModified && entry.headHash === headHash && entry.optionsKey === optionsKey) {
        client.touchEntry(entry.key);
        return { entry, matchTier: 'mtime-head' };
      }
    }
  }

  // Only read 160 KB spread sample when at least one stored entry matches this file size & options.
  const sizeCandidate = entries.some((e) => e.fileSize === file.size && e.optionsKey === optionsKey);
  if (!sizeCandidate) return null;

  const fp = await computeSourceFingerprintFromBlob(file);
  const key = buildKey(fp.hex);
  const entry = manifest.entries[key];
  if (!entry || entry.headHash !== headHash) return null;
  client.touchEntry(entry.key);
  return { entry, matchTier: 'sampled' };
}

/** Open a pipelined zero-copy OPFS read for a matched entry. */
export function readOpfsSnapshotFiles(entry: OpfsManifestEntry): OpfsStreamingRead {
  return client.readSnapshotFiles(entry.dirName);
}

/**
 * Non-destructive LRU eviction until `requiredBytes` fit under origin quota
 * headroom. If even evicting every other entry cannot free enough space,
 * deletes nothing and returns false.
 */
async function ensureOpfsRoom(bytes: number, keepKey: string): Promise<boolean> {
  if (bytes > PER_ENTRY_MAX_BYTES) {
    console.warn(`[OPFS Cache] Entry ${(bytes / 1048576).toFixed(0)}MB exceeds per-entry limit; skipping`);
    return false;
  }
  const available = await availableQuotaBytes();
  if (available === Infinity) return true;
  const required = bytes + QUOTA_HEADROOM_BYTES;
  if (available >= required) return true;
  const need = required - available;
  const manifest = await client.ensureManifest();
  if (!manifest) return false;
  const candidates = Object.values(manifest.entries)
    .filter((e) => e.key !== keepKey)
    .sort((a, b) => a.lastAccessedAt - b.lastAccessedAt);
  const victims: OpfsManifestEntry[] = [];
  let freed = 0;
  for (const cand of candidates) {
    if (freed >= need) break;
    victims.push(cand);
    freed += cand.totalBytes;
  }
  if (freed < need) {
    console.warn(`[OPFS Cache] Insufficient quota headroom (need ${(need / 1048576).toFixed(0)}MB after eviction); skipping`);
    return false;
  }
  for (const victim of victims) await client.deleteEntry(victim.key);
  return true;
}

/** Write `gpu.bin`, `meta.bin`, and `source.bin` atomically into OPFS with quota + LRU enforcement. */
export async function writeOpfsSnapshotEntry(opts: {
  key: string;
  optionsKey: string;
  fileName: string;
  fileSize: number;
  lastModified: number;
  headHash: string;
  sampledFingerprint: string;
  fullSourceHash?: string;
  sourceContentKey?: string;
  sceneSnapshotKey: string;
  gpuBuffer: ArrayBuffer;
  metaBuffer: ArrayBuffer;
  sourceBuffer: ArrayBuffer;
}): Promise<boolean> {
  if (!isOpfsAvailable()) return false;
  const totalBytes = opts.gpuBuffer.byteLength + opts.metaBuffer.byteLength + opts.sourceBuffer.byteLength;
  if (!(await ensureOpfsRoom(totalBytes, opts.key))) return false;
  const now = Date.now();
  const entry: OpfsManifestEntry = {
    key: opts.key,
    optionsKey: opts.optionsKey,
    dirName: entryDirName(opts.key),
    fileName: opts.fileName,
    fileSize: opts.fileSize,
    lastModified: opts.lastModified,
    headHash: opts.headHash,
    sampledFingerprint: opts.sampledFingerprint,
    fullSourceHash: opts.fullSourceHash,
    sourceContentKey: opts.sourceContentKey,
    sceneSnapshotKey: opts.sceneSnapshotKey,
    totalBytes,
    createdAt: now,
    lastAccessedAt: now,
  };
  return client.writeEntryFiles(entry, [
    { name: 'gpu.bin', buffer: opts.gpuBuffer },
    { name: 'meta.bin', buffer: opts.metaBuffer },
    { name: 'source.bin', buffer: opts.sourceBuffer },
  ]);
}

export function deleteOpfsSnapshotEntry(key: string): Promise<void> {
  return client.deleteEntry(key);
}

export function clearOpfsSnapshotCache(): Promise<void> {
  return client.clearAll();
}

export async function getOpfsSnapshotStats(): Promise<{
  entryCount: number;
  totalSize: number;
  entries: Array<{ key: string; fileName: string; fileSize: number; totalBytes: number; createdAt: number; lastAccessedAt: number }>;
}> {
  const manifest = await client.ensureManifest();
  if (!manifest) return { entryCount: 0, totalSize: 0, entries: [] };
  const list = Object.values(manifest.entries);
  return {
    entryCount: list.length,
    totalSize: list.reduce((sum, e) => sum + e.totalBytes, 0),
    entries: list.map(({ key, fileName, fileSize, totalBytes, createdAt, lastAccessedAt }) => ({ key, fileName, fileSize, totalBytes, createdAt, lastAccessedAt })),
  };
}
