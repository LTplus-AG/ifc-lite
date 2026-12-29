/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */
import { extractGeoreferenceCandidatesOnDemand, type IfcDataStore } from '@ifc-lite/parser';
import type { MutablePropertyView } from '@ifc-lite/mutations';
import { editedSiteLocation } from './georef-diagnosis';

export function validSite(latitude: number, longitude: number): boolean {
  return Number.isFinite(latitude) && Number.isFinite(longitude)
    && Math.abs(latitude) <= 90 && Math.abs(longitude) <= 180;
}

/** The latitude, longitude, and elevation (metres) of a model's own IfcSite, with this session's edits; null when it has none. */
export function modelSiteLocation(
  store: IfcDataStore,
  view: MutablePropertyView | null | undefined,
): { latitude: number; longitude: number; elevation?: number } | null {
  const edit = editedSiteLocation(store, view);
  const origin = edit === undefined ? extractGeoreferenceCandidatesOnDemand(store)?.siteLocation?.mapConversion : null;
  const latitude = edit?.latitude ?? origin?.northings;
  const longitude = edit?.longitude ?? origin?.eastings;
  if (latitude === undefined || longitude === undefined || !validSite(latitude, longitude)) return null;
  const lengthScale =
    typeof store.lengthUnitScale === 'number' && Number.isFinite(store.lengthUnitScale) && store.lengthUnitScale > 0
      ? store.lengthUnitScale
      : 1;
  const rawElevation = edit ? edit.elevation : origin?.orthogonalHeight;
  const elevation =
    typeof rawElevation === 'number' && Number.isFinite(rawElevation) ? rawElevation * lengthScale : undefined;
  return elevation !== undefined ? { latitude, longitude, elevation } : { latitude, longitude };
}
