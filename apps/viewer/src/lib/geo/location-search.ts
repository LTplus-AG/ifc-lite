/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { LatLon } from './reproject.js';

export interface GeocodeResult extends LatLon {
  display_name: string;
}

const DECIMAL = /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)$/;

function degrees(value: unknown): number | null {
  if (typeof value === 'number') return value;
  if (typeof value !== 'string' || !DECIMAL.test(value.trim())) return null;
  return Number(value);
}

function pin(lat: number, lon: number, label: string): GeocodeResult | null {
  if (Math.abs(lat) <= 90 && Math.abs(lon) <= 180 && label.trim()) {
    return { lat, lon, display_name: label };
  }
  return null;
}

/** Only a complete decimal pair is local. Return null to search for a place,
 * including addresses containing commas. An out-of-range pair has no hits. */
export function coordinateSearch(query: string): GeocodeResult[] | null {
  const parts = query.split(',', 3);
  if (parts.length !== 2) return null;
  const lat = degrees(parts[0]);
  const lon = degrees(parts[1]);
  if (lat === null || lon === null) return null;
  const result = pin(lat, lon, query);
  return result ? [result] : [];
}

/** One malformed Nominatim result must not hide the other places or move the pin. */
export function placeSearchResults(data: unknown): GeocodeResult[] {
  if (!Array.isArray(data)) return [];
  const results: GeocodeResult[] = [];
  const rows: readonly unknown[] = data;
  for (const row of rows) {
    if (!row || typeof row !== 'object') continue;
    if (!('lat' in row) || !('lon' in row) || !('display_name' in row)) continue;
    if (typeof row.display_name !== 'string') continue;
    const lat = degrees(row.lat);
    const lon = degrees(row.lon);
    if (lat === null || lon === null) continue;
    const result = pin(lat, lon, row.display_name);
    if (result) results.push(result);
  }
  return results;
}
