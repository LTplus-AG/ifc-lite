/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Typed dedicated-worker global scope helpers shared by viewer Web Workers
 * that are also imported directly by Node unit tests (where `self` is
 * absent or lacks worker `postMessage`).
 */

export function isDedicatedWorkerScope(): boolean {
  return (
    typeof self !== 'undefined' &&
    typeof Reflect.get(globalThis, 'window') === 'undefined' &&
    typeof Reflect.get(self, 'postMessage') === 'function'
  );
}

export function postWorkerMessage(message: unknown, transfer?: Transferable[]): void {
  const post: unknown = typeof self === 'undefined' ? undefined : Reflect.get(self, 'postMessage');
  if (typeof post !== 'function') {
    throw new Error('Dedicated worker global scope has no postMessage function');
  }
  if (transfer) {
    Reflect.apply(post, self, [message, transfer]);
  } else {
    Reflect.apply(post, self, [message]);
  }
}
