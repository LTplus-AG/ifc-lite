/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** Issue emitted when 3D footprint placement is suppressed because terrain ground elevation is unavailable. */
export const FOOTPRINT_GROUND_UNAVAILABLE = 'footprint-terrain-ground-unavailable';
/** Issue emitted when one or more footprint features lack a valid ground elevation sample and are omitted from 3D. */
export const FOOTPRINT_PREVIEW_UNPLACED = 'footprint-preview-unplaced';
/** Recorded inline when source-heights mode omits 0/N footprints without triggering a global model failure. */
export const FOOTPRINT_SOURCE_HEIGHTS_EMPTY = 'footprint-source-heights-empty';
/** Issue emitted when Overture lists no buildings in the requested area. */
export const OVERTURE_BUILDINGS_EMPTY = 'overture-buildings-empty';
/** Issue emitted when every Overture building in the requested area is underground and omitted. */
export const OVERTURE_BUILDINGS_UNDERGROUND_ONLY = 'overture-buildings-underground-only';
/** There is a surface model for these buildings, but it could not be read. */
export const BUILDING_HEIGHTS_NOT_MEASURED = 'building-heights-not-measured';
/** New York City's own buildings could not be used, so worldwide footprints cover the whole area. */
export const NYC_BUILDINGS_FALLBACK = 'nyc-buildings-fallback';
