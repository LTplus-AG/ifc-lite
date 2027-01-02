/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** Ordinary Node diagnostic log: quiet unless IFC_DEBUG=true, then stderr. */
export function writeCollabLog(...args: unknown[]): void {
  if (process.env.IFC_DEBUG === 'true') console.error(...args);
}
