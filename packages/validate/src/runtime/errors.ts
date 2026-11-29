/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** A compiled rule could not be evaluated; the engine reports it as an `evaluation_error` finding. */
export class EvaluationError extends Error {
  static wrongArgumentCount(name: string, expected: number, actual: number): never {
    throw new EvaluationError(`${name} expects ${expected} arguments, received ${actual}`);
  }

  constructor(message: string) {
    super(message);
    this.name = 'EvaluationError';
  }
}
