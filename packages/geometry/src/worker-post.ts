/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { MessageEndpoint } from '@ifc-lite/load-trace';

const NO_ENDPOINT = 'Worker global scope has no postMessage endpoint';

/** This realm's `self`, as anything that can carry a `postMessage` method: an object or a callable shim. */
function workerScope(): object {
  const target: unknown = self;
  if (target === null || (typeof target !== 'object' && typeof target !== 'function')) throw new Error(NO_ENDPOINT);
  return target;
}

/**
 * This worker realm's global scope as a message endpoint, for code that needs
 * its identity (load-trace output accounting). The DOM typings give `self` the
 * window's `postMessage(message, targetOrigin)` signature, so the worker one is
 * established here by reading it, not by casting `self` to `Worker`.
 */
export function workerEndpoint(): MessageEndpoint {
  const target = workerScope();
  if (typeof Reflect.get(target, 'postMessage') !== 'function') throw new Error(NO_ENDPOINT);
  return target as MessageEndpoint;
}

/**
 * Post a message from `target`, a worker scope captured by the caller, with
 * `target` as the receiver. Its `postMessage` is read once and that same
 * function is called.
 */
export function postMessageFrom(target: object, message: unknown, transfer?: Transferable[]): void {
  const post: unknown = Reflect.get(target, 'postMessage');
  if (typeof post !== 'function') throw new Error(NO_ENDPOINT);
  Reflect.apply(post, target, transfer ? [message, transfer] : [message]);
}

/** Post a message from this worker realm's current `self`, with `self` as the receiver. */
export function postWorkerMessage(message: unknown, transfer?: Transferable[]): void {
  postMessageFrom(workerScope(), message, transfer);
}

/**
 * Collect unique, non-empty, full-buffer `ArrayBuffer`s owned by top-level
 * typed-array properties of `record` so worker messages transfer zero-copy.
 * Skips `SharedArrayBuffer` views, 0-byte buffers (shared empty sentinels),
 * and partial subarrays that may share a larger backing store.
 */
export function collectTransferableBuffers(record: unknown): ArrayBuffer[] {
  if (!record || typeof record !== 'object') return [];
  let seen: Set<ArrayBuffer> | undefined;
  for (const value of Object.values(record as Record<string, unknown>)) {
    if (!ArrayBuffer.isView(value) || value.byteLength === 0) continue;
    const buffer = value.buffer;
    if (!(buffer instanceof ArrayBuffer)) continue;
    if (value.byteOffset !== 0 || value.byteLength !== buffer.byteLength) continue;
    seen ??= new Set();
    seen.add(buffer);
  }
  return seen ? Array.from(seen) : [];
}
