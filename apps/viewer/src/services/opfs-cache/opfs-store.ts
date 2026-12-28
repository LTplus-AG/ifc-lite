/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Main-thread OPFS instant re-open snapshot store.
 *
 * Keeps the small OPFS manifest warm in RAM via a persistent dedicated worker
 * (`opfs-io.worker.ts`) so cold misses cost 0 extra disk I/O (rejecting on
 * `fileSize + headHash(headBuf) + optionsKey`), while hits always verify the
 * 160 KB spread-sampled `computeSourceFingerprintFromBlob(file)` before
 * accepting an entry (`peekOpfsMtimeCandidate` only provides an unambiguous
 * `(fileSize, lastModified, fileName)` hint for speculative prefetch).
 *
 * Reads stream `gpu.bin` -> `meta.bin` -> `source.bin` with zero-copy
 * `ArrayBuffer` transfers so GPU upload overlaps metadata/source I/O.
 * Writes enforce per-entry size limits, quota headroom, and non-destructive
 * LRU eviction ordered by `lastAccessedAt`.
 */

import { computeSourceFingerprintFromBlob } from '@ifc-lite/cache';
import { PER_ENTRY_MAX_BYTES } from '../ifc-cache.js';
import {
  computeHeadHash,
  entryDirName,
  OPFS_CACHE_ROOT_DIR,
  OPFS_GENERATION_LOCK_PREFIX,
  type OpfsManifest,
  type OpfsManifestEntry,
} from './opfs-format.js';
import { isAbortError } from '../../lib/runs/abort.js';
import { isOutOfMemory } from './out-of-memory.js';
import type { OpfsManifestReply, OpfsWorkerCall, OpfsWorkerRequest, OpfsWorkerResponse } from './opfs-io.worker.js';

export interface OpfsLookupResult {
  entry: OpfsManifestEntry;
  matchTier: 'mtime-head' | 'sampled';
}

export interface OpfsStreamingRead {
  gpu: Promise<ArrayBuffer | null>;
  meta: Promise<ArrayBuffer | null>;
  source: Promise<ArrayBuffer | null>;
  /** A cancelled read or memory shortage says nothing about the stored copy (#15335). */
  interrupted(): boolean;
}

export interface RetainedOpfsRead extends OpfsStreamingRead {
  release(): void;
}

export function isOpfsAvailable(): boolean {
  return typeof navigator !== 'undefined' && typeof navigator.storage?.getDirectory === 'function'
    && typeof navigator.locks?.request === 'function' && typeof Worker === 'function';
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
  private manifestRevision = 0;
  private initPromise: Promise<OpfsManifest | null> | null = null;

  private ensureWorker(): Worker {
    if (this.worker) return this.worker;
    const worker = new Worker(new URL('./opfs-io.worker.ts', import.meta.url), { type: 'module' });
    worker.onmessage = (event: MessageEvent<OpfsWorkerResponse>) => {
      const msg = event.data;
      if (msg.kind === 'manifestInvalidated') {
        this.invalidateManifest();
        return;
      }
      const rpc = this.pending.get(msg.id);
      if (!rpc) return;
      if (msg.kind === 'fileReady') {
        rpc.onFile?.(msg.name, msg.buffer);
        return;
      }
      this.pending.delete(msg.id);
      if (msg.kind === 'error') rpc.reject(msg.aborted ? new DOMException(msg.message, 'AbortError') : new Error(msg.message));
      else if (msg.kind === 'manifest') rpc.resolve(msg);
      else rpc.resolve(undefined);
    };
    worker.onerror = (err: ErrorEvent) => {
      err.preventDefault();
      this.failAll(new Error(err.message || 'OPFS worker crashed'));
    };
    worker.onmessageerror = () => {
      this.failAll(new Error('OPFS worker message deserialization failed'));
    };
    this.worker = worker;
    return worker;
  }

  private invalidateManifest(): void {
    this.manifestRevision++;
    this.manifest = null;
    this.initPromise = null;
  }

  private async requestManifest(req: Exclude<OpfsWorkerCall, { kind: 'readFiles' | 'reclaimGeneration' }>, transfer?: Transferable[]): Promise<OpfsManifestReply> {
    const revision = this.manifestRevision;
    try {
      const result = await this.call<OpfsManifestReply>(req, transfer);
      if (revision === this.manifestRevision) this.manifest = result.manifest;
      return result;
    } catch (err) {
      // An earlier eviction may already have committed when a later write fails.
      this.invalidateManifest();
      throw err;
    }
  }

  private failAll(error: Error): void {
    const entries = [...this.pending.values()];
    this.pending.clear();
    this.worker?.terminate();
    this.worker = null;
    this.invalidateManifest();
    for (const rpc of entries) rpc.reject(error);
  }

  private call<T>(req: OpfsWorkerCall, transfer?: Transferable[], onFile?: (name: string, buf: ArrayBuffer | null) => void): Promise<T> {
    const id = this.nextId++;
    const worker = this.ensureWorker();
    return new Promise<T>((resolve, reject) => {
      this.pending.set(id, { resolve: resolve as (v: unknown) => void, reject, onFile });
      const payload = { ...req, id } as OpfsWorkerRequest;
      try { if (transfer?.length) worker.postMessage(payload, transfer); else worker.postMessage(payload); }
      catch (err) { this.pending.delete(id); reject(err); }
    });
  }

  /** Synchronous snapshot of the already-loaded manifest, or null before init completes. */
  peekManifest(): OpfsManifest | null { return this.manifest; }

  /** Load manifest into memory (idempotent; safe to pre-warm at app boot). */
  async ensureManifest(): Promise<OpfsManifest | null> {
    if (!isOpfsAvailable()) return null;
    if (this.manifest) return this.manifest;
    if (!this.initPromise) {
      const pending = this.requestManifest({ kind: 'init' })
        .then(({ manifest }) => manifest)
        .catch((err: unknown) => {
          console.warn('[OPFS Cache] init failed; falling back:', err);
          return null;
        })
        .finally(() => { if (this.initPromise === pending) this.initPromise = null; });
      this.initPromise = pending;
    }
    return this.initPromise;
  }

  /** Read `gpu.bin`, `meta.bin`, and `source.bin` pipelined so GPU adoption runs immediately. */
  readSnapshotFiles(dirName: string): OpfsStreamingRead {
    const parts = new Map<string, (buffer: ArrayBuffer | null) => void>();
    const part = (name: string) => new Promise<ArrayBuffer | null>((resolve) => { parts.set(name, resolve); });
    let interrupted = false;
    const read = { gpu: part('gpu.bin'), meta: part('meta.bin'), source: part('source.bin'), interrupted: () => interrupted };
    void this.call<void>({ kind: 'readFiles', dirName, files: [...parts.keys()] }, undefined, (name, buffer) => parts.get(name)?.(buffer)).catch((err: unknown) => {
      interrupted = isAbortError(err) || isOutOfMemory(err);
      if (isAbortError(err)) return;
      console.warn('[OPFS Cache] streaming read failed:', err);
    }).finally(() => { for (const resolve of parts.values()) resolve(null); }); // nothing for a part that has arrived
    return read;
  }

  async readCpuFile(dirName: string): Promise<ArrayBuffer | null> {
    let buffer: ArrayBuffer | null = null;
    await this.call<void>({ kind: 'readFiles', dirName, files: ['cpu.bin'] }, undefined, (_name, read) => { buffer = read; });
    return buffer;
  }

  async writeEntryFiles(
    entry: OpfsManifestEntry,
    files: Array<{ name: string; buffer: ArrayBuffer }>,
  ): Promise<boolean> {
    try {
      const { written } = await this.requestManifest({ kind: 'writeEntry', entry, files }, files.map((file) => file.buffer));
      return written === true;
    } catch (err) {
      console.warn('[OPFS Cache] writeEntry failed:', err);
      return false;
    }
  }

  async deleteEntry(key: string, expectedDirName: string): Promise<void> {
    if (!isOpfsAvailable()) return;
    try {
      await this.requestManifest({ kind: 'deleteEntry', key, expectedDirName });
    } catch (err) {
      console.warn('[OPFS Cache] deleteEntry failed:', err);
    }
  }

  async forgetEntries(dirNames: string[]): Promise<void> {
    await this.requestManifest({ kind: 'forgetEntries', dirNames });
  }

  touchEntry(key: string): void {
    if (!isOpfsAvailable()) return;
    void this.requestManifest({ kind: 'touchEntry', key }).catch((err: unknown) => {
      console.warn('[OPFS Cache] manifest LRU update failed:', err);
    });
  }

  async reclaimGeneration(dirName: string): Promise<void> {
    try {
      await this.call<void>({ kind: 'reclaimGeneration', dirName });
    } catch (error) {
      console.warn('[OPFS Cache] released generation cleanup failed:', error);
    }
  }

  async clearAll(): Promise<void> {
    if (!isOpfsAvailable()) return;
    await this.requestManifest({ kind: 'clearAll' });
  }
}

const client = new OpfsWorkerClient();

/** Pre-warm the OPFS worker and load the manifest into RAM at idle boot. */
export function warmOpfsCache(): void {
  if (!isOpfsAvailable()) return;
  void client.ensureManifest();
}

/** Synchronous check for an already-loaded manifest candidate by name + size + mtime + options (speculative prefetch only). */
export function peekOpfsMtimeCandidate(file: File, optionsKey: string): OpfsManifestEntry | null {
  const manifest = client.peekManifest();
  if (!manifest || file.lastModified <= 0) return null;
  let match: OpfsManifestEntry | null = null;
  for (const entry of Object.values(manifest.entries)) {
    if (entry.fileName === file.name && entry.fileSize === file.size && entry.lastModified === file.lastModified && entry.optionsKey === optionsKey) {
      if (match) return null; // ambiguous -> defer to sampled fingerprint lookup
      match = entry;
    }
  }
  return match;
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
 * Fast pre-read lookup for a local IFC `File` using the already-read `headBuf`
 * and a 160 KB spread-sampled content fingerprint (only read when at least one
 * stored entry matches `fileSize + headHash + optionsKey`).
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

  // Only read 160 KB spread sample when at least one stored entry matches this size, header, and options.
  const candidate = entries.some((e) => e.fileSize === file.size && e.headHash === headHash && e.optionsKey === optionsKey);
  if (!candidate) return null;

  const fp = await computeSourceFingerprintFromBlob(file);
  const key = buildKey(fp.hex);
  const entry = manifest.entries[key];
  if (!entry || entry.headHash !== headHash || entry.optionsKey !== optionsKey) return null;
  client.touchEntry(entry.key);
  return { entry, matchTier: entry.lastModified > 0 && entry.lastModified === file.lastModified ? 'mtime-head' : 'sampled' };
}

/** Retain the generation before starting the pipelined zero-copy read. */
export function readOpfsSnapshotFiles(entry: OpfsManifestEntry): RetainedOpfsRead {
  const lease = new Promise<(() => void) | null>((ready) => {
    // Acquisitions take the same origin lock as eviction. Once the shared
    // generation lock is held, release the origin lock so reads can proceed.
    void navigator.locks.request(OPFS_CACHE_ROOT_DIR, () => new Promise<void>((acquired, reject) => {
      void navigator.locks.request(OPFS_GENERATION_LOCK_PREFIX + entry.dirName, { mode: 'shared' }, () =>
        new Promise<void>(release => {
          ready(release);
          acquired();
        }),
      ).then(() => client.reclaimGeneration(entry.dirName), reject);
    })).catch(error => {
      console.warn('[OPFS Cache] generation retention failed:', error);
      ready(null);
    });
  });
  let started: OpfsStreamingRead | null = null;
  const stream = lease.then(release => (started = release ? client.readSnapshotFiles(entry.dirName) : null)).catch(error => {
    console.warn('[OPFS Cache] retained snapshot read failed:', error);
    return null;
  });
  return {
    gpu: stream.then(read => read?.gpu ?? null),
    meta: stream.then(read => read?.meta ?? null),
    source: stream.then(read => read?.source ?? null),
    interrupted: () => started?.interrupted() ?? true,
    release: () => { void lease.then(release => release?.()); },
  };
}

export function readOpfsCpuFile(entry: OpfsManifestEntry): Promise<ArrayBuffer | null> {
  return client.readCpuFile(entry.dirName);
}

/** Write all snapshot files atomically into OPFS with quota and LRU enforcement. */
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
  worldView?: false;
  gpuBuffer: ArrayBuffer;
  metaBuffer: ArrayBuffer;
  sourceBuffer: ArrayBuffer;
  cpuBuffer: ArrayBuffer;
}): Promise<boolean> {
  if (!isOpfsAvailable()) return false;
  const totalBytes = opts.gpuBuffer.byteLength + opts.metaBuffer.byteLength + opts.sourceBuffer.byteLength + opts.cpuBuffer.byteLength;
  if (totalBytes > PER_ENTRY_MAX_BYTES) return false;
  const now = Date.now();
  const dirName = `${entryDirName(opts.key)}_${crypto.randomUUID()}`;
  const entry: OpfsManifestEntry = {
    key: opts.key,
    optionsKey: opts.optionsKey,
    dirName,
    fileName: opts.fileName,
    fileSize: opts.fileSize,
    lastModified: opts.lastModified,
    headHash: opts.headHash,
    sampledFingerprint: opts.sampledFingerprint,
    fullSourceHash: opts.fullSourceHash,
    sourceContentKey: opts.sourceContentKey,
    sceneSnapshotKey: opts.sceneSnapshotKey,
    ...(opts.worldView === false ? { worldView: false } : {}),
    totalBytes,
    createdAt: now,
    lastAccessedAt: now,
  };
  return client.writeEntryFiles(entry, [
    { name: 'gpu.bin', buffer: opts.gpuBuffer },
    { name: 'meta.bin', buffer: opts.metaBuffer },
    { name: 'source.bin', buffer: opts.sourceBuffer },
    { name: 'cpu.bin', buffer: opts.cpuBuffer },
  ]);
}

/** Discard only the generation that was read, even if another tab has replaced it. */
export function deleteOpfsSnapshotEntry(key: string, expectedDirName: string): Promise<void> {
  return client.deleteEntry(key, expectedDirName);
}

/** Forget copies whose folders are gone (#14851). A lookup that comes before this finds no files, which is a miss. */
export async function forgetOpfsSnapshots(dirNames: ReadonlySet<string>): Promise<void> {
  if (isOpfsAvailable()) await client.forgetEntries([...dirNames]);
}

export function clearOpfsSnapshotCache(): Promise<void> {
  return client.clearAll();
}
