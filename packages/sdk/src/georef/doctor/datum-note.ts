/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { CrsDatumShift } from '@ifc-lite/geo';
import { OPERATION_ACCURACY, SAMPLE_ERROR } from './datum-errors.generated.js';

export const AUTO_WRITE_MAX_DATUM_ERROR_METRES = 5;
export const DATUM_WARNING_PREFIX = 'Warning: ';

export function formatDatumWarning(note: string): string {
  return `${DATUM_WARNING_PREFIX}${note}`;
}

export function extractDatumWarning(reason: string): string | undefined {
  const index = reason.indexOf(DATUM_WARNING_PREFIX);
  return index >= 0 ? reason.slice(index) : undefined;
}

export function knownDatumErrorMetres(code: number, shift?: CrsDatumShift): number | undefined {
  const sample = SAMPLE_ERROR[code];
  const validSample = typeof sample === 'number' && Number.isFinite(sample) && sample > 0 ? sample : undefined;
  // For unmeasured `grid-unavailable` CRSs (e.g. unshifted compounds like
  // EPSG:6190, EPSG:7405, EPSG:9920), OPERATION_ACCURACY describes a shifted
  // operation that is not running; only include it when the active operation
  // has a direct sample measurement (e.g. NAD83 zero-translation EPSG:26902).
  const accuracy = shift === 'grid-unavailable' && validSample === undefined ? undefined : OPERATION_ACCURACY[code];
  const validAccuracy = typeof accuracy === 'number' && Number.isFinite(accuracy) && accuracy > 0 ? accuracy : undefined;
  if (validSample === undefined && validAccuracy === undefined) return undefined;
  return Math.max(validSample ?? 0, validAccuracy ?? 0);
}

export function datumNote(code: number, shift?: CrsDatumShift): string | undefined {
  if (shift === 'as-defined') return undefined;
  if (code === 2000 || code === 9311) return "No map position: this coordinate system isn't supported.";
  if (!shift) return undefined;
  const knownError = knownDatumErrorMetres(code, shift);
  if (knownError !== undefined) return `This position can be about ${knownError} m off. Check it before saving.`;
  return "We don't know how exact this position is. Check it before saving.";
}
