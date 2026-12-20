/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Typed dedicated-worker message scope adapter backed by `workerScope.ts`.
 * Lets worker entrypoints and reusable scope installers attach
 * `onmessage` / `onmessageerror` and post messages without casting
 * `self as unknown as Worker`.
 */

import { isDedicatedWorkerScope, postWorkerMessage } from './workerScope.js';

export interface DedicatedWorkerMessageScope<TInbound = unknown> {
  onmessage: ((event: MessageEvent<TInbound>) => void) | null;
  onmessageerror: ((event: MessageEvent) => void) | null;
  postMessage(message: unknown, transfer?: Transferable[]): void;
}

export function dedicatedWorkerScope<TInbound = unknown>(): DedicatedWorkerMessageScope<TInbound> {
  let onmessageHandler: ((event: MessageEvent<TInbound>) => void) | null = null;
  let onmessageerrorHandler: ((event: MessageEvent) => void) | null = null;
  return {
    get onmessage() {
      return onmessageHandler;
    },
    set onmessage(handler) {
      if (!isDedicatedWorkerScope()) return;
      onmessageHandler = handler;
      Reflect.set(self, 'onmessage', handler);
    },
    get onmessageerror() {
      return onmessageerrorHandler;
    },
    set onmessageerror(handler) {
      if (!isDedicatedWorkerScope()) return;
      onmessageerrorHandler = handler;
      Reflect.set(self, 'onmessageerror', handler);
    },
    postMessage(message: unknown, transfer?: Transferable[]) {
      postWorkerMessage(message, transfer);
    },
  };
}
