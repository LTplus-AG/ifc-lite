/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { createStudyHandler } from '@/workers/solar.worker';
import type { Job, Update } from '@/lib/solar-analysis/run';

/**
 * Replaces the global `Worker` with one that runs the study worker's own handler in this
 * process, until the returned function restores it. The test initialises the WASM module.
 */
export function installSolarWorker(onReply: () => void = () => {}): () => void {
  const original = Object.getOwnPropertyDescriptor(globalThis, 'Worker');
  class InProcessSolarWorker {
    onmessage: ((event: MessageEvent<Update>) => void) | null = null;
    onerror: ((event: ErrorEvent) => void) | null = null;
    private readonly receive = createStudyHandler(update => {
      this.onmessage?.(new MessageEvent('message', { data: structuredClone(update) }));
      onReply();
    }, async () => undefined as never);

    postMessage(job: Job) { void this.receive(structuredClone(job)); }
    terminate() { this.onmessage = null; }
  }
  Object.defineProperty(globalThis, 'Worker', { configurable: true, value: InProcessSolarWorker });
  return () => {
    if (original) Object.defineProperty(globalThis, 'Worker', original);
    else Reflect.deleteProperty(globalThis, 'Worker');
  };
}
