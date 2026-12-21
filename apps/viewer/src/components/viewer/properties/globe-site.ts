/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { isLonLatInAreaOfUse, type EpsgAreaOfUse } from '@ifc-lite/data';
import type { CoordinateInfo } from '@ifc-lite/geometry';
import type { MapConversion, ProjectedCRS } from '@ifc-lite/parser';
import { computeModelCenterInIfcMeters, queryTerrainElevation, reprojectFromLatLon, type LatLon } from '@/lib/geo/reproject';
import { computeOrthogonalHeightForBaseAltitude, viewerDeltaToProjectedDelta } from '@/lib/geo/cesium-placement';
import type { PlacementCity } from './PlacementCities';

export interface GlobeProject {
  modelId: string;
  crs: ProjectedCRS;
  conversion: MapConversion;
  coordinateInfo?: CoordinateInfo;
  storeyElevations?: Map<number, number>;
  lengthUnitScale: number;
  area?: EpsgAreaOfUse;
  city?: PlacementCity;
}

export function insideArea({ lat, lon }: LatLon, area?: EpsgAreaOfUse) {
  return Number.isFinite(lat) && Number.isFinite(lon) && Math.abs(lat) <= 90 && Math.abs(lon) <= 180 &&
    (!area || isLonLatInAreaOfUse(area, lon, lat));
}

// The globe pin targets the footprint centre. A project's local (0,0) can be
// several kilometres away. Invert the same centre translation the globe reads.
export async function projectSite(point: LatLon, project: GlobeProject, heightAtPin?: number | null) {
  const { crs, conversion, coordinateInfo, lengthUnitScale } = project;
  if (!insideArea(point, project.area)) return null;
  const [pin, terrain] = await Promise.all([
    reprojectFromLatLon(point, crs, lengthUnitScale), heightAtPin === undefined ? queryTerrainElevation(point) : heightAtPin,
  ]);
  if (!pin) return null;
  const center = computeModelCenterInIfcMeters(coordinateInfo);
  const offset = viewerDeltaToProjectedDelta(center.ifcX, -center.ifcY, conversion, crs, lengthUnitScale);
  const draft = { ...conversion, eastings: pin.easting - offset.eastings, northings: pin.northing - offset.northings };
  draft.orthogonalHeight = computeOrthogonalHeightForBaseAltitude({
    coordinateInfo, storeyElevations: project.storeyElevations, projectedCRS: crs, mapConversion: draft, lengthUnitScale, targetBaseAltitude: terrain ?? 0,
  });
  if (![draft.eastings, draft.northings, draft.orthogonalHeight].every(Number.isFinite)) return null;
  return { point, draft, terrain };
}

export type GlobeSite = NonNullable<Awaited<ReturnType<typeof projectSite>>>;
