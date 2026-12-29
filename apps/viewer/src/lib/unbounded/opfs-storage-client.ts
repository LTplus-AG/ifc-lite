/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { resolve as translate } from '../../i18n/registry.js';
import { isMissingWorkerScript, recoverMissingFile } from '../missing-file.js';
import { keepFolder } from './opfs-folder-cleanup.js';
import { noteOpenedHere } from './opfs-folder-owner.js';
import { estimateRequiredOpfsBytes } from './opfs-quota-guard.js';
import { MissingWorkerScriptError, OpfsRequestError, OpfsSilenceError, workerLost } from './opfs-storage-error.js';
import { folderOf, SHORT_LIMIT_MS, STEP_LIMIT_MS, type AppendScanPayload, type FinalizeColdPayload, type WarmCheckResult } from './opfs-storage-host.js';
import type { OpfsStorageController } from './opfs-storage-session.js';
import type { OpfsWorkerRequest } from './opfs-worker-dispatch.js';
import type { UnboundedOpfsLookup } from './unbounded-data-store.js';

type Kind = OpfsWorkerRequest['kind'];
type Command = { [K in Kind]: Omit<Extract<OpfsWorkerRequest, { kind: K }>, 'id'> }[Kind];
type Result<K extends Exclude<Kind, 'makeRoom'>> = Awaited<ReturnType<OpfsStorageController[K]>>;
type Replies = {
  probeSyncAccessHandle: Result<'probeSyncAccessHandle'>;
  checkWarm: Omit<WarmCheckResult, 'transfers'>;
  isInUse: { inUse: boolean };
  beginCold: Result<'beginCold'>;
  lookupGuid: { ids: number[] };
  lookupEntityRels: Result<'lookupEntityRels'>;
  readTileProducts: { productIds: Uint32Array };
  findTileForProduct: { tileId: number | null };
  findTilesForProducts: { pairs: Uint32Array };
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
interface Pending {
  command: Command;
  transfers: Transferable[];
  resolve: (payload: object) => void;
  reject: (reason: unknown) => void;
  /** A worker has got it, and may have carried it out. */
  sent?: boolean;
}

/** Silence is counted in ticks: time in which this thread slept or was busy counts as one. */
const TICK_MS = 5_000;
/**
 * The limit while an index is in use, whatever longer one the worker has named: tiles wait, and a new worker can take
 * over (#14653). It counts only time in which the page was awake and visible.
 */
const IN_USE_LIMIT_MS = 10_000;
/** A tick later than this follows sleep or a busy page, and the answer may be waiting behind it. */
const LATE_MS = 1_000;
/** Waits before each try to open the index in a new worker. The browser may free the old one's files a little later. */
const REOPEN_WAITS_MS = [0, 250, 500, 1000, 2000];

const startWorker = (): StorageWorker => new Worker(new URL('./opfs-storage.worker.ts', import.meta.url), { type: 'module' });

/**
 * One dedicated worker per session. Pass the client directly to UnboundedDataStore.
 *
 * A worker that falls silent while an index is in use is replaced, one time: the new one opens the same index and gets
 * the unanswered reads again. Any other loss of the worker ends the client.
 */
export class OpfsStorageClient implements UnboundedOpfsLookup {
  /** Called once when the worker is lost for good, also when no request waits. Not for `close`, `dispose` or an abort. */
  onFailure?: (error: Error) => void;
  private readonly pending = new Map<number, Pending>();
  private nextId = 1;
  private requiredBytes = 0;
  private failure?: Error;
  private closing?: Promise<void>;
  /** Set while the worker has a stored folder open (#14916). */
  private release?: ReturnType<typeof noteOpenedHere>;
  private readonly abort = () => this.dispose();
  /** Runs while a request waits for its answer. */
  private watch?: ReturnType<typeof setInterval>;
  private silentMs = 0;
  private limitMs = STEP_LIMIT_MS;
  /** The worker has said something. Until then its script may never have started. */
  private started = false;
  /** The part of the silence in which the page was awake and visible, counted up to `countedAt`. */
  private awakeMs = 0;
  private countedAt = 0;
  /** Whether the page has been visible since `countedAt`. */
  private visible = true;
  /** The file opened last, with its folder, and whether its index is complete, so that another worker can open it. */
  private index?: { file: Extract<Command, { kind: 'checkWarm' }>; complete: boolean };
  private replaced = false;
  /** While a new worker opens the index: the requests it gets afterwards. */
  private held?: Pending[];

  constructor(
    private readonly signal?: AbortSignal,
    private worker: StorageWorker = startWorker(),
    private readonly startAnother: () => StorageWorker = startWorker,
  ) {
    this.listen(worker);
    if (signal?.aborted) this.dispose();
    else signal?.addEventListener('abort', this.abort, { once: true });
  }

  private listen(worker: StorageWorker): void {
    worker.onmessage = ({ data }: MessageEvent<{ id: number; ok: boolean; error?: string; name?: string } & { alive?: number; hit?: boolean; folder?: string }>) => {
      this.started = true;
      this.heard(data.alive);
      const { id, ok, error, name, folder, ...payload } = data;
      const request = this.pending.get(id);
      if (!request) return;
      this.pending.delete(id); this.rest();
      const { command } = request;
      if (!ok) return request.reject(new OpfsRequestError(error ?? 'OPFS worker request failed', command.kind, name));
      if (command.kind === 'checkWarm') this.index = { file: { ...command, folder }, complete: payload.hit === true };
      else if (command.kind === 'beginCold') { if (this.index && folder) this.index.file.folder = folder; return request.resolve({ ...payload, folder }); }
      else if (command.kind === 'finalizeCold' && this.index) this.index.complete = true;
      request.resolve(payload);
    };
    // Not replaced: a crash is likely to come again on the same data, and a new worker would hide it.
    worker.onerror = event => {
      if (!isMissingWorkerScript(event)) { this.crashed(event.message || 'OPFS worker failed'); return; }
      void recoverMissingFile({ shownByCaller: true });
      this.fail(new MissingWorkerScriptError(translate('viewerShell.missingFile.message')));
    };
    worker.onmessageerror = () => this.crashed('Could not deserialize OPFS worker reply');
  }

  /** Nothing can be asked any more: the worker is lost, or the client was disposed of. */
  get ended(): boolean { return this.failure !== undefined; }

  /** Set once the script of the worker, or one that it imports, turned out to be missing (#14928). */
  get missingScript(): MissingWorkerScriptError | undefined {
    return this.failure instanceof MissingWorkerScriptError ? this.failure : undefined;
  }

  private crashed(message: string): void { this.fail(this.inUse ? workerLost(message) : new Error(message)); }

  /** Closing has its own limit, and opening or building an index can take long and cannot be resumed. */
  private get inUse(): boolean {
    return this.held !== undefined || (this.index?.complete === true && this.closing === undefined);
  }

  private heard(limitMs = this.started ? STEP_LIMIT_MS : SHORT_LIMIT_MS): void {
    this.count();
    this.silentMs = this.awakeMs = 0;
    this.limitMs = limitMs;
  }

  /** On each tick and whenever the page is hidden or shown, so that hidden time never counts as visible. */
  private readonly count = (): void => {
    const now = Date.now(), passed = now - this.countedAt;
    if (this.visible && passed >= 0 && passed <= TICK_MS + LATE_MS) this.awakeMs += passed;
    this.countedAt = now;
    this.visible = globalThis.document?.visibilityState !== 'hidden';
  };

  private tick(): void {
    this.count();
    if (this.inUse) {
      // Only visible time decides: a page can stay hidden for hours.
      if (this.awakeMs < IN_USE_LIMIT_MS) return;
      const silence = new OpfsSilenceError(IN_USE_LIMIT_MS / 1000);
      if (this.replaced) this.fail(silence);
      else void this.replace(silence);
      return;
    }
    this.silentMs += TICK_MS;
    // The first tick can come at once.
    if (this.silentMs > this.limitMs) this.fail(new OpfsSilenceError(this.limitMs / 1000));
  }

  /** While no request waits, silence says nothing. */
  private rest(): void {
    if (this.pending.size) return;
    clearInterval(this.watch);
    this.watch = undefined;
    globalThis.document?.removeEventListener('visibilitychange', this.count);
  }

  private request<C extends Command>(command: C, transfers: Transferable[] = []): Promise<Reply<C['kind']>> {
    if (this.failure) return Promise.reject(this.failure);
    if (this.closing) return Promise.reject(new Error('OPFS client closing'));
    return new Promise((resolve, reject) => {
      // The dispatcher echoes only the id. Correlate the payload with the originating command here.
      const request: Pending = { command, transfers, resolve: payload => resolve(payload as Reply<C['kind']>), reject };
      if (this.held) this.held.push(request);
      else this.send(request);
    });
  }

  private send(request: Pending): void {
    const { command, transfers } = request;
    // From here on the old index is gone or in doubt, whatever becomes of the request.
    if (this.index && (command.kind === 'checkWarm' || command.kind === 'beginCold' || command.kind === 'invalidate')) this.index.complete = false;
    const id = this.nextId++;
    request.sent = true;
    this.pending.set(id, request);
    if (this.watch === undefined) {
      this.heard();
      this.watch = setInterval(() => this.tick(), TICK_MS);
      globalThis.document?.addEventListener('visibilitychange', this.count);
    }
    try {
      this.worker.postMessage({ ...command, id }, transfers);
    } catch (error) {
      this.pending.delete(id);
      this.rest();
      this.nextId = id; // Not sent. The worker counts on ids without gaps to name a request it cannot read.
      request.reject(error);
    }
  }

  private async replace(silence: OpfsSilenceError): Promise<void> {
    const held = this.held = [...this.pending.values()];
    this.pending.clear();
    this.rest();
    this.replaced = true;
    console.warn(`[opfs-storage] ${silence.message}: "${held[0]?.command.kind}" is waiting. Starting a new worker.`);
    // No tab clears the index while neither worker holds it (#14851). It may be in a spare folder.
    const file = this.index?.file, release = file && keepFolder(globalThis.navigator?.locks, file.folder ?? folderOf(file.key));
    try {
      // First, because its files are locked as long as it lives. This also ends its hold on the folder (#14767).
      this.endWorker();
      this.worker = this.startAnother();
      this.nextId = 1; // The dispatcher of each worker counts from there.
      this.listen(this.worker);
      await this.reopen();
    } catch (error) {
      return this.fail(error instanceof OpfsRequestError && error.storageLost ? error : workerLost(`No new storage worker: ${String(error)}`));
    } finally {
      release?.();
    }
    if (this.failure) return;
    this.held = undefined;
    for (const request of held) {
      // Nobody knows whether a save arrived, and its tile was handed over: it counts as not saved.
      if (request.sent && request.command.kind === 'writeCachedTile') request.resolve({ written: false });
      else if (request.sent && request.command.kind === 'flushManifest') {
        request.reject(new OpfsRequestError('The tile list was not saved', 'flushManifest', 'TimeoutError'));
      } else this.send(request);
    }
  }

  /** The new worker holds the folder from its first try on. Without Web Locks another tab may have removed it before that, and no try succeeds. */
  private async reopen(): Promise<void> {
    const command = this.index?.file;
    if (command) for (const wait of REOPEN_WAITS_MS) {
      if (wait) await new Promise(resolve => setTimeout(resolve, wait));
      if (this.failure) throw this.failure;
      // Also a miss while the old worker's files are still locked.
      const { hit } = await new Promise<{ hit?: boolean }>((resolve, reject) => {
        this.send({ command, transfers: [], resolve, reject });
      });
      if (hit) return;
    }
    throw workerLost('The new storage worker could not open the index');
  }

  /** A cold scan sharing our signal must roll back on this same serialized
   * worker before cancellation can terminate it. Other users retain immediate abort. */
  deferAbortForRollback(signal: AbortSignal): (() => void) | undefined {
    if (signal !== this.signal || this.failure) return undefined;
    // Stop waiting for ACKs immediately, including a lost finalize reply.
    // The serialized worker still drains those commands before invalidate.
    const cancel = () => {
      for (const [id, request] of this.pending) {
        if (request.command.kind === 'invalidate') continue;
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
    this.requiredBytes = estimateRequiredOpfsBytes(fileSize);
    return this.opening(key, this.request({ kind: 'checkWarm', key, fileSize, lastModified }), warm => warm.hit);
  }
  /** Whether this tab or another one has the stored files of `key` open. Holds the folder, so ask after `makeRoom`. */
  async isInUse(key: string): Promise<boolean> { return (await this.request({ kind: 'isInUse', key })).inUse; }
  /** Never fails: a file opens also when no old folder could be removed. */
  async makeRoom(key: string, requiredBytes: number): Promise<void> {
    await this.request({ kind: 'makeRoom', key, requiredBytes }).catch((error: unknown) => {
      if (!this.failure) console.warn('[opfs-storage] old folders not removed:', error);
    });
  }
  beginCold(key: string) {
    return this.opening(key, this.request({ kind: 'beginCold', key, requiredBytes: this.requiredBytes }), () => true);
  }
  /** Noted from the request on: the worker holds the folder before it answers. */
  private async opening<T>(key: string, request: Promise<T>, opened: (reply: T) => boolean): Promise<T> {
    if (!this.failure) this.release ??= noteOpenedHere(key);
    const refused = () => { this.release?.(false); this.release = undefined; };
    try {
      const reply = await request;
      if (!opened(reply)) refused();
      return reply;
    } catch (error) {
      // Without an answer of the worker, it may hold the folder until it is ended.
      if (error instanceof OpfsRequestError && !this.failure) refused();
      throw error;
    }
  }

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
  /** The tile of each of these products that has one, as `[tile, product, ...]`. */
  async findTilesForProducts(productIds: Uint32Array) {
    return (await this.request({ kind: 'findTilesForProducts', productIds })).pairs;
  }
  /** Copies the ids: a new worker may need them again. */
  lookupTileSideData(sortedIds: Uint32Array) { return this.request({ kind: 'lookupTileSideData', sortedIds }); }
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

  /** The worker is lost for good. */
  private fail(error: Error): void {
    if (this.failure) return;
    console.warn('[opfs-storage] storage worker lost:', error);
    this.stop(error);
    this.onFailure?.(error);
  }

  /** Without its handlers, nothing that the worker has already sent arrives any more. */
  private endWorker(): void {
    this.worker.onmessage = this.worker.onerror = this.worker.onmessageerror = null;
    this.worker.terminate();
  }

  private stop(error: Error): void {
    if (this.failure) return;
    this.failure = error;
    this.signal?.removeEventListener('abort', this.abort);
    this.endWorker();
    this.release?.();
    for (const request of [...this.pending.values(), ...this.held ?? []]) request.reject(error);
    this.pending.clear();
    this.held = undefined;
    this.rest();
  }
}
