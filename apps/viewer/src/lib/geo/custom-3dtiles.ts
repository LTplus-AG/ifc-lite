/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Custom 3D Tiles tileset URL for the world context (issue #3607).
 *
 * Scope: consume an arbitrary user-supplied 3D Tiles tileset (e.g. Dutch 3D
 * BAG / PDOK data) as a Cesium context layer, the same role currently filled
 * by OSM tiles and Google Photorealistic 3D Tiles. Cesium's own loader
 * (`Cesium3DTileset.fromUrl`) parses both 3D Tiles 1.0 (B3DM) and 1.1 (glTF)
 * content transparently, so there is no spec-version handling here — this
 * module only validates the URL shape and words the runtime failure.
 */

import { featureRefusal } from '@/lib/feature-refusals';
import { startupRefusal } from '@/lib/startup-refusals';
import { refusalFrom, type Refusal } from '@/lib/refusal';

/** Result of validating a user-entered tileset URL. */
export type ValidateTilesetUrlResult =
  | { ok: true; url: string }
  | { ok: false; refusal: Refusal };

/**
 * Validate a user-entered 3D Tiles URL. Mirrors the checks
 * `validateCustomBasemap` applies to the XYZ basemap URL: must be a real
 * http(s) URL, and must not embed credentials that would otherwise sit in
 * this browser's localStorage in cleartext.
 */
export function validateTilesetUrl(raw: string): ValidateTilesetUrlResult {
  const url = raw.trim();
  if (!url) return { ok: false, refusal: featureRefusal('tiles.enter', { example: 'https://example.org/tileset.json' }) };

  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return { ok: false, refusal: startupRefusal('map.invalidUrl') };
  }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    return { ok: false, refusal: featureRefusal('tiles.protocol') };
  }
  if (parsed.username || parsed.password) {
    return { ok: false, refusal: featureRefusal('tiles.credentials') };
  }
  return { ok: true, url };
}

/**
 * Word a failed `Cesium3DTileset.fromUrl(...)` call for the on-screen banner.
 * Covers a 404, a CORS rejection (fetch rejects with no readable status) and
 * a URL that resolves but is not a tileset (a JSON-parse or schema error from
 * Cesium's loader) — all surface here as one visible, actionable message
 * rather than a silent empty globe.
 */
export function tilesetLoadErrorMessage(err: unknown): Refusal {
  return featureRefusal('tiles.loadFailed', { reason: refusalFrom(err) });
}
