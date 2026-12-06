/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Persistent Node `worker_threads` pool for multi-threaded `@ifc-lite/wasm`
 * benchmarking. Pre-initializes one `IfcAPI` per worker from a shared compiled
 * `WebAssembly.Module` and drives dynamic work-stealing chunks over shared
 * source bytes and entity-index columns.
 */

import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Worker } from 'node:worker_threads';

const __dirname = dirname(fileURLToPath(import.meta.url));
const WORKER_SCRIPT = resolve(__dirname, 'engine-bench-wasm-worker.mjs');

export function concatU32(chunks) {
  let total = 0;
  for (const c of chunks) total += c.length;
  const out = new Uint32Array(total);
  let off = 0;
  for (const c of chunks) {
    out.set(c, off);
    off += c.length;
  }
  return out;
}

export function toSabU32(arr) {
  const sab = new SharedArrayBuffer(arr.byteLength);
  new Uint32Array(sab).set(arr);
  return sab;
}

export class WasmWorkerPool {
  constructor(threads, wasmJsPath, wasmModule) {
    this.threads = threads;
    this.wasmJsPath = wasmJsPath;
    this.wasmModule = wasmModule;
    this.workers = [];
    this.nextId = 1;
  }

  async init() {
    const readyPromises = [];
    for (let i = 0; i < this.threads; i++) {
      const w = new Worker(WORKER_SCRIPT, {
        workerData: { wasmJsPath: this.wasmJsPath, wasmModule: this.wasmModule },
      });
      this.workers.push(w);
      readyPromises.push(new Promise((res, rej) => {
        const onMsg = (m) => {
          if (m.type === 'ready') {
            w.off('message', onMsg);
            w.off('error', rej);
            res();
          }
        };
        w.on('message', onMsg);
        w.on('error', rej);
      }));
    }
    await Promise.all(readyPromises);
  }

  callWorker(w, msg, transfer) {
    const id = this.nextId++;
    return new Promise((res, rej) => {
      const onMsg = (m) => {
        if (m.id !== id) return;
        w.off('message', onMsg);
        w.off('error', onErr);
        if (m.type === 'error') rej(new Error(m.error));
        else res(m);
      };
      const onErr = (err) => {
        w.off('message', onMsg);
        rej(err);
      };
      w.on('message', onMsg);
      w.on('error', onErr);
      if (transfer && transfer.length > 0) {
        w.postMessage({ ...msg, id }, transfer);
      } else {
        w.postMessage({ ...msg, id });
      }
    });
  }

  async terminate() {
    await Promise.all(this.workers.map((w) => w.terminate()));
  }
}
