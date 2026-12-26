/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { answerCacheRequest, type CacheWorkerReply, type CacheWorkerRequest } from '@/services/ifc-cache-sizes.worker';

/**
 * Replaces the global `Worker` with one that handles `ifc-lite-cache` worker requests in this process, until the
 * returned function restores it. `asked` gets the requested size keys (`[]` for delete requests; the answer waits for
 * what it returns); `replied` runs once the worker has finished reading IndexedDB and strictly before `onmessage`
 * delivers the reply to the page.
 */
export function installCacheSizesWorker(
  asked: (keys: string[]) => Promise<void> | void = () => {},
  replied: () => void = () => {},
): () => void {
  const original = Object.getOwnPropertyDescriptor(globalThis, 'Worker');
  class InProcessSizesWorker {
    onmessage: ((event: MessageEvent) => void) | null = null;
    onerror: ((event: ErrorEvent) => void) | null = null;
    async postMessage(request: CacheWorkerRequest) {
      let data: CacheWorkerReply;
      try {
        await asked(request.kind === 'sizes' ? request.keys : []);
        data = await answerCacheRequest(structuredClone(request));
      } finally {
        replied();
      }
      this.onmessage?.(new MessageEvent('message', { data }));
    }
    terminate() { this.onmessage = null; }
  }
  Object.defineProperty(globalThis, 'Worker', { configurable: true, value: InProcessSizesWorker });
  return () => {
    if (original) Object.defineProperty(globalThis, 'Worker', original);
    else Reflect.deleteProperty(globalThis, 'Worker');
  };
}
