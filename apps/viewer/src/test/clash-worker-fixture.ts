/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { Worker as NodeWorker } from 'node:worker_threads';
import type { ClashWorkerRequest } from '@/workers/clash.worker';

const WASM = new URL('./ifc-lite-extras_bg.wasm', import.meta.resolve('@ifc-lite/wasm/extras'));
export const clashWorkerWasmBuilt = (): boolean => existsSync(fileURLToPath(WASM));

/** Node's `fetch` refuses `file:`; the kernel is loaded from its build output. */
const FILE_FETCH = `
  const plainFetch = globalThis.fetch;
  globalThis.fetch = async (input, init) => {
    const url = String(input?.url ?? input);
    if (!url.startsWith('file:')) return plainFetch(input, init);
    const { readFile } = await import('node:fs/promises');
    return new Response(await readFile(new URL(url)), { headers: { 'content-type': 'application/wasm' } });
  };`;

/** The page-worker surface `clash.worker.ts` expects, on a Node thread. */
const BOOT = `
  import { parentPort, workerData } from 'node:worker_threads';
  ${FILE_FETCH}
  globalThis.self = globalThis;
  globalThis.postMessage = (message, transfer) => parentPort.postMessage(message, transfer);
  const early = [];
  const queue = (data) => early.push(data);
  parentPort.on('message', queue);
  await import(workerData);
  parentPort.off('message', queue);
  const receive = (data) => globalThis.onmessage({ data });
  parentPort.on('message', receive);
  early.forEach(receive);`;

/**
 * Replaces the global `Worker` with one that runs the real worker script it is given (clash, CSV export),
 * WASM included, on a Node thread, until the returned function restores it. `onRequest` sees each request before it is sent.
 */
export function installClashWorker(onRequest: (type: ClashWorkerRequest['type']) => void): () => void {
  const original = Object.getOwnPropertyDescriptor(globalThis, 'Worker');
  class ThreadedClashWorker {
    onmessage: ((event: MessageEvent) => void) | null = null;
    onerror: ((event: { message: string }) => void) | null = null;
    private readonly thread: NodeWorker;
    constructor(url: URL) {
      this.thread = new NodeWorker(new URL(`data:text/javascript,${encodeURIComponent(BOOT)}`), { workerData: url.href, execArgv: ['--import', 'tsx'] });
      this.thread.on('message', (data) => this.onmessage?.({ data } as MessageEvent));
      this.thread.on('error', (err) => this.onerror?.({ message: err instanceof Error ? err.message : String(err) }));
    }
    postMessage(message: ClashWorkerRequest, transfer?: Transferable[]) {
      onRequest(message.type);
      this.thread.postMessage(message, transfer as never);
    }
    terminate() { void this.thread.terminate(); }
  }
  Object.defineProperty(globalThis, 'Worker', { configurable: true, writable: true, value: ThreadedClashWorker });
  return () => {
    if (original) Object.defineProperty(globalThis, 'Worker', original);
    else Reflect.deleteProperty(globalThis, 'Worker');
  };
}
