/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Worker pool, OPFS RPC client, and precompiled `WebAssembly.Module` helpers
 * for `UnboundedSessionCoordinator`.
 *
 * Enforces the hard O(1) wasm32 memory backstop (Opus B1/S3): terminates and
 * respawns any mesher worker whenever `wasmHeapBytes > 96 MiB` or after every
 * 24 tiles, reusing the precompiled `WebAssembly.Module` (< 30 ms respawn).
 */

import type { UnboundedTilePayload } from '@ifc-lite/renderer';
import wasmUrl from '@ifc-lite/wasm/pkg/ifc-lite_bg.wasm?url';
import type { SerializedEntityBlocks } from './entity-block-index.js';
import type { UnboundedOpfsLookup } from './unbounded-data-store.js';

const MESHER_POOL_SIZE = 2;
const WORKER_RECYCLE_WASM_BYTES = 96 * 1024 * 1024;
const WORKER_RECYCLE_TILE_COUNT = 24;

let cachedWasmModulePromise: Promise<WebAssembly.Module> | null = null;

export function getPrecompiledWasmModule(): Promise<WebAssembly.Module> {
  if (!cachedWasmModulePromise) {
    cachedWasmModulePromise = fetch(wasmUrl)
      .then((res) => res.arrayBuffer())
      .then((buf) => WebAssembly.compile(buf));
  }
  return cachedWasmModulePromise;
}

export async function computeFastFileFingerprint(file: File): Promise<string> {
  const sampleSize = 64 * 1024;
  const parts: Uint8Array[] = [new TextEncoder().encode(`${file.name}|${file.size}|${file.lastModified}|`)];
  const offsets = [
    0,
    Math.max(0, Math.floor(file.size / 2) - Math.floor(sampleSize / 2)),
    Math.max(0, file.size - sampleSize),
  ];
  for (const off of offsets) {
    const end = Math.min(file.size, off + sampleSize);
    if (end > off) parts.push(new Uint8Array(await file.slice(off, end).arrayBuffer()));
  }
  let total = 0;
  for (const p of parts) total += p.byteLength;
  const merged = new Uint8Array(total);
  let pos = 0;
  for (const p of parts) { merged.set(p, pos); pos += p.byteLength; }
  const digest = await crypto.subtle.digest('SHA-256', merged);
  return Array.from(new Uint8Array(digest)).map((b) => b.toString(16).padStart(2, '0')).join('').slice(0, 32);
}

export function bytesToBase64(bytes: Uint8Array): string {
  let s = '';
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s);
}

export function base64ToBytes(b64: string): Uint8Array {
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

export class OpfsStorageClient {
  private readonly worker: Worker;
  private readonly pending = new Map<number, { resolve: (v: Record<string, unknown>) => void; reject: (e: Error) => void }>();
  private nextId = 1;
  private disposed = false;

  constructor() {
    this.worker = new Worker(new URL('./opfs-storage.worker.ts', import.meta.url), { type: 'module' });
    this.worker.onmessage = (ev: MessageEvent) => {
      const { id, ok, error, ...rest } = ev.data as { id: number; ok: boolean; error?: string; [k: string]: unknown };
      const req = this.pending.get(id);
      if (!req) return;
      this.pending.delete(id);
      if (ok) req.resolve(rest);
      else req.reject(new Error(error ?? 'OPFS worker error'));
    };
  }

  call(kind: string, payload: Record<string, unknown> = {}, transfers: Transferable[] = []): Promise<Record<string, unknown>> {
    if (this.disposed) return Promise.reject(new Error('OPFS client disposed'));
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.worker.postMessage({ id, kind, ...payload }, transfers);
    });
  }

  asDataStoreLookup(): UnboundedOpfsLookup {
    return {
      lookupGuid: async (hashHi, hashLo) => {
        const r = await this.call('lookupGuid', { hashHi, hashLo });
        return (r.ids as number[]) ?? [];
      },
      lookupEntityRels: async (expressId) => {
        const r = await this.call('lookupEntityRels', { expressId });
        return { psetIds: (r.psetIds as number[]) ?? [], typeIds: (r.typeIds as number[]) ?? [] };
      },
    };
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.worker.postMessage({ id: this.nextId++, kind: 'close' });
    setTimeout(() => this.worker.terminate(), 200);
    for (const req of this.pending.values()) req.reject(new Error('Disposed'));
    this.pending.clear();
  }
}

export interface MesherPoolConfig {
  file: File;
  wasmModule: WebAssembly.Module | null;
  preamble: Uint8Array;
  blocks: SerializedEntityBlocks;
  knownRepMapIds: Uint32Array;
  lengthScale: number;
  planeAngleToRadians: number;
  rtcZup: [number, number, number];
  needsShift: boolean;
}

interface MesherSlot {
  worker: Worker;
  busy: boolean;
  tilesMeshed: number;
  wasmHeapBytes: number;
  ready: Promise<void>;
}

export class RecyclingMesherPool {
  private readonly slots: MesherSlot[] = [];
  private readonly callbacks = new Map<number, { resolve: (v: Record<string, unknown>) => void; reject: (e: Error) => void }>();
  private reqId = 1;
  private cfg: MesherPoolConfig | null = null;
  private disposed = false;
  private recycleCount = 0;

  get recycles(): number { return this.recycleCount; }
  get isSpawned(): boolean { return this.slots.length > 0; }

  async init(cfg: MesherPoolConfig): Promise<void> {
    this.cfg = cfg;
    if (this.slots.length > 0) return;
    for (let i = 0; i < MESHER_POOL_SIZE; i++) {
      this.slots.push(this.spawnSlot());
    }
    await Promise.all(this.slots.map((s) => s.ready));
  }

  async updateBlocks(blocks: SerializedEntityBlocks, knownRepMapIds: Uint32Array): Promise<void> {
    if (this.cfg) {
      this.cfg = { ...this.cfg, blocks, knownRepMapIds };
    }
    await Promise.all(this.slots.map((slot) => new Promise<void>((resolve, reject) => {
      const reqId = this.reqId++;
      this.callbacks.set(reqId, { resolve: () => resolve(), reject });
      slot.worker.postMessage({ kind: 'updateBlocks', reqId, blocks, knownRepMapIds });
    })));
  }

  async meshTile(args: {
    tileId: number;
    productIds: Uint32Array;
    originYup: [number, number, number];
    voidKeys: Uint32Array;
    voidVals: Uint32Array;
    styleKeys: Uint32Array;
    styleVals: Uint32Array;
    builtRepMapIds: Uint32Array;
  }): Promise<UnboundedTilePayload | null> {
    let slot = this.slots.find((m) => !m.busy);
    while (!slot && !this.disposed) {
      await new Promise((r) => setTimeout(r, 15));
      slot = this.slots.find((m) => !m.busy);
    }
    if (!slot || this.disposed) return null;
    await slot.ready;
    slot.busy = true;
    try {
      const reqId = this.reqId++;
      const res = await new Promise<Record<string, unknown>>((resolve, reject) => {
        this.callbacks.set(reqId, { resolve, reject });
        slot!.worker.postMessage({ kind: 'meshTile', reqId, ...args });
      });
      slot.tilesMeshed++;
      slot.wasmHeapBytes = (res.wasmHeapBytes as number) ?? 0;
      const payload = res.payload as UnboundedTilePayload;

      if (slot.wasmHeapBytes > WORKER_RECYCLE_WASM_BYTES || slot.tilesMeshed >= WORKER_RECYCLE_TILE_COUNT) {
        const idx = this.slots.indexOf(slot);
        slot.worker.terminate();
        this.recycleCount++;
        if (idx >= 0 && !this.disposed) this.slots[idx] = this.spawnSlot();
      }
      return payload;
    } finally {
      slot.busy = false;
    }
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    for (const s of this.slots) s.worker.terminate();
    this.slots.length = 0;
    for (const cb of this.callbacks.values()) cb.reject(new Error('Disposed'));
    this.callbacks.clear();
  }

  private spawnSlot(): MesherSlot {
    const cfg = this.cfg!;
    const w = new Worker(new URL('./unbounded-mesher.worker.ts', import.meta.url), { type: 'module' });
    const slot: MesherSlot = { worker: w, busy: false, tilesMeshed: 0, wasmHeapBytes: 0, ready: Promise.resolve() };
    w.onmessage = (ev: MessageEvent) => {
      const { reqId, ok, error, ...rest } = ev.data as { reqId?: number; ok?: boolean; error?: string; [k: string]: unknown };
      if (reqId === undefined) return;
      const cb = this.callbacks.get(reqId);
      if (!cb) return;
      this.callbacks.delete(reqId);
      if (ok) cb.resolve(rest);
      else cb.reject(new Error(error ?? 'Mesher worker error'));
    };
    const reqId = this.reqId++;
    slot.ready = new Promise<void>((resolve, reject) => {
      this.callbacks.set(reqId, {
        resolve: (r) => { slot.wasmHeapBytes = (r.wasmHeapBytes as number) ?? 0; resolve(); },
        reject,
      });
      w.postMessage({ kind: 'init', reqId, ...cfg });
    });
    return slot;
  }
}
