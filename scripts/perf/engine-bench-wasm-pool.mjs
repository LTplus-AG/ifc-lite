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

/**
 * Partition jobs into (1) a shared voided-host queue dispatched first in small
 * chunks so heavy CSG walls never serialize behind one worker, and (2) per-worker
 * affinity-routed queues so repeated IfcMappedItem / IfcFacetedBrep shapes hit
 * each worker's local dedup cache, with work-stealing across queues on drain.
 */
export function buildAffinityWorkQueues(jobsAll, affinityAll, voidKeys, activeCount) {
  const totalJobs = Math.floor(jobsAll.length / 3);
  const voidSet = voidKeys && voidKeys.length > 0 ? new Set(voidKeys) : null;
  const voidIdxs = [];
  const restIdxs = [];
  for (let i = 0; i < totalJobs; i++) {
    const id = jobsAll[i * 3];
    if (voidSet && voidSet.has(id)) voidIdxs.push(i);
    else restIdxs.push(i);
  }

  const queues = Array.from({ length: activeCount }, () => []);
  const keyToWorker = new Map();
  const maxPerWorker = Math.ceil(restIdxs.length / activeCount) + 16;
  let nextW = 0;
  for (let r = 0; r < restIdxs.length; r++) {
    const jobIdx = restIdxs[r];
    const key = affinityAll && jobIdx < affinityAll.length ? affinityAll[jobIdx] : jobsAll[jobIdx * 3];
    let target = keyToWorker.get(key);
    if (target === undefined || queues[target].length >= maxPerWorker) {
      let best = nextW % activeCount;
      for (let k = 1; k < activeCount; k++) {
        const cand = (nextW + k) % activeCount;
        if (queues[cand].length < queues[best].length) best = cand;
      }
      target = best;
      nextW = (best + 1) % activeCount;
      keyToWorker.set(key, target);
    }
    queues[target].push(jobIdx);
  }

  const pack = (idxs) => {
    const out = new Uint32Array(idxs.length * 3);
    for (let i = 0; i < idxs.length; i++) {
      const src = idxs[i] * 3;
      const dst = i * 3;
      out[dst] = jobsAll[src];
      out[dst + 1] = jobsAll[src + 1];
      out[dst + 2] = jobsAll[src + 2];
    }
    return out;
  };

  return {
    voidJobs: pack(voidIdxs),
    workerQueues: queues.map((q) => ({ jobs: pack(q), cursor: 0, count: q.length })),
  };
}

/**
 * Drive all active workers over void-LPT + affinity queues with guided chunking
 * and dynamic work-stealing from the busiest remaining queue.
 */
export async function runWorkStealingGeometry(pool, activeWorkers, jobsAll, affinityAll, voidKeys, needOrigin, onMesh) {
  const n = activeWorkers.length;
  const { voidJobs, workerQueues } = buildAffinityWorkQueues(jobsAll, affinityAll, voidKeys, n);
  const voidTotal = Math.floor(voidJobs.length / 3);
  let voidCursor = 0;

  const takeNextSlice = (wi) => {
    if (voidCursor < voidTotal) {
      const rem = voidTotal - voidCursor;
      const take = Math.max(1, Math.min(4, Math.ceil(rem / (n * 8))));
      const s = voidCursor;
      voidCursor = Math.min(voidTotal, s + take);
      return voidJobs.slice(s * 3, voidCursor * 3);
    }
    const own = workerQueues[wi];
    if (own.cursor < own.count) {
      const rem = own.count - own.cursor;
      const take = Math.max(1, Math.min(64, Math.ceil(rem / 6)));
      const s = own.cursor;
      own.cursor = Math.min(own.count, s + take);
      return own.jobs.slice(s * 3, own.cursor * 3);
    }
    let victim = -1;
    let bestRem = 0;
    for (let k = 0; k < n; k++) {
      const rem = workerQueues[k].count - workerQueues[k].cursor;
      if (rem > bestRem) { bestRem = rem; victim = k; }
    }
    if (victim >= 0 && bestRem > 0) {
      const q = workerQueues[victim];
      const take = Math.max(1, Math.min(16, Math.ceil(bestRem / 4)));
      const s = q.cursor;
      q.cursor = Math.min(q.count, s + take);
      return q.jobs.slice(s * 3, q.cursor * 3);
    }
    return null;
  };

  await Promise.all(activeWorkers.map(async (w, wi) => {
    while (true) {
      const slice = takeNextSlice(wi);
      if (!slice || slice.length === 0) break;
      const res = await pool.callWorker(w, { type: 'batch', jobs: slice, needOrigin }, [slice.buffer]);
      for (const mesh of res.meshes) onMesh(mesh);
    }
    await pool.callWorker(w, { type: 'clear' });
  }));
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
