/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** Typed worker `postMessage` helper avoiding `as unknown as Worker` casts. */

export interface TransferableWorkerScope {
  postMessage(message: unknown, transfer?: Transferable[]): void;
}

export function postWorkerMessage(message: unknown, transfer?: Transferable[]): void {
  const scope: TransferableWorkerScope = self;
  if (transfer && transfer.length > 0) scope.postMessage(message, transfer);
  else scope.postMessage(message);
}
