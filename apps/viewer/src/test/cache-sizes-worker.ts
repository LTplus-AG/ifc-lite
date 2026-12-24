/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { answerSizes } from '@/services/ifc-cache-sizes.worker';

/**
 * Replaces the global `Worker` with one that reads the sizes of the cached models in this process, until the returned
 * function restores it. `asked` gets the keys of each run; the answer waits for what it returns.
 */
export function installCacheSizesWorker(asked: (keys: string[]) => Promise<void> | void = () => {}): () => void {
  const original = Object.getOwnPropertyDescriptor(globalThis, 'Worker');
  class InProcessSizesWorker {
    onmessage: ((event: MessageEvent) => void) | null = null;
    onerror: ((event: ErrorEvent) => void) | null = null;
    async postMessage(keys: string[]) {
      await asked(keys);
      const data = await answerSizes(structuredClone(keys));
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
