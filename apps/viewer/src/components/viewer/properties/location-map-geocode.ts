/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { coordinateSearch, placeSearchResults, type GeocodeResult } from '@/lib/geo/location-search.js';

export type { GeocodeResult };

const NOMINATIM_SEARCH = 'https://nominatim.openstreetmap.org/search';

/** The open globe and Location map can place exact coordinates without a geocoder. */
export async function geocodeSearch(query: string): Promise<GeocodeResult[]> {
  const text = query.trim();
  if (!text) return [];
  const coordinates = coordinateSearch(text);
  if (coordinates !== null) return coordinates;

  try {
    const q = encodeURIComponent(text);
    const resp = await fetch(
      `${NOMINATIM_SEARCH}?format=json&limit=5&q=${q}`,
      { headers: { 'Accept-Language': 'en' } },
    );
    if (!resp.ok) return [];
    return placeSearchResults(await resp.json());
  } catch {
    // swallow-ok: keep manual placement available when the geocoder is offline or returns invalid JSON.
    return [];
  }
}
