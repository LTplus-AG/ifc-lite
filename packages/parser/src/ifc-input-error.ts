/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Input validation error for IFC/STEP parsing, isolated in a leaf module so
 * callers that only check `error instanceof IfcInputError` do not pull in the
 * full parser entry barrel.
 */

export type IfcInputErrorCode = 'EMPTY_INPUT' | 'INVALID_STEP' | 'TRUNCATED_STEP' | 'MISSING_DATA' | 'INVALID_ARCHIVE';

const IFC_INPUT_ERROR = Symbol.for('ifc-lite.IfcInputError');

export class IfcInputError extends Error {
  static override [Symbol.hasInstance](value: unknown): boolean {
    return Function.prototype[Symbol.hasInstance].call(this, value)
      || (value instanceof Error && IFC_INPUT_ERROR in value);
  }

  constructor(readonly code: IfcInputErrorCode, message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = 'IfcInputError';
    Object.defineProperty(this, IFC_INPUT_ERROR, { value: true });
  }
}
