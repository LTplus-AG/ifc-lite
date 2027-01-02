/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** Nothing usable came out. `code` is for programs, `message` for people. */
export class IfcError extends Error {
  readonly code: 'not-found' | 'wrong-file' | 'damaged' | 'no-unit' | 'nothing-to-show' | 'unknown-name' | 'bad-change'
    | 'too-large' | 'not-possible' | 'no-graphics' | 'no-engine' | 'closed';
  constructor(code: IfcError['code'], message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = 'IfcError';
    this.code = code;
  }
}

/** A call that is agreed but not built yet. Never public, and never turned into an empty result. */
export class NotBuiltError extends Error {
  constructor(readonly call: string) {
    super(`${call} isn't built yet.`);
    this.name = 'NotBuiltError';
  }
}

export function notBuilt(call: string): never {
  throw new NotBuiltError(call);
}
