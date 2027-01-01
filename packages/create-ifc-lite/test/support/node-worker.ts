/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The browser's `Worker`, on top of Node's worker threads. With it,
 * `processAdaptive()` starts its real worker pool in a Node test, as it does in
 * a browser: with the real worker file and the real WASM engine.
 */
import { readFile } from 'node:fs/promises';
import { Worker as NodeThread } from 'node:worker_threads';

const started: PoolWorker[] = [];

class PoolWorker extends EventTarget {
  onmessage: ((event: MessageEvent) => void) | null = null;
  onmessageerror: ((event: MessageEvent) => void) | null = null;
  onerror: ((event: Event) => void) | null = null;
  readonly thread: NodeThread;

  constructor(url: string | URL) {
    super();
    this.thread = new NodeThread(new URL('./node-worker-entry.mjs', import.meta.url), { workerData: String(url) });
    this.thread.on('message', (data) => {
      this.onmessage?.(new MessageEvent('message', { data }));
      this.dispatchEvent(new MessageEvent('message', { data }));
    });
    this.thread.on('error', (error: Error) => {
      const event = Object.assign(new Event('error'), { message: error.message, error });
      this.onerror?.(event);
    });
    started.push(this);
  }

  postMessage(message: unknown, options?: unknown[] | { transfer?: unknown[] }): void {
    const transfer = Array.isArray(options) ? options : options?.transfer;
    this.thread.postMessage(message, transfer as Parameters<NodeThread['postMessage']>[1]);
  }

  terminate(): void {
    void this.thread.terminate();
  }
}

/** Make `Worker` available. `started()` counts the workers, `stop()` ends them and removes `Worker`. */
export function installNodeWorkers(): { started: () => number; stop: () => Promise<void> } {
  const before = Object.getOwnPropertyDescriptor(globalThis, 'Worker');
  Object.defineProperty(globalThis, 'Worker', { value: PoolWorker, configurable: true, writable: true });
  // Node's fetch can't read file URLs, and the pool fetches the WASM binary from one.
  const networkFetch = globalThis.fetch;
  globalThis.fetch = async (input, init) => {
    const url = input instanceof Request ? input.url : String(input);
    if (!url.startsWith('file:')) return networkFetch(input, init);
    return new Response(await readFile(new URL(url)), { headers: { 'content-type': 'application/wasm' } });
  };
  started.length = 0;
  return {
    started: () => started.length,
    stop: async () => {
      await Promise.all(started.map((worker) => worker.thread.terminate()));
      if (before) Object.defineProperty(globalThis, 'Worker', before);
      else Reflect.deleteProperty(globalThis, 'Worker');
      globalThis.fetch = networkFetch;
    },
  };
}
