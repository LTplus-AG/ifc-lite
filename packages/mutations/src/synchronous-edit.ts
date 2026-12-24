/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** Refuse the result of an asynchronous edit: a draft is published before such an edit has finished. */
export function assertSynchronousEdit(result: unknown): void {
  if (result === null || (typeof result !== 'object' && typeof result !== 'function')
    || !('then' in result) || typeof result.then !== 'function') return;
  void Promise.resolve(result).catch(error => console.error('Discarded asynchronous overlay transaction failed', error));
  throw new TypeError('Overlay transactions must be synchronous; prepare asynchronous work before editing');
}
