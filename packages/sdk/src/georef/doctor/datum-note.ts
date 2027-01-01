/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { CrsDatumShift } from '@ifc-lite/geo';
import { OPERATION_ACCURACY, SAMPLE_ERROR } from './datum-errors.generated.js';

export function datumNote(code: number, shift?: CrsDatumShift): string | undefined {
  if (shift === 'as-defined') return undefined;
  if (code === 2000) return 'No map position. The geographic offsets of EPSG:1447 are unsupported.';
  if (code === 9311) return 'No map position. The projection lacks its sphere radius.';
  if (!shift) return undefined;
  const reason = shift === 'helmert-approximation'
    ? 'The datum shift is approximate.' : 'There is no verified offline datum shift.';
  const error = SAMPLE_ERROR[code];
  const accuracy = OPERATION_ACCURACY[code];
  if (error) return `${reason} Positions differed from offline PROJ by up to ${error} m at the sample points.`;
  if (accuracy) return `${reason} PROJ lists an operation accuracy of ${accuracy} m. Local error may be larger.`;
  return `${reason} The map position may be off by an unknown distance.`;
}
