/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { CoordinateInfo, Vec3 } from '@ifc-lite/geometry';
import type { MapConversion, ProjectedCRS } from '@ifc-lite/parser';
import { getMapUnitScale, viewerDeltaToProjectedDelta } from './cesium-placement';
import { totalYupOffset } from './coordinate-frame';
import { effectiveMapConversionForGeometry, viewerFrameCenter } from './map-absolute';

export type PlacementRotationPivot =
  | { kind: 'center' | 'origin' }
  | { kind: 'point'; world: Vec3 };

/** Store picked pivots in unshifted model metres (Y-up), so an RTC rebase does
 * not change the point. The IFC origin is zero in this frame. */
export function placementPivotWorld(
  pivot: PlacementRotationPivot | undefined, info: CoordinateInfo | undefined,
): Vec3 {
  if (pivot?.kind === 'origin') return { x: 0, y: 0, z: 0 };
  if (pivot?.kind === 'point') return pivot.world;
  return viewerPointToPlacementWorld(viewerFrameCenter(info), info);
}

export function viewerPointToPlacementWorld(point: Vec3, info: CoordinateInfo | undefined): Vec3 {
  const offset = totalYupOffset(info);
  return { x: point.x + offset.x, y: point.y + offset.y, z: point.z + offset.z };
}

export function placementWorldToViewerPoint(point: Vec3, info: CoordinateInfo | undefined): Vec3 {
  const offset = totalYupOffset(info);
  return { x: point.x - offset.x, y: point.y - offset.y, z: point.z - offset.z };
}

export interface PlacementTransform {
  eastings: number;
  northings: number;
  orthogonalHeight: number;
  xAxisAbscissa: number;
  xAxisOrdinate: number;
}

export function placementDraftConversion(base: MapConversion, draft: PlacementTransform): MapConversion {
  const { eastings, northings, orthogonalHeight, xAxisAbscissa, xAxisOrdinate } = draft;
  return { ...base, eastings, northings, orthogonalHeight, xAxisAbscissa, xAxisOrdinate };
}

/** Keep T + A·pivot constant under a new MapConversion axis. Use the same
 * scaled Y-up to map-units linear part as the renderer, and leave height
 * untouched. The baseline is frozen for the duration of a pointer drag. */
export function rotatePlacementAboutPivot(
  start: MapConversion, angleDegrees: number, pivotWorld: Vec3,
  crs: Pick<ProjectedCRS, 'mapUnitScale'> | undefined, lengthUnitScale: number,
  info?: CoordinateInfo,
): Pick<PlacementTransform, 'eastings' | 'northings' | 'xAxisAbscissa' | 'xAxisOrdinate'> | null {
  if (!Number.isFinite(angleDegrees)) return null;
  const mapScale = getMapUnitScale(crs, lengthUnitScale);
  if (effectiveMapConversionForGeometry(start, mapScale, info) !== start) return null;
  const degrees = angleDegrees % 360;
  const radians = degrees * Math.PI / 180;
  const axis = {
    xAxisAbscissa: Math.abs(degrees % 180) === 90 ? 0 : Math.cos(radians),
    xAxisOrdinate: degrees % 180 === 0 ? 0 : Math.sin(radians),
  };
  const before = viewerDeltaToProjectedDelta(pivotWorld.x, pivotWorld.z, start, crs, lengthUnitScale);
  const after = viewerDeltaToProjectedDelta(pivotWorld.x, pivotWorld.z, { ...start, ...axis }, crs, lengthUnitScale);
  const eastings = start.eastings + (before.eastings - after.eastings);
  const northings = start.northings + (before.northings - after.northings);
  const next = { ...start, ...axis, eastings, northings };
  if (!Number.isFinite(eastings) || !Number.isFinite(northings)
    || effectiveMapConversionForGeometry(next, mapScale, info) !== next) return null;
  return { ...axis, eastings, northings };
}
