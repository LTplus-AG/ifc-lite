/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { noteOpenedHere } from './opfs-folder-owner.js';
import { OpfsRequestError, OpfsSilenceError } from './opfs-storage-error.js';
import { STEP_LIMIT_MS, type AppendScanPayload, type FinalizeColdPayload, type WarmCheckResult } from './opfs-storage-host.js';
import type { OpfsStorageController } from './opfs-storage-session.js';
import type { OpfsWorkerRequest } from './opfs-worker-dispatch.js';
import type { UnboundedOpfsLookup } from './unbounded-data-store.js';

type Kind = OpfsWorkerRequest['kind'];
type Command = { [K in Kind]: Omit<Extract<OpfsWorkerRequest, { kind: K }>, 'id'> }[Kind];
type Result<K extends Kind> = Awaited<ReturnType<OpfsStorageController[K]>>;
type Replies = {
  probeSyncAccessHandle: Result<'probeSyncAccessHandle'>;
  checkWarm: Omit<WarmCheckResult, 'transfers'>;
  isInUse: { inUse: boolean };
  beginCold: Result<'beginCold'>;
  lookupGuid: { ids: number[] };
  lookupEntityRels: Result<'lookupEntityRels'>;
  readTileProducts: { productIds: Uint32Array };
  findTileForProduct: { tileId: number | null };
  lookupTileSideData: Result<'lookupTileSideData'>;
  readCachedTile: { buffer: ArrayBuffer | null };
  writeCachedTile: { written: boolean };
};
type Reply<K extends Kind> = K extends keyof Replies ? Replies[K] : void;
interface StorageWorker {
  postMessage(message: OpfsWorkerRequest, transfers: Transferable[]): void;
  onmessage: ((event: MessageEvent) => void) | null;
  onerror: ((event: ErrorEvent) => void) | null;
  onmessageerror: ((event: MessageEvent) => void) | null;
  terminate(): void;
}
type Pending = { kind: Kind; resolve: (payload: object) => void; reject: (error: Error) => void };

/** Silence is counted in ticks: time in which this thread slept or was busy counts as one. */
const TICK_MS = 5_000;

/** One dedicated worker per session. Pass the client directly to UnboundedDataStore. */
export class OpfsStorageClient implements UnboundedOpfsLookup {
  private readonly pending = new Map<number, Pending>();
  private nextId = 1;
  private failure?: Error;
  private closing?: Promise<void>;
  /** Set while the worker has a stored folder open (#14916). */
  private release?: () => void;
  private readonly abort = () => this.dispose();
  /** Runs while a request waits for its answer. */
  private watch?: ReturnType<typeof setInterval>;
  private silentMs = 0;
  private limitMs = STEP_LIMIT_MS;

  constructor(
    private readonly signal?: AbortSignal,
    private readonly worker: StorageWorker = new Worker(
      new URL('./opfs-storage.worker.ts', import.meta.url), { type: 'module' },
    ),
  ) {
    worker.onmessage = ({ data }: MessageEvent<{ id: number; ok: boolean; error?: string; name?: string } & { alive?: number }>) => {
      this.heard(data.alive);
      const { id, ok, error, name, ...payload } = data;
      const request = this.pending.get(id);
      if (!request) return;
      this.pending.delete(id);
      this.rest();
      if (ok) request.resolve(payload);
      else request.reject(new OpfsRequestError(error ?? 'OPFS worker request failed', request.kind, name));
    };
    worker.onerror = event => this.stop(new Error(event.message || 'OPFS worker failed'));
    worker.onmessageerror = () => this.stop(new Error('Could not deserialize OPFS worker reply'));
    if (signal?.aborted) this.dispose();
    else signal?.addEventListener('abort', this.abort, { once: true });
  }

  /** The worker lives. While requests wait, its next sign is due within `limitMs`. */
  private heard(limitMs = STEP_LIMIT_MS): void {
    this.silentMs = 0;
    this.limitMs = limitMs;
  }

  /** While no request waits, silence says nothing. */
  private rest(): void {
    if (this.pending.size) return;
    clearInterval(this.watch);
    this.watch = undefined;
  }

  private request<C extends Command>(command: C, transfers: Transferable[] = []): Promise<Reply<C['kind']>> {
    if (this.failure) return Promise.reject(this.failure);
    if (this.closing) return Promise.reject(new Error('OPFS client closing'));
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      // The dispatcher echoes only the id. Correlate the payload with the originating command here.
      this.pending.set(id, { kind: command.kind, resolve: payload => resolve(payload as Reply<C['kind']>), reject });
      if (this.watch === undefined) {
        this.heard();
        this.watch = setInterval(() => {
          this.silentMs += TICK_MS;
          // The first tick can come at once.
          if (this.silentMs > this.limitMs) this.stop(new OpfsSilenceError(this.limitMs / 1000));
        }, TICK_MS);
      }
      try {
        this.worker.postMessage({ ...command, id }, transfers);
      } catch (error) {
        this.pending.delete(id);
        this.rest();
        this.nextId = id; // Not sent. The worker counts on ids without gaps to name a request it cannot read.
        reject(error);
      }
    });
  }

  /** A cold scan sharing our signal must roll back on this same serialized
   * worker before cancellation can terminate it. Other users retain immediate abort. */
  deferAbortForRollback(signal: AbortSignal): (() => void) | undefined {
    if (signal !== this.signal || this.failure) return undefined;
    // Stop waiting for ACKs immediately, including a lost finalize reply.
    // The serialized worker still drains those commands before invalidate.
    const cancel = () => {
      for (const [id, request] of this.pending) {
        if (request.kind === 'invalidate') continue;
        this.pending.delete(id);
        request.reject(signal.reason);
      }
      this.rest();
    };
    signal.removeEventListener('abort', this.abort);
    signal.addEventListener('abort', cancel, { once: true });
    return () => {
      signal.removeEventListener('abort', cancel);
      if (signal.aborted) this.dispose();
      else if (!this.failure) signal.addEventListener('abort', this.abort, { once: true });
    };
  }

  probeSyncAccessHandle() { return this.request({ kind: 'probeSyncAccessHandle' }); }
  async checkWarm(key: string, fileSize: number, lastModified: number) {
    const warm = await this.request({ kind: 'checkWarm', key, fileSize, lastModified });
    if (warm.hit) this.noteOpened(key);
    return warm;
  }
  /** Whether this tab or another one has the stored files of `key` open. */
  async isInUse(key: string): Promise<boolean> { return (await this.request({ kind: 'isInUse', key })).inUse; }
  async beginCold(key: string) {
    const quota = await this.request({ kind: 'beginCold', key });
    this.noteOpened(key);
    return quota;
  }
  private noteOpened(key: string): void { if (!this.failure) this.release ??= noteOpenedHere(key); }

  /** Only explicitly transferred buffers are relinquished by the caller. */
  async appendScan(batch: AppendScanPayload, transfers: Transferable[] = []): Promise<void> {
    await this.request({ ...batch, kind: 'appendScan' }, transfers);
  }
  async finalizeCold(payload: FinalizeColdPayload, transfers: Transferable[] = []): Promise<void> {
    await this.request({ ...payload, kind: 'finalizeCold' }, transfers);
  }
  async invalidate(key: string, timeoutMs?: number): Promise<void> {
    // Invalidation is queued behind prior writes. If the queue stalls, stop
    // the worker and reject the pending request instead of claiming cleanup.
    const timer = timeoutMs === undefined ? undefined : setTimeout(() => {
      this.stop(new DOMException('OPFS rollback unconfirmed after timeout', 'TimeoutError'));
    }, timeoutMs);
    try {
      await this.request({ kind: 'invalidate', key });
    } finally {
      clearTimeout(timer);
    }
  }

  async lookupGuid(hashHi: number, hashLo: number) {
    return (await this.request({ kind: 'lookupGuid', hashHi, hashLo })).ids;
  }
  lookupEntityRels(expressId: number) { return this.request({ kind: 'lookupEntityRels', expressId }); }
  async readTileProducts(tileId: number) {
    return (await this.request({ kind: 'readTileProducts', tileId })).productIds;
  }
  async findTileForProduct(productId: number, hintTileId?: number) {
    return (await this.request({ kind: 'findTileForProduct', productId, hintTileId })).tileId;
  }
  lookupTileSideData(sortedIds: Uint32Array, transfers: Transferable[] = []) {
    return this.request({ kind: 'lookupTileSideData', sortedIds }, transfers);
  }
  async readCachedTile(tileId: number) {
    return (await this.request({ kind: 'readCachedTile', tileId })).buffer;
  }
  /** Transfers ownership of the encoded tile to the worker. */
  async writeCachedTile(tileId: number, buffer: ArrayBuffer, flushManifest = false) {
    return (await this.request({ kind: 'writeCachedTile', tileId, buffer, flushManifest }, [buffer])).written;
  }
  async flushManifest(): Promise<void> { await this.request({ kind: 'flushManifest' }); }

  /** Drain queued operations and wait for the worker to release its sync handles. */
  close(): Promise<void> {
    return this.closing ??= this.request({ kind: 'close' }).then(() => {
      this.stop(new Error('OPFS client closed'));
    }, error => {
      this.stop(error);
      throw error;
    });
  }

  /** Immediate session cancellation, including a blocked close. Does not roll back completed writes. */
  dispose(): void { this.stop(new DOMException('OPFS session cancelled', 'AbortError')); }

  private stop(error: Error): void {
    if (this.failure) return;
    this.failure = error;
    this.signal?.removeEventListener('abort', this.abort);
    this.worker.onmessage = this.worker.onerror = this.worker.onmessageerror = null;
    this.worker.terminate();
    this.release?.();
    for (const request of this.pending.values()) request.reject(error);
    this.pending.clear();
    this.rest();
  }
}
