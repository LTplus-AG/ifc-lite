/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

export function writeDebug(...args: unknown[]): void {
  if (typeof window === 'undefined' && Boolean((globalThis as { process?: { versions?: { node?: string } } }).process?.versions?.node)) {
    console.error(...args);
  } else {
    console.debug(...args);
  }
}
