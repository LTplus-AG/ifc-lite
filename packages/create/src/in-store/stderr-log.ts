/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

function isNodeRuntime(): boolean {
  return typeof window === 'undefined' && Boolean((globalThis as { process?: { versions?: { node?: string } } }).process?.versions?.node);
}

export function writeDebug(...args: unknown[]): void {
  if (isNodeRuntime()) console.error(...args);
  else console.debug(...args);
}

export function writeInfo(...args: unknown[]): void {
  if (isNodeRuntime()) console.error(...args);
  else console.info(...args);
}
