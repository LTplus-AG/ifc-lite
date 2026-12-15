/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { MessageEndpoint } from '@ifc-lite/load-trace';

/**
 * This worker realm's global scope as a message endpoint. The DOM typings
 * give `self` the window's `postMessage(message, targetOrigin)` signature, so
 * the worker one is established here by reading it, not by casting `self` to
 * `Worker`.
 */
export function workerEndpoint(): MessageEndpoint {
  const target: unknown = self;
  if (typeof target !== 'object' || target === null || typeof Reflect.get(target, 'postMessage') !== 'function') {
    throw new Error('Worker global scope has no postMessage endpoint');
  }
  return target as MessageEndpoint;
}

/** Post a message from this worker realm, with `self` as the receiver. */
export function postWorkerMessage(message: unknown, transfer?: Transferable[]): void {
  const endpoint = workerEndpoint();
  if (transfer) endpoint.postMessage(message, transfer);
  else endpoint.postMessage(message);
}
