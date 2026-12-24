/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The declared length unit of a file has an unusable conversion factor (#14664), so nobody knows how large the model
 * is. A whole file then shows its data without any geometry (#7678). A streamed model is its geometry, so the load
 * stops.
 */
export class UnusableLengthUnitError extends Error {
  override name = 'UnusableLengthUnitError';
  constructor() { super('The length unit of the IFC file has an unusable conversion factor; geometry refused'); }
}

/** Which message and code such a failure gets, or none for any other. The same file fails again, so there is no Retry. */
export function lengthUnitFailure(error: unknown) {
  return error instanceof UnusableLengthUnitError
    ? { key: 'unboundedStreaming.error.lengthUnit', code: 'unbounded_length_unit_unusable', retry: null } as const : undefined;
}
