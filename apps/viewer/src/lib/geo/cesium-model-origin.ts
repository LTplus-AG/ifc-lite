/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { computeGridFrame, isGeographicProj4 } from '@ifc-lite/geo/proj4';
import type { MapConversion, ProjectedCRS } from '@ifc-lite/parser';
import type { CoordinateInfo } from '@ifc-lite/geometry';
import { egm96Undulation } from '@ifc-lite/geo';
import {
  computeModelCenterInIfcMeters,
  effectiveMapConversionForGeometry,
  reprojectPointToLatLon,
  resolveProjection,
} from './reproject';
import { isMapAbsoluteGeometry } from './map-absolute';
import { combinedScaleFactor, gridCoordinateSource, type GridCoordinateSource } from './ground-scale';
import { getEffectiveAxisScales, resolveMapUnitToMetreScale } from './geo-scale';
import { shouldApplyGeoidUndulation } from './cesium-placement';
import { resolveMapAxisDirection } from './map-axis-direction';

export interface GeodesicPosition {
  longitude: number;
  latitude: number;
  height: number;
}

export interface CesiumModelOriginInfo extends GeodesicPosition {
  longitude: number;
  latitude: number;
  /** Ellipsoidal height fed to Cesium (orthometric `ifcOriginHeight` + `geoidUndulation`). */
  height: number;
  /** Raw IFC-authored altitude (orthometric): OrthogonalHeight·mapScale + origin Z. */
  ifcOriginHeight: number;
  /** Geoid undulation N added to convert orthometric → ellipsoidal (0 when not applied). */
  geoidUndulation: number;
  easting: number;
  northing: number;
  scaleX: number;
  scaleY: number;
  scaleZ: number;
  /**
   * Meridian convergence (radians) at this origin: the angle from grid north
   * to true north. Computed once here so the camera frame, the model placement
   * and the WebGPU sun all read the same value. See #1408.
   */
  gamma: number;
  /** Combined grid-to-ground scale factor k_c = k·R/(R+h) at this origin (1 for a geographic CRS). */
  combinedScaleFactor: number;
  /** Why the geometry is read as grid coordinates, or null for true-length geometry (`ground-scale.ts`). */
  gridSource: GridCoordinateSource | null;
  /**
   * Multiplier from map (grid) lengths to the ENU ground lengths Cesium draws:
   * 1/k_c for a grid-coordinate source, else exactly 1. Applied to the
   * horizontal rows of the viewer-to-ENU rotation only; heights are
   * orthometric and unaffected.
   */
  groundScale: number;
}

export async function computeCesiumModelOrigin(
  mapConversion: MapConversion,
  projectedCRS: ProjectedCRS,
  coordinateInfo?: CoordinateInfo,
  statedLengthUnitScale?: number,
  placementHeightOverride?: number,
  /**
   * When true, the authored `OrthogonalHeight` is treated as already
   * ellipsoidal and the geoid undulation N is NOT added. Default (false /
   * undefined) applies the correction — the authored altitude is orthometric
   * per the IFC spec. (#1355)
   */
  heightsAreEllipsoidal?: boolean,
): Promise<CesiumModelOriginInfo | null> {
  const lengthUnitScale = statedLengthUnitScale ?? 1;
  const projDef = await resolveProjection(projectedCRS);
  if (!projDef) return null;

  const geographic = isGeographicProj4(projDef);
  const mapScale = resolveMapUnitToMetreScale(projectedCRS.mapUnitScale, lengthUnitScale);
  // Map-absolute geometry (#2526): neutralise a conversion the geometry
  // already carries, or the offsets/rotation get applied twice.
  const mapAbsolute = !geographic && isMapAbsoluteGeometry(mapConversion, mapScale, coordinateInfo, statedLengthUnitScale);
  if (!geographic) mapConversion = effectiveMapConversionForGeometry(mapConversion, mapScale, coordinateInfo, statedLengthUnitScale);
  const axis = resolveMapAxisDirection(mapConversion.xAxisAbscissa, mapConversion.xAxisOrdinate);
  if (!axis) return null;
  const center = computeModelCenterInIfcMeters(coordinateInfo);
  const { x: scaleX, y: scaleY, z: scaleZ } = getEffectiveAxisScales(mapConversion, mapScale, lengthUnitScale);
  // Geographic XY is the center anchor in source-datum degrees. Geometry
  // remains physical ENU metres around that anchor, never angular offsets.
  const easting = geographic ? mapConversion.eastings : mapConversion.eastings * mapScale
    + axis.a * scaleX * center.ifcX - axis.b * scaleY * center.ifcY;
  const northing = geographic ? mapConversion.northings : mapConversion.northings * mapScale
    + axis.b * scaleX * center.ifcX + axis.a * scaleY * center.ifcY;
  const ifcOriginHeight = mapConversion.orthogonalHeight * mapScale + scaleZ * center.ifcZ;
  const height = placementHeightOverride ?? ifcOriginHeight;

  try {
    const point = await reprojectPointToLatLon(easting, northing, { ...projectedCRS, mapUnitScale: 1 });
    if (!point) return null;
    const { lon, lat } = point;
    // IFC OrthogonalHeight is orthometric (above the vertical datum); Cesium
    // places geometry by ellipsoidal height. Add the geoid undulation N so the
    // model isn't buried ~N below the world terrain (≈ +45 m in Czechia,
    // +49 m in Switzerland). This is the DEFAULT for every georeferenced model
    // — the authored altitude is orthometric by spec, whether or not a
    // VerticalDatum is declared (it is optional and routinely omitted). The
    // only opt-out is a file whose heights are already ellipsoidal. (#1355)
    const geoidUndulation = shouldApplyGeoidUndulation(heightsAreEllipsoidal)
      ? egm96Undulation(lat, lon)
      : 0;
    const frame = computeGridFrame(projDef, easting, northing, lat);
    const kc = geographic ? 1 : combinedScaleFactor(frame.pointScale, lat, height + geoidUndulation);
    const gridSource = geographic ? null : gridCoordinateSource(mapConversion, { x: scaleX, y: scaleY }, mapAbsolute, kc);
    return {
      longitude: lon,
      latitude: lat,
      height: height + geoidUndulation,
      ifcOriginHeight,
      geoidUndulation,
      easting,
      northing,
      scaleX,
      scaleY,
      scaleZ,
      gamma: frame.gamma,
      combinedScaleFactor: kc,
      gridSource,
      groundScale: gridSource ? 1 / kc : 1,
    };
  } catch (error) {
    console.warn('[cesium] model origin transformation failed', error);
    return null;
  }
}
