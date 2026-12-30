/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

export class ParamWriteError extends Error {
  constructor(message: string, readonly code = 'invalid') {
    super(message);
    this.name = 'ParamWriteError';
  }
}

/** An operation that cannot be applied, by its index. None of its batch is. */
export class ParamDraftError extends Error {
  constructor(readonly index: number, message: string, readonly code?: string) {
    super(message);
    this.name = 'ParamDraftError';
  }
}
