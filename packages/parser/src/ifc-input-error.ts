/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Input validation error for IFC/STEP parsing, isolated in a leaf module so
 * callers that only check `error instanceof IfcInputError` do not pull in the
 * full parser entry barrel.
 */

export type IfcInputErrorCode = 'EMPTY_INPUT' | 'INVALID_STEP' | 'TRUNCATED_STEP' | 'MISSING_DATA' | 'INVALID_ARCHIVE';

export class IfcInputError extends Error {
  constructor(readonly code: IfcInputErrorCode, message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = 'IfcInputError';
  }
}
