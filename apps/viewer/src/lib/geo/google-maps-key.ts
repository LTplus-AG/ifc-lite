/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The deployment's Google Maps key, or empty: then photorealistic tiles are not on offer. The key is
 * readable in the built page, as with every map key, so it must be limited to the site's own address.
 */
export const googleMapsKey = (): string => import.meta.env?.VITE_GOOGLE_MAPS_KEY?.trim() ?? '';
