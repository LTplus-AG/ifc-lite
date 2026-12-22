/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { useMemo } from 'react';
// This module belongs to the lazy SolarStudyActive chunk.
import lookup from '@photostructure/tz-lookup';
import { readModelTrueNorth } from '@ifc-lite/georef-check';
import { extractGeoreferenceCandidatesOnDemand } from '@ifc-lite/parser';
import { editedSiteLocation } from '@/lib/geo/georef-diagnosis';
import { placementFor } from '@/lib/model-placement/state';
import { rotateWorkspacePoint, ZERO_ROTATION } from '@/lib/model-placement/rotation';
import { useViewerStore } from '@/store';
import type { SolarLocation } from '@/store/slices/solarSlice';

export function validSite(latitude: number, longitude: number): boolean {
  return Number.isFinite(latitude) && Number.isFinite(longitude)
    && Math.abs(latitude) <= 90 && Math.abs(longitude) <= 180;
}

/** A geographic guess is editable. Browser zones can lag the lookup data. */
export function siteTimeZone(latitude: number, longitude: number): string | null {
  if (!validSite(latitude, longitude)) return null;
  try {
    const zone = lookup(latitude, longitude);
    new Intl.DateTimeFormat('en', { timeZone: zone });
    return zone;
  } catch (error) {
    console.warn('[Sun study] Cannot determine the site time zone', error);
    return null;
  }
}

/** Without a projected anchor, use the chosen model's site and orientation together. */
export function useSolarLocation(needed: boolean) {
  const id = useViewerStore(s => s.anchorModelIdOverride ?? s.models.keys().next().value ?? '__legacy__');
  const store = useViewerStore(s => id === '__legacy__' ? s.ifcDataStore : s.models.get(id)?.ifcDataStore);
  const view = useViewerStore(s => s.mutationViews.get(id));
  const version = useViewerStore(s => s.mutationVersion);
  const rotation = useViewerStore(s => placementFor(s.modelPlacement, id).rotation.angle);
  const manual = useViewerStore(s => s.solarManualSite);
  const site = useMemo<SolarLocation | null>(() => {
    if (!needed) return null;
    if (manual) {
      const angle = manual.north * Math.PI / 180 - rotation;
      return { ...manual, north: Math.atan2(Math.sin(angle), Math.cos(angle)) * 180 / Math.PI };
    }
    if (!store) return null;
    const edit = editedSiteLocation(store, view);
    const origin = edit === undefined ? extractGeoreferenceCandidatesOnDemand(store)?.siteLocation?.mapConversion : null;
    const latitude = edit?.latitude ?? origin?.northings;
    const longitude = edit?.longitude ?? origin?.eastings;
    if (latitude === undefined || longitude === undefined || !validSite(latitude, longitude)) return null;
    const authored = readModelTrueNorth(store);
    const direction = authored ?? { x: 0, y: 1 };
    const [x, y] = rotateWorkspacePoint([direction.x, direction.y, 0], { ...ZERO_ROTATION, angle: rotation });
    return { latitude, longitude, northAssumed: !authored, north: Math.atan2(x, y) * 180 / Math.PI };
    // Positional mutations are edited in place.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [needed, store, view, version, rotation, manual]);
  const anchor = useMemo(() => ({ id, store }), [id, store]);
  return { anchor, site };
}
