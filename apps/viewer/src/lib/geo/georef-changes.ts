/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { extractGeoreferencingOnDemand, type IfcDataStore } from '@ifc-lite/parser';
import { getIfcLengthUnitScale, mergeMapConversion, mergeProjectedCRS, type GeorefMutationDataLike } from './effective-georef';

/** A cleared text field is an absent one. */
const stated = (value: unknown): unknown => (value === '' || value === null ? undefined : value);

function differs(edited: object | undefined, file: object | undefined): boolean {
  const values = file as Record<string, unknown> | undefined;
  return Object.entries(edited ?? {}).some(([field, value]) => stated(value) !== stated(values?.[field]));
}

/**
 * Whether the session's georeferencing edits differ from what the file says. The edits alone do not tell: undo and
 * typing the old value back both leave that value behind as an entry (#14719). The file is read as the panel shows it,
 * because that is the value undo restores: a missing coordinate of an existing conversion counts as 0. Without a data
 * store there is nothing to compare with, and every entry counts.
 */
export function changesGeoreferencing(
  dataStore: IfcDataStore | null | undefined, edits: GeorefMutationDataLike | undefined,
): boolean {
  if (!edits) return false;
  const file = dataStore ? extractGeoreferencingOnDemand(dataStore) : null;
  return differs(edits.mapConversion, mergeMapConversion(file?.mapConversion, undefined))
    || differs(edits.projectedCRS, mergeProjectedCRS(file?.projectedCRS, undefined, getIfcLengthUnitScale(dataStore)));
}
