/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * #14634: every caller of the #9480 check hands it the length unit of the georeference, which for a later project in
 * another unit is not the file's. The site of a later millimetre project repeats the map anchor in metres; the
 * geometry, and so `coordinateInfo.lengthUnitScale`, is in the file's metres. Each caller must then work with the
 * neutralised conversion, as it would for the same file in one unit.
 */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type { CoordinateInfo } from '@ifc-lite/geometry';
import type { MapConversion, ProjectedCRS } from '@ifc-lite/parser';
import { effectiveMapConversionForGeometry, isMapAbsoluteGeometry } from './map-absolute';
import { computeOrthogonalHeightForBaseAltitude, projectedDeltaToViewerDeltaForGeometry, viewerDeltaToProjectedDeltaForGeometry } from './cesium-placement';
import { viewerUpScaleForGeometry } from './viewer-up-scale';
import { rotatePlacementAboutPivot } from './placement-rotation';
import { resolveKmzAltitude, resolveKmzHeading } from './kmz-export';
import { spatialReferenceFromIfc } from './ifc-spatial-reference';
import { viewerPointToProjected } from './pick-to-geo';
import { buildDxfExportTransform } from '@/hooks/dxfExportGeoref';
import { computeFootprintGeoJSON, reprojectToLatLon } from './reproject';
import { computeCesiumModelOrigin } from './cesium-model-origin';
import { createCesiumBridge } from './cesium-bridge';

/** The georeference's unit (the later millimetre project) and the file's (the first, metre project). */
const GEOREF_UNIT = 0.001;
const crs: ProjectedCRS = { id: 2, name: 'EPSG:32632', mapUnit: 'METRE', mapUnitScale: 1 };
// Scale and a turned axis, so that neutralising the conversion changes every result.
const conversion: MapConversion = {
  id: 1, sourceCRS: 1, targetCRS: 2, eastings: 311988.181, northings: 5996148.565, orthogonalHeight: 12,
  xAxisAbscissa: 0.8, xAxisOrdinate: 0.6, scale: 2,
};
const [siteE, siteN] = [conversion.eastings * GEOREF_UNIT, conversion.northings * GEOREF_UNIT];
/** Above 0, so that the height of the lowest point takes part in every height below. */
const bounds = { min: { x: siteE + 30, y: 3, z: -siteN - 10 }, max: { x: siteE + 50, y: 10, z: -siteN + 10 } };
const frame: CoordinateInfo = { originShift: { x: 0, y: 0, z: 0 }, originalBounds: bounds, shiftedBounds: bounds, hasLargeCoordinates: true, lengthUnitScale: 1 };
/** The same geometry with no unit stated: no #9480 check runs. */
const unchecked: CoordinateInfo = { ...frame, lengthUnitScale: undefined };
/** The later project opened alone: the geometry's unit is the georeference's. */
const alone: CoordinateInfo = { ...frame, lengthUnitScale: GEOREF_UNIT };
/** What the #9480 check makes of `conversion` here, written out. */
const neutral: MapConversion = {
  ...conversion, eastings: conversion.eastings * (1 - GEOREF_UNIT), northings: conversion.northings * (1 - GEOREF_UNIT),
  xAxisAbscissa: 1, xAxisOrdinate: 0, scale: 1, factorX: undefined, factorY: undefined, factorZ: undefined,
};

describe('#9480 callers read the anchor in the unit of the georeference (#14634)', () => {
  it('map-absolute', () => {
    assert.deepEqual(effectiveMapConversionForGeometry(conversion, 1, frame, GEOREF_UNIT), neutral);
    assert.equal(isMapAbsoluteGeometry(conversion, 1, frame, GEOREF_UNIT), true);
  });

  it('globe placement: height, drag deltas and the up scale', () => {
    const height = (c: MapConversion, f: CoordinateInfo) =>
      computeOrthogonalHeightForBaseAltitude({ coordinateInfo: f, projectedCRS: crs, mapConversion: c, lengthUnitScale: GEOREF_UNIT, targetBaseAltitude: 500 });
    // The target height less the lowest point, 3 m above the anchor.
    assert.equal(height(conversion, frame), 497);
    assert.equal(height(conversion, frame), height(neutral, unchecked));
    assert.notEqual(height(conversion, unchecked), height(neutral, unchecked), 'the up scale takes part');
    assert.deepEqual(viewerDeltaToProjectedDeltaForGeometry(3, 4, conversion, crs, GEOREF_UNIT, frame), viewerDeltaToProjectedDeltaForGeometry(3, 4, neutral, crs, GEOREF_UNIT, unchecked));
    assert.deepEqual(projectedDeltaToViewerDeltaForGeometry(3, 4, conversion, crs, GEOREF_UNIT, frame), projectedDeltaToViewerDeltaForGeometry(3, 4, neutral, crs, GEOREF_UNIT, unchecked));
    assert.equal(viewerUpScaleForGeometry(conversion, crs, GEOREF_UNIT, frame), viewerUpScaleForGeometry(neutral, crs, GEOREF_UNIT, unchecked));
  });

  it('placement rotation is off for geometry that already carries the anchor', () => {
    assert.equal(rotatePlacementAboutPivot(conversion, 10, { x: 0, y: 0, z: 0 }, crs, GEOREF_UNIT, frame), null);
  });

  it('KMZ heading and altitude', () => {
    assert.deepEqual(resolveKmzHeading(conversion, crs, GEOREF_UNIT, frame), resolveKmzHeading(neutral, crs, GEOREF_UNIT, unchecked));
    // The height of the site placement is a thousandth of its 14 m too: the altitude takes the missing 13.986 m.
    const slipped: CoordinateInfo = { ...frame, siteOrigin: { x: siteE, y: siteN, z: 0.014 } };
    assert.ok(Math.abs(resolveKmzAltitude(conversion, crs, GEOREF_UNIT, slipped) - 25.986) < 1e-9);
    assert.equal(resolveKmzAltitude(conversion, crs, GEOREF_UNIT, { ...slipped, lengthUnitScale: undefined }), 12);
  });

  it('spatial reference and picking', () => {
    const reference = (c: MapConversion, f: CoordinateInfo) => spatialReferenceFromIfc({ mapConversion: c, projectedCRS: crs, lengthUnitScale: GEOREF_UNIT, coordinateInfo: f });
    assert.deepEqual(reference(conversion, frame), reference(neutral, unchecked));
    const pick = (c: MapConversion, f: CoordinateInfo) => viewerPointToProjected(
      { x: 1, y: 2, z: 3 }, { hasGeoreference: true, mapConversion: c, projectedCRS: crs, lengthUnitScale: GEOREF_UNIT, coordinateInfo: f }, { x: 0, y: 0, z: 0 });
    assert.deepEqual(pick(conversion, frame), pick(neutral, unchecked));
  });

  it('map pin, footprint, globe origin and bridge: as for the project alone', async () => {
    const pin = await reprojectToLatLon(conversion, crs, frame, GEOREF_UNIT);
    assert.ok(pin);
    assert.deepEqual(pin, await reprojectToLatLon(neutral, crs, unchecked, GEOREF_UNIT));
    const footprint = await computeFootprintGeoJSON(conversion, crs, frame, GEOREF_UNIT);
    assert.ok(footprint);
    assert.deepEqual(footprint, await computeFootprintGeoJSON(neutral, crs, unchecked, GEOREF_UNIT));
    const origin = await computeCesiumModelOrigin(conversion, crs, frame, GEOREF_UNIT);
    const expected = await computeCesiumModelOrigin(neutral, crs, unchecked, GEOREF_UNIT);
    assert.ok(origin && expected);
    assert.deepEqual([origin.longitude, origin.latitude], [expected.longitude, expected.latitude]);
    assert.deepEqual(origin, await computeCesiumModelOrigin(conversion, crs, alone, GEOREF_UNIT));
    const bridge = await createCesiumBridge(conversion, crs, frame, GEOREF_UNIT);
    const own = await createCesiumBridge(conversion, crs, alone, GEOREF_UNIT);
    assert.ok(bridge && own);
    assert.deepEqual([bridge.modelOrigin, bridge.rotationAngle, bridge.viewerRotation], [own.modelOrigin, own.rotationAngle, own.viewerRotation]);
    // The turned axis of the conversion is not applied to geometry that already carries the anchor.
    const turned = await createCesiumBridge(conversion, crs, unchecked, GEOREF_UNIT);
    assert.equal(bridge.rotationAngle, 0);
    assert.notEqual(turned?.rotationAngle, 0);
  });

  it('the globe mapping reads an unstated unit as the globe origin does', async () => {
    const bridge = await createCesiumBridge({ ...conversion, operation: 'rigidOperation' }, crs, alone);
    assert.ok(bridge?.geoMapping);
    const point = bridge.geoMapping.toGeodetic(siteE + 40, 3, -siteN);
    assert.ok(point);
    // The anchor taken in the wrong unit puts the two kilometres apart.
    assert.ok(Math.abs(point.latitude - bridge.modelOrigin.latitude) < 1e-4, `${point.latitude} beside ${bridge.modelOrigin.latitude}`);
  });

  it('DXF export', () => {
    const transform = (c: MapConversion, f: CoordinateInfo) => buildDxfExportTransform({
      coordinateInfo: f, sectionAxis: 'down', isCustomPlane: false, flipped: false,
      georeference: { mapConversion: c, projectedCRS: crs, lengthUnitScale: GEOREF_UNIT, coordinateInfo: f },
    })({ x: 5, y: 7 });
    assert.deepEqual(transform(conversion, frame), transform(neutral, unchecked));
  });
});
