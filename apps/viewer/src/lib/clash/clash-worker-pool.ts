/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Generation-fenced multi-worker WASM clash pool: lazy Vite module worker (+0 B eager JS),
 * shared WebAssembly.Module with URL fallback, pool-wide byte admission (`POOL_BUDGET_BYTES`)
 * accounting for prototype residency, >128 MiB worker recycling, and <20 ms cancel teardown.
 */

import { compileSharedWasmModule } from '@ifc-lite/geometry';
import type { ClashWorkerRequest, ClashWorkerResponse } from '@/workers/clash.worker';

const MiB = 1024 * 1024;
export const POOL_BUDGET_BYTES = 200 * MiB;
export const WORKER_RECYCLE_BYTES = 128 * MiB;
export const WORKER_BASE_OVERHEAD_BYTES = 16 * MiB;
export const OVERSIZED_PAIR_THRESHOLD_BYTES = 64 * MiB;
export const MAX_SINGLE_PAIR_BYTES = 384 * MiB;

const activeWorkersGlobal = globalThis as { __ifc_lite_clash_active_workers__?: number };
function bumpActiveWorkers(delta: number): void {
  const next = Math.max(0, (activeWorkersGlobal.__ifc_lite_clash_active_workers__ ?? 0) + delta);
  activeWorkersGlobal.__ifc_lite_clash_active_workers__ = next;
}

export interface PackedPrototypes {
  readonly positions: Float32Array;
  readonly posRanges: Uint32Array;
  readonly indices: Uint32Array;
  readonly idxRanges: Uint32Array;
}

interface PendingReq {
  resolve: (res: ClashWorkerResponse) => void;
  reject: (err: Error) => void;
}

export class ClashWorkerUnavailableError extends Error {
  constructor(message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = 'ClashWorkerUnavailableError';
  }
}

export class ClashWorkerHandle {
  private worker: Worker | null = null;
  private nextId = 1;
  private readonly pending = new Map<number, PendingReq>();
  private disposed = false;
  wasmMemoryBytes = WORKER_BASE_OVERHEAD_BYTES;
  prototypesLoaded = false;

  async init(wasmModule: WebAssembly.Module | null, maxBvhBytes: number, skipWasm = false): Promise<void> {
    if (this.disposed) throw new DOMException('Clash run aborted', 'AbortError');

    const spawnAndInit = async (mod: WebAssembly.Module | undefined): Promise<void> => {
      if (this.disposed) throw new DOMException('Clash run aborted', 'AbortError');
      const w = new Worker(new URL('../../workers/clash.worker.ts', import.meta.url), { type: 'module' });
      this.worker = w;
      bumpActiveWorkers(1);
      w.onmessage = (ev: MessageEvent<ClashWorkerResponse>) => {
        const msg = ev.data;
        if (!msg) return;
        const p = this.pending.get(msg.id);
        if (!p) return;
        this.pending.delete(msg.id);
        if (msg.type === 'error') {
          const err = new Error(msg.message);
          (err as Error & { initFailed?: boolean }).initFailed = msg.initFailed;
          p.reject(err);
        } else {
          if ('wasmMemoryBytes' in msg && msg.wasmMemoryBytes > 0) {
            this.wasmMemoryBytes = msg.wasmMemoryBytes;
          }
          p.resolve(msg);
        }
      };
      w.onerror = (ev) => { this.failAll(new Error(ev.message || 'Clash worker crashed')); };
      w.onmessageerror = () => { this.failAll(new Error('Clash worker message deserialization error')); };

      const res = await this.send({ type: 'init', id: 0, wasmModule: mod, maxBvhBytes, skipWasm });
      if (res.type !== 'ready') throw new Error('Unexpected worker init reply');
    };

    if (wasmModule && !skipWasm) {
      try { await spawnAndInit(wasmModule); return; } catch (err) {
        if (this.disposed) throw err;
        // Handle BOTH synchronous DataCloneError on postMessage(wasmModule) AND receiver init failure.
        this.terminateOnly();
      }
    }
    try { await spawnAndInit(undefined); } catch (err) {
      this.terminateOnly();
      if (this.disposed || (err instanceof DOMException && err.name === 'AbortError')) throw err;
      throw new ClashWorkerUnavailableError(err instanceof Error ? err.message : String(err), { cause: err });
    }
  }

  send(req: ClashWorkerRequest, transfer?: Transferable[]): Promise<ClashWorkerResponse> {
    if (this.disposed || !this.worker) return Promise.reject(new DOMException('Clash run aborted', 'AbortError'));
    const id = this.nextId++;
    const stamped = { ...req, id };
    return new Promise<ClashWorkerResponse>((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      try {
        if (transfer && transfer.length > 0) this.worker!.postMessage(stamped, transfer);
        else this.worker!.postMessage(stamped);
      } catch (err) {
        this.pending.delete(id);
        reject(err instanceof Error ? err : new Error(String(err)));
      }
    });
  }

  async ensurePrototypes(protos: PackedPrototypes | null): Promise<void> {
    if (!protos || protos.positions.length === 0 || this.prototypesLoaded) return;
    const positions = new Float32Array(protos.positions), posRanges = new Uint32Array(protos.posRanges);
    const indices = new Uint32Array(protos.indices), idxRanges = new Uint32Array(protos.idxRanges);
    await this.send(
      { type: 'registerPrototypes', id: 0, positions, posRanges, indices, idxRanges },
      [positions.buffer, posRanges.buffer, indices.buffer, idxRanges.buffer],
    );
    this.prototypesLoaded = true;
  }

  private failAll(err: Error): void { for (const p of this.pending.values()) p.reject(err); this.pending.clear(); }

  private terminateOnly(): void {
    const w = this.worker;
    this.worker = null; this.prototypesLoaded = false;
    if (w) { w.onmessage = null; w.onerror = null; w.onmessageerror = null; w.terminate(); bumpActiveWorkers(-1); }
    this.failAll(new DOMException('Clash run aborted', 'AbortError'));
  }

  dispose(): void { if (this.disposed) return; this.disposed = true; this.terminateOnly(); }
}

export function prototypeTableBytes(protos: PackedPrototypes | null): number {
  return protos ? protos.positions.byteLength + protos.posRanges.byteLength + protos.indices.byteLength + protos.idxRanges.byteLength : 0;
}

export function pickClashWorkerCount(protoBytes = 0): number {
  const cores = typeof navigator !== 'undefined' && navigator.hardwareConcurrency ? navigator.hardwareConcurrency : 4;
  const isFirefox = typeof navigator !== 'undefined' && /Firefox/i.test(navigator.userAgent ?? '');
  const hwMax = Math.max(2, Math.min(isFirefox ? 3 : 4, cores - 1));
  if (protoBytes <= 0) return hwMax;
  const available = Math.max(0, POOL_BUDGET_BYTES - protoBytes);
  return Math.max(1, Math.min(hwMax, Math.floor(available / (WORKER_BASE_OVERHEAD_BYTES + protoBytes))));
}

/** Pool-wide worker manager with byte admission, prototype residency accounting, and recycling. */
export class ClashWorkerPool {
  readonly workerCount: number;
  readonly perWorkerBvhCapBytes: number;
  readonly admissionBudgetBytes: number;
  recycleCount = 0;
  maxWasmMemoryBytes = 0;
  private wasmModule: WebAssembly.Module | null = null;
  private readonly workers: ClashWorkerHandle[] = [];
  private disposed = false;
  private reservedBytes = 0;
  private skipWasm = false;

  constructor(workerCount = pickClashWorkerCount(), protoBytes = 0) {
    this.workerCount = Math.max(1, workerCount);
    const protoFootprint = (this.workerCount + 1) * Math.max(0, protoBytes);
    this.admissionBudgetBytes = Math.max(0, POOL_BUDGET_BYTES - protoFootprint);
    const perWorkerShare = Math.floor((this.admissionBudgetBytes - this.workerCount * WORKER_BASE_OVERHEAD_BYTES) / this.workerCount);
    this.perWorkerBvhCapBytes = Math.max(8 * MiB, Math.min(20 * MiB, perWorkerShare));
  }

  private async compileWasm(signal?: AbortSignal): Promise<void> {
    try {
      const extrasUrl = new URL('../../../../../packages/wasm/pkg-extras/ifc-lite-extras_bg.wasm', import.meta.url);
      const compileP = compileSharedWasmModule(extrasUrl.href);
      this.wasmModule = signal
        ? await new Promise<WebAssembly.Module | null>((resolve, reject) => {
          if (signal.aborted) { reject(new DOMException('Clash run aborted', 'AbortError')); return; }
          const onAb = () => reject(new DOMException('Clash run aborted', 'AbortError'));
          signal.addEventListener('abort', onAb, { once: true });
          compileP.then(
            (m) => { signal.removeEventListener('abort', onAb); resolve(m); },
            () => { signal.removeEventListener('abort', onAb); resolve(null); },
          );
        })
        : await compileP;
    } catch (err) {
      if (err instanceof DOMException && err.name === 'AbortError') throw err;
      // swallow-ok: workers fall back to async init() when shared compilation is unavailable
      this.wasmModule = null;
    }
  }

  async init(signal?: AbortSignal, opts?: { skipWasm?: boolean }): Promise<void> {
    this.skipWasm = opts?.skipWasm ?? false;
    if (signal?.aborted || this.disposed) throw new DOMException('Clash run aborted', 'AbortError');
    if (!this.skipWasm) await this.compileWasm(signal);
    if (signal?.aborted || this.disposed) throw new DOMException('Clash run aborted', 'AbortError');
    const spawned = Array.from({ length: this.workerCount }, () => new ClashWorkerHandle());
    this.workers.push(...spawned);
    try { await Promise.all(spawned.map((w) => w.init(this.wasmModule, this.perWorkerBvhCapBytes, this.skipWasm))); }
    catch (err) { this.dispose(); throw err; }
    if (signal?.aborted || this.disposed) { this.dispose(); throw new DOMException('Clash run aborted', 'AbortError'); }
  }

  getWorker(index: number): ClashWorkerHandle { return this.workers[index]; }

  /** Replace worker `index` if its WASM linear memory exceeded `WORKER_RECYCLE_BYTES` (or forced). */
  async maybeRecycle(index: number, force = false): Promise<void> {
    if (this.disposed) return;
    const current = this.workers[index];
    if (!current) return;
    if (current.wasmMemoryBytes > this.maxWasmMemoryBytes) this.maxWasmMemoryBytes = current.wasmMemoryBytes;
    if (!force && current.wasmMemoryBytes <= WORKER_RECYCLE_BYTES) return;
    this.recycleCount += 1;
    current.dispose();
    const fresh = new ClashWorkerHandle();
    this.workers[index] = fresh;
    await fresh.init(this.wasmModule, this.perWorkerBvhCapBytes, this.skipWasm);
  }

  canAdmit(bytes: number): boolean { return this.reservedBytes === 0 || this.reservedBytes + bytes <= this.admissionBudgetBytes; }
  reserve(bytes: number): void { this.reservedBytes += bytes; }
  release(bytes: number): void { this.reservedBytes = Math.max(0, this.reservedBytes - bytes); }
  isDisposed(): boolean { return this.disposed; }

  /** Synchronously terminates EVERY worker and clears pending promises (< 20 ms cancel). */
  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    for (const w of this.workers) {
      if (w.wasmMemoryBytes > this.maxWasmMemoryBytes) this.maxWasmMemoryBytes = w.wasmMemoryBytes;
      w.dispose();
    }
    this.workers.length = 0;
    this.reservedBytes = 0;
  }
}

export interface ChunkPoolBudget {
  readonly workerCount: number;
  canAdmit(bytes: number): boolean;
  reserve(bytes: number): void;
  release(bytes: number): void;
  isDisposed(): boolean;
}

/** Schedule chunks across workers with oversized serialization, byte admission, and fail-fast pack abort. */
export function schedulePageChunks<T>(
  chunks: readonly { readonly estimatedBytes: number; readonly oversized: boolean }[],
  budget: ChunkPoolBudget,
  preferNonZeroForOversized: boolean,
  pack: (chunkIdx: number, pageSignal: AbortSignal) => Promise<T>,
  releasePacked: (packed: T) => void,
  run: (chunkIdx: number, workerIdx: number, packed: T) => Promise<void>,
  signal?: AbortSignal,
): Promise<void> {
  const abortErr = () => new DOMException('Clash run aborted', 'AbortError');
  if (signal?.aborted || budget.isDisposed()) return Promise.reject(abortErr());
  if (chunks.length === 0) return Promise.resolve();
  let nextChunkIdx = 0, inFlight = 0, oversizedInFlight = false, packBusy = false, repumpRequested = false;
  const idleWorkers = Array.from({ length: budget.workerCount }, (_, i) => i);
  const pageAbort = new AbortController();

  return new Promise<void>((resolvePage, rejectPage) => {
    let settled = false;
    const forwardAbort = () => settle(true, abortErr());
    const settle = (failed: boolean, err?: unknown) => {
      if (settled) return;
      settled = true;
      signal?.removeEventListener('abort', forwardAbort);
      if (failed) { pageAbort.abort(); rejectPage(err instanceof Error ? err : new Error(String(err))); }
      else resolvePage();
    };
    signal?.addEventListener('abort', forwardAbort, { once: true });

    const pump = async () => {
      if (packBusy) { repumpRequested = true; return; }
      packBusy = true;
      repumpRequested = false;
      try {
        while (!settled && nextChunkIdx < chunks.length && idleWorkers.length > 0) {
          if (signal?.aborted || pageAbort.signal.aborted || budget.isDisposed()) { settle(true, abortErr()); return; }
          const chunkIdx = nextChunkIdx, spec = chunks[chunkIdx];
          if (oversizedInFlight || (spec.oversized && inFlight > 0) || !budget.canAdmit(spec.estimatedBytes)) break;

          let pickPos = 0;
          if (spec.oversized && preferNonZeroForOversized && idleWorkers.length > 1) {
            const nonZero = idleWorkers.findIndex((idx) => idx !== 0);
            if (nonZero >= 0) pickPos = nonZero;
          }
          const wIdx = idleWorkers.splice(pickPos, 1)[0];
          nextChunkIdx += 1; inFlight += 1;
          if (spec.oversized) oversizedInFlight = true;
          budget.reserve(spec.estimatedBytes);
          const releaseSlot = () => {
            budget.release(spec.estimatedBytes); inFlight -= 1;
            if (spec.oversized) oversizedInFlight = false;
            idleWorkers.push(wIdx);
          };

          let packed: T;
          try { packed = await pack(chunkIdx, pageAbort.signal); } catch (err) { releaseSlot(); settle(true, err); return; }
          if (signal?.aborted || pageAbort.signal.aborted || budget.isDisposed() || settled) {
            releasePacked(packed); releaseSlot(); settle(true, abortErr()); return;
          }

          (async () => {
            try { await run(chunkIdx, wIdx, packed); }
            catch (err) { releasePacked(packed); settle(true, err); return; }
            finally { releaseSlot(); }
            if (!settled) {
              if (signal?.aborted || pageAbort.signal.aborted || budget.isDisposed()) settle(true, abortErr());
              else if (nextChunkIdx >= chunks.length && inFlight === 0) settle(false);
              else void pump();
            }
          })();
        }
      } catch (err) { settle(true, err); } finally {
        packBusy = false;
        if (repumpRequested && !settled && nextChunkIdx < chunks.length && idleWorkers.length > 0) void pump();
      }
    };

    void pump();
  });
}
