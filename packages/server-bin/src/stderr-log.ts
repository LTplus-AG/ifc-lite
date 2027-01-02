/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** Ordinary binary download/install status: quiet in Node unless IFC_DEBUG=true, then stderr. */
export function writeServerBinLog(...args: unknown[]): void {
  if (process.env.IFC_DEBUG === 'true') console.error(...args);
}

/** Progress text for `runBinary()` downloads: quiet unless IFC_DEBUG=true, then stderr. */
export function writeServerBinProgress(chunk: string): void {
  if (process.env.IFC_DEBUG === 'true') process.stderr.write(chunk);
}
