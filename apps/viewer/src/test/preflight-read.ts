/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { TestContext } from 'node:test';

/**
 * Runs `during` once, at loadFile's preflight read: the first `arrayBuffer()` of a
 * Blob that is not a File (loadFile reads the head of its source as a slice) after
 * this call. A throw from `during` fails that read, before the scene is replaced.
 */
export function onPreflightRead(t: TestContext, during: () => void): void {
  let ran = false;
  const realArrayBuffer = Blob.prototype.arrayBuffer;
  t.mock.method(Blob.prototype, 'arrayBuffer', async function (this: Blob) {
    if (!ran && !(this instanceof File)) { ran = true; during(); }
    return realArrayBuffer.call(this);
  });
}

/** Fails loadFile's next preflight read, as an unreadable source does. */
export function failPreflightRead(t: TestContext): void {
  onPreflightRead(t, () => { throw new DOMException('gone', 'NotReadableError'); });
}
