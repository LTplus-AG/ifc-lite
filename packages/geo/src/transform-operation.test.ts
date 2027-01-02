/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import assert from 'node:assert/strict';
import { it } from 'node:test';
import * as geo from './index.js';
import type { TransformFrame } from './operation-types.js';
const { createCrsEngine, resolveTransformOperation } = geo;
import CONTROLS from './__fixtures__/operation-controls.json' with { type: 'json' };

const frame = (epsg: number, datum: string | null = 'EPSG:5709'): TransformFrame => ({
  crs: { epsg }, vertical: { datum, unitToMetres: 1 },
});

// #13091 W03 Stage A: native PROJ outputs are independent of this backend.
for (const control of CONTROLS.controls) {
  it(`${control.region}: independent PROJ horizontal control, Z retained (#13091)`, async (t) => {
    const resolved = await resolveTransformOperation({
      source: frame(control.source), target: frame(4326), requestedToleranceMetres: control.sampleToleranceMetres,
      accuracyPolicy: 'allow-unestablished',
    });
    assert.equal(resolved.kind, 'supported');
    if (resolved.kind !== 'supported') return;
    if (control.source === 2263) {
      assert.equal(resolved.operation.provenance.datumShifts[0], 'helmert-approximation');
    }
    const [a, b, z] = control.coordinate;
    const result = resolved.transform([a, b, z]);
    assert.ok(result);
    const error = Math.hypot((result[0] - control.expected[0]) * 111320 * Math.cos(control.expected[1] * Math.PI / 180),
      (result[1] - control.expected[1]) * 111320);
    t.diagnostic(`native PROJ sample residual: ${error.toFixed(9)} metres`);
    assert.ok(error < control.sampleToleranceMetres, `${error} m`);
    assert.equal(result[2], control.expected[2]);
    assert.equal(resolved.operation.accuracy.conversionMetres, null);
    assert.equal(resolved.operation.accuracy.toleranceStatus, 'unestablished');
    assert.equal(resolved.operation.trustedForAnalysis, false);
  });
}

it('Dutch compound normalization is an offline identity, without the missing datum grid (#13091)', async (t) => {
  const fetch = t.mock.method(globalThis, 'fetch', async () => { throw new Error('network forbidden'); });
  const resolved = await resolveTransformOperation({
    source: { crs: { epsg: 7415 } }, target: frame(28992), requestedToleranceMetres: 0,
  });
  assert.equal(resolved.kind, 'supported');
  if (resolved.kind !== 'supported') return;
  const [x, y, z] = CONTROLS.compoundControl.coordinate;
  assert.deepEqual(resolved.transform([x, y, z]), CONTROLS.compoundControl.expected);
  assert.equal(resolved.operation.source.horizontalCrsId, 'EPSG:28992');
  assert.equal(resolved.operation.source.verticalCrsId, 'EPSG:5709');
  assert.equal(resolved.operation.source.nativeUnitToMetres, 1);
  assert.equal(resolved.operation.accuracy.conversionMetres, 0);
  assert.equal(resolved.operation.provenance.method, 'same-crs-normalization');
  assert.equal(fetch.mock.callCount(), 0);
});

it('keeps axis-swapped results independent when a caller reuses a coordinate tuple (#13918)', async () => {
  const op = await resolveTransformOperation({
    source: frame(4326), target: { ...frame(4326), axisOrder: 'north-east' }, requestedToleranceMetres: 0,
  });
  assert.ok(op.kind === 'supported');
  const point: [number, number, number] = [8, 47, -0];
  const first = op.transform(point);
  point[0] = 9;
  point[1] = 48;
  point[2] = 125;
  assert.deepEqual(op.transform(point), [48, 9, 125]);
  assert.deepEqual(first, [47, 8, -0]);
  assert.equal(op.transform([NaN, 48]), null);
  assert.equal(op.transform([9, Infinity]), null);
  assert.equal(op.transform([9, 48, NaN]), null);
  assert.deepEqual(op.transform([9, 48]), [48, 9]);
});

it('normalizes source and target axes and US survey feet independently of vertical units (#13091)', async () => {
  const resolved = await resolveTransformOperation({
    source: { ...frame(2263), axisOrder: 'north-east' },
    target: { ...frame(2263), horizontalUnit: 'metre' }, requestedToleranceMetres: 0,
  });
  assert.equal(resolved.kind, 'supported');
  if (resolved.kind !== 'supported') return;
  const output = resolved.transform([200000, 1000000, 120]);
  assert.ok(output);
  assert.ok(Math.abs(output[0] - 304800.609601219185) < 1e-8);
  assert.ok(Math.abs(output[1] - 60960.121920243837) < 1e-8);
  assert.equal(output[2], 120);
  const reverse = await resolveTransformOperation({
    source: { ...frame(2263), horizontalUnit: 'metre' },
    target: { ...frame(2263), axisOrder: 'north-east' }, requestedToleranceMetres: 0,
  });
  assert.equal(reverse.kind, 'supported');
  if (reverse.kind !== 'supported') return;
  const roundtrip = reverse.transform(output);
  assert.ok(roundtrip);
  assert.ok(Math.abs(roundtrip[0] - 200000) < 1e-8);
  assert.ok(Math.abs(roundtrip[1] - 1000000) < 1e-8);
});

it('strict unknown/mismatched heights fail independently of successful XY; preview preserves provenance (#13091)', async () => {
  for (const [datum, reason] of [[null, 'vertical-unknown'], ['EPSG:5728', 'vertical-mismatch']] as const) {
    const request = { source: frame(2056, datum), target: frame(2056), requestedToleranceMetres: 0 };
    assert.deepEqual(await resolveTransformOperation(request), { kind: 'refused', reason });
    const preview = await resolveTransformOperation({ ...request, verticalPolicy: 'context-preview-unconverted' });
    assert.equal(preview.kind, 'supported');
    if (preview.kind !== 'supported') continue;
    assert.deepEqual(preview.transform([2600000, 1200000, 500]), [2600000, 1200000, 500]);
    assert.equal(preview.operation.source.verticalCrsId, datum);
    assert.deepEqual(preview.operation.outputHeightReference, { datum, unitToMetres: 1 });
    assert.equal(preview.operation.verticalStatus, 'assumed-unconverted');
    assert.equal(preview.operation.trustedForAnalysis, false);
    assert.deepEqual(JSON.parse(JSON.stringify(preview.operation)), preview.operation, 'snapshot metadata retains assumptions');
  }
  assert.deepEqual(await resolveTransformOperation({
    source: frame(2056), target: { ...frame(2056), vertical: { datum: 'EPSG:5709', unitToMetres: 1200 / 3937 } },
    requestedToleranceMetres: 0,
  }), { kind: 'refused', reason: 'vertical-unit-mismatch' });
});

it('reports missing grids, unknown conversion accuracy, unsupported CRS/epochs/compounds explicitly (#13091)', async () => {
  assert.deepEqual(await resolveTransformOperation({
    source: frame(28992), target: frame(4326), requestedToleranceMetres: 0.1,
  }), { kind: 'refused', reason: 'required-grid-unavailable' });
  assert.deepEqual(await resolveTransformOperation({
    source: frame(27700), target: frame(4326), requestedToleranceMetres: 0.1,
  }), { kind: 'refused', reason: 'required-grid-unavailable' });
  assert.deepEqual(await resolveTransformOperation({
    source: frame(2056), target: frame(4326), requestedToleranceMetres: 0.1,
  }), { kind: 'refused', reason: 'accuracy-unestablished' });
  assert.deepEqual(await resolveTransformOperation({
    source: frame(99999999), target: frame(4326), requestedToleranceMetres: 1,
  }), { kind: 'refused', reason: 'unsupported-crs' });
  assert.deepEqual(await resolveTransformOperation({
    source: { ...frame(2056), coordinateEpoch: 2020 }, target: frame(2056), requestedToleranceMetres: 1,
  }), { kind: 'refused', reason: 'unsupported-epoch' });
  assert.deepEqual(await resolveTransformOperation({
    source: frame(5834), target: frame(4326), requestedToleranceMetres: 1,
  }), { kind: 'refused', reason: 'unsupported-compound' });
});

it('has stable serializable identity across engines and refuses invalid coordinates/requests (#13091)', async () => {
  const request = { source: frame(2056), target: frame(2056), requestedToleranceMetres: 0 };
  const a = await resolveTransformOperation(request, createCrsEngine());
  const b = await resolveTransformOperation(request, createCrsEngine());
  assert.equal(a.kind, 'supported');
  assert.equal(b.kind, 'supported');
  if (a.kind !== 'supported' || b.kind !== 'supported') return;
  assert.equal(a.operation.id, b.operation.id);
  assert.equal(a.transform([NaN, 0]), null);
  assert.equal(a.transform([0, 0, Infinity]), null);
  assert.deepEqual(await resolveTransformOperation({ ...request, requestedToleranceMetres: NaN }), { kind: 'refused', reason: 'invalid-request' });
});

it('normalizes OGC URI and URN compounds and enforces declared area (#13091)', async () => {
  for (const name of ['https://www.opengis.net/def/crs/EPSG/0/7415', 'urn:ogc:def:crs:EPSG::7415']) {
    const resolved = await resolveTransformOperation({
      source: { crs: { name } }, target: frame(28992), requestedToleranceMetres: 0,
    });
    assert.equal(resolved.kind, 'supported');
    if (resolved.kind !== 'supported') continue;
    assert.equal(resolved.operation.source.horizontalCrsId, 'EPSG:28992');
    assert.equal(resolved.operation.source.verticalCrsId, 'EPSG:5709');
    assert.deepEqual(resolved.transform([121687, 487326, 12.75]), [121687, 487326, 12.75]);
    assert.equal(resolved.transform([1e9, 1e9, 12]), null);
  }
});

it('splits WKT compound metadata, preserving declared axes and refusing vertical conflicts (#13091)', async () => {
  const wkt = 'COMPOUNDCRS["RD + NAP",PROJCRS["RD New",CS[Cartesian,2],AXIS["N",north],AXIS["E",east],'
    + 'LENGTHUNIT["metre",1],ID["EPSG",28992]],VERTCRS["NAP height",VDATUM["Normaal Amsterdams Peil"],'
    + 'CS[vertical,1],AXIS["height",up],LENGTHUNIT["metre",1],ID["EPSG",5709]],BBOX[50.75,3.2,53.7,7.22]]';
  const source = { crs: { wkt } };
  const resolved = await resolveTransformOperation({ source, target: frame(28992), requestedToleranceMetres: 0 });
  assert.equal(resolved.kind, 'supported');
  if (resolved.kind !== 'supported') return;
  assert.equal(resolved.operation.source.axisOrder, 'north-east');
  assert.deepEqual(resolved.transform([487326, 121687, 12.75]), [121687, 487326, 12.75]);
  assert.deepEqual(await resolveTransformOperation({
    source: { ...source, vertical: { datum: 'EPSG:5728', unitToMetres: 1 } },
    target: frame(28992), requestedToleranceMetres: 0,
  }), { kind: 'refused', reason: 'vertical-declaration-conflict' });
});

it('gates required-grid refusals on unmerged placement datumShift while keeping merged provenance (#16114)', async () => {
  const nad83 = await resolveTransformOperation({
    source: frame(26918), target: frame(4326), requestedToleranceMetres: 2,
    accuracyPolicy: 'allow-unestablished',
  });
  assert.equal(nad83.kind, 'supported');
  if (nad83.kind !== 'supported') return;
  assert.equal(nad83.operation.provenance.datumShifts[0], 'helmert-approximation');
  assert.equal(nad83.operation.provenance.datumShifts[1], 'as-defined');
  const nyc = nad83.transform([583_960, 4_507_523, 15]);
  assert.ok(nyc);
  assert.ok(Math.abs(nyc[0] - -74.006) < 0.01 && Math.abs(nyc[1] - 40.713) < 0.01);
  assert.equal(nyc[2], 15);

  for (const gridCrs of [28992, 27700]) {
    assert.deepEqual(await resolveTransformOperation({
      source: frame(gridCrs), target: frame(4326), requestedToleranceMetres: 2,
      accuracyPolicy: 'allow-unestablished',
    }), { kind: 'refused', reason: 'required-grid-unavailable' });
  }
});

it('refuses quoted-comma west axes and uninterpretable intercardinal WKT axes while accepting quoted-comma east/north axes (#16114)', async () => {
  const nad83Wkt = (axesClause: string) =>
    'PROJCRS["NAD83 / UTM zone 18N",BASEGEOGCRS["NAD83",DATUM["North American Datum 1983",'
    + 'ELLIPSOID["GRS 1980",6378137,298.257222101]]],CONVERSION["UTM zone 18N",METHOD["Transverse Mercator"],'
    + 'PARAMETER["Latitude of natural origin",0],PARAMETER["Longitude of natural origin",-75],'
    + 'PARAMETER["Scale factor at natural origin",0.9996],PARAMETER["False easting",500000],PARAMETER["False northing",0]],'
    + `CS[Cartesian,2],${axesClause},LENGTHUNIT["metre",1],ID["EPSG",26918]]`;

  for (const badAxes of [
    'AXIS["Westing, local (W)",west],AXIS["N",north]',
    'AXIS["NE",northEast],AXIS["NW",northWest]',
  ]) {
    assert.deepEqual(await resolveTransformOperation({
      source: { crs: { epsg: 26918, wkt: nad83Wkt(badAxes) } },
      target: { crs: { epsg: 4326 } },
      requestedToleranceMetres: 2,
      accuracyPolicy: 'allow-unestablished',
      verticalPolicy: 'context-preview-unconverted',
    }), { kind: 'refused', reason: 'unsupported-axis' });
  }

  const good = await resolveTransformOperation({
    source: { crs: { epsg: 26918, wkt: nad83Wkt('AXIS["Easting, local (E)",east],AXIS["Northing, local (N)",north]') } },
    target: { crs: { epsg: 4326 } },
    requestedToleranceMetres: 2,
    accuracyPolicy: 'allow-unestablished',
    verticalPolicy: 'context-preview-unconverted',
  });
  assert.equal(good.kind, 'supported');
  if (good.kind === 'supported') {
    assert.equal(good.operation.source.axisOrder, 'east-north');
  }
});

it('refuses partial compound unsupported axes (WKT1/WKT2) and parenthesis-delimited WKT1 west axes while preserving valid partial compounds (#16114)', async () => {
  const projWkt2 = (axesClause: string) =>
    'PROJCRS["NAD83 / UTM zone 18N",BASEGEOGCRS["NAD83",DATUM["North American Datum 1983",'
    + 'ELLIPSOID["GRS 1980",6378137,298.257222101]]],CONVERSION["UTM zone 18N",METHOD["Transverse Mercator"],'
    + 'PARAMETER["Latitude of natural origin",0],PARAMETER["Longitude of natural origin",-75],'
    + 'PARAMETER["Scale factor at natural origin",0.9996],PARAMETER["False easting",500000],PARAMETER["False northing",0]],'
    + `CS[Cartesian,2],${axesClause ? `${axesClause},` : ''}LENGTHUNIT["metre",1],ID["EPSG",26918]]`;
  const projWkt1 = (axesClause: string, parens = false) => {
    const body = '"NAD83 / UTM zone 18N",GEOGCS["NAD83",DATUM["North_American_Datum_1983",'
      + 'SPHEROID["GRS 1980",6378137,298.257222101]],PRIMEM["Greenwich",0],UNIT["degree",0.0174532925199433]],'
      + 'PROJECTION["Transverse_Mercator"],PARAMETER["latitude_of_origin",0],PARAMETER["central_meridian",-75],'
      + 'PARAMETER["scale_factor",0.9996],PARAMETER["false_easting",500000],PARAMETER["false_northing",0],'
      + `UNIT["metre",1],${axesClause ? `${axesClause},` : ''}AUTHORITY["EPSG","26918"]`;
    const raw = `PROJCS[${body}]`;
    return parens ? raw.replace(/\[/g, '(').replace(/\]/g, ')') : raw;
  };
  const run = (wkt: string) => resolveTransformOperation({
    source: { crs: { epsg: 26918, wkt } },
    target: { crs: { epsg: 4326 } },
    requestedToleranceMetres: 2,
    accuracyPolicy: 'allow-unestablished',
    verticalPolicy: 'context-preview-unconverted',
  });

  // Refused: WKT2 & WKT1 partial compounds with west/north or vertical down, plus parenthesis-delimited WKT1 west/north.
  for (const wkt of [
    `COMPOUNDCRS["c",${projWkt2('AXIS["W",west],AXIS["N",north]')},VERTCRS["NAVD88",VDATUM["NAVD88"],CS[vertical,1],LENGTHUNIT["metre",1],ID["EPSG",5703]]]`,
    `COMPD_CS["c",${projWkt1('AXIS["W",WEST],AXIS["N",NORTH]')},VERT_CS["NAVD88",VERT_DATUM["NAVD88",2005],UNIT["metre",1],AUTHORITY["EPSG","5703"]]]`,
    `COMPOUNDCRS["c",${projWkt2('')},VERTCRS["Depth",VDATUM["NAVD88"],CS[vertical,1],AXIS["D",down],LENGTHUNIT["metre",1],ID["EPSG",5703]]]`,
    `COMPD_CS["c",${projWkt1('')},VERT_CS["Depth",VERT_DATUM["NAVD88",2005],UNIT["metre",1],AXIS["D",DOWN],AUTHORITY["EPSG","5703"]]]`,
    projWkt1('AXIS["W",WEST],AXIS["N",NORTH]', true),
  ]) {
    assert.deepEqual(await run(wkt), { kind: 'refused', reason: 'unsupported-axis' });
  }

  // Accepted: parenthesis-delimited WKT1 east/north, compound north/east without vertical AXIS (preserves north-east!),
  // compound east/north without vertical AXIS, and compound without horizontal AXIS + vertical up.
  const parenGood = await run(projWkt1('AXIS["E",EAST],AXIS["N",NORTH]', true));
  assert.equal(parenGood.kind, 'supported');
  if (parenGood.kind === 'supported') assert.equal(parenGood.operation.source.axisOrder, 'east-north');

  const partialNorthEast = await run(
    `COMPOUNDCRS["c",${projWkt2('AXIS["N",north],AXIS["E",east]')},VERTCRS["NAVD88",VDATUM["NAVD88"],CS[vertical,1],LENGTHUNIT["metre",1],ID["EPSG",5703]]]`,
  );
  assert.equal(partialNorthEast.kind, 'supported');
  if (partialNorthEast.kind === 'supported') assert.equal(partialNorthEast.operation.source.axisOrder, 'north-east');

  const partialEastNorth = await run(
    `COMPOUNDCRS["c",${projWkt2('AXIS["E",east],AXIS["N",north]')},VERTCRS["NAVD88",VDATUM["NAVD88"],CS[vertical,1],LENGTHUNIT["metre",1],ID["EPSG",5703]]]`,
  );
  assert.equal(partialEastNorth.kind, 'supported');
  if (partialEastNorth.kind === 'supported') assert.equal(partialEastNorth.operation.source.axisOrder, 'east-north');

  const partialVertUp = await run(
    `COMPOUNDCRS["c",${projWkt2('')},VERTCRS["NAVD88",VDATUM["NAVD88"],CS[vertical,1],AXIS["H",up],LENGTHUNIT["metre",1],ID["EPSG",5703]]]`,
  );
  assert.equal(partialVertUp.kind, 'supported');
  if (partialVertUp.kind === 'supported') assert.equal(partialVertUp.operation.source.axisOrder, 'east-north');

  // B8: WKT2 VERTICALCRS / PROJECTEDCRS long-form synonyms (with and without horizontal AXIS),
  // BOUNDCRS-wrapped vertical CRS (VERTCRS and VERTICALCRS), and parenthesized COMPD_CS(..., VERT_CS(..., AXIS("Depth",DOWN))).
  const boundVert = (vertKeyword: 'VERTCRS' | 'VERTICALCRS') =>
    `BOUNDCRS[SOURCECRS[${vertKeyword}["Depth",VDATUM["NAVD88"],CS[vertical,1],AXIS["Depth",down],LENGTHUNIT["metre",1],ID["EPSG",5703]]],`
    + 'TARGETCRS[VERTCRS["Ellipsoidal",VDATUM["WGS 84"],CS[vertical,1],AXIS["h",up],LENGTHUNIT["metre",1]]],'
    + 'ABRIDGEDTRANSFORMATION["Offset",METHOD["Vertical Offset"],PARAMETER["Vertical Offset",0,LENGTHUNIT["metre",1]]]]';
  for (const wkt of [
    `COMPOUNDCRS["c",${projWkt2('AXIS["E",east],AXIS["N",north]')},VERTICALCRS["Depth",VDATUM["NAVD88"],CS[vertical,1],AXIS["Depth",down],LENGTHUNIT["metre",1],ID["EPSG",5703]]]`,
    `COMPOUNDCRS["c",${projWkt2('AXIS["E",east],AXIS["N",north]').replace(/^PROJCRS/, 'PROJECTEDCRS')},VERTICALCRS["Depth",VDATUM["NAVD88"],CS[vertical,1],AXIS["Depth",down],LENGTHUNIT["metre",1],ID["EPSG",5703]]]`,
    `COMPOUNDCRS["c",${projWkt2('')},VERTICALCRS["Depth",VDATUM["NAVD88"],CS[vertical,1],AXIS["Depth",down],LENGTHUNIT["metre",1],ID["EPSG",5703]]]`,
    `COMPOUNDCRS["c",${projWkt2('AXIS["E",east],AXIS["N",north]')},${boundVert('VERTCRS')}]`,
    `COMPOUNDCRS["c",${projWkt2('AXIS["E",east],AXIS["N",north]')},${boundVert('VERTICALCRS')}]`,
    `COMPD_CS("c",${projWkt1('AXIS["E",EAST],AXIS["N",NORTH]', true)},VERT_CS("Depth",VERT_DATUM("NAVD88",2005),UNIT("metre",1),AXIS("Depth",DOWN),AUTHORITY("EPSG","5703")))`,
  ]) {
    assert.deepEqual(await run(wkt), { kind: 'refused', reason: 'unsupported-axis' });
  }

  // B8 positive control: VERTICALCRS / PROJECTEDCRS with upward gravity-related height axis is supported.
  const longVertUp = await run(
    `COMPOUNDCRS["c",${projWkt2('AXIS["E",east],AXIS["N",north]').replace(/^PROJCRS/, 'PROJECTEDCRS')},VERTICALCRS["NAVD88",VDATUM["NAVD88"],CS[vertical,1],AXIS["Gravity-related height",up],LENGTHUNIT["metre",1],ID["EPSG",5703]]]`,
  );
  assert.equal(longVertUp.kind, 'supported');
  if (longVertUp.kind === 'supported') assert.equal(longVertUp.operation.source.axisOrder, 'east-north');

  // B9/B10: parenthesized WKT1 preserves explicit TOWGS84(...) identically to bracketed TOWGS84[...],
  // and unsupported axes are still refused when datumShift is as-defined (TOWGS84 or horizontal BOUNDCRS).
  const bracketTowgs = 'PROJCS["NAD83 / UTM zone 18N",GEOGCS["NAD83",DATUM["North_American_Datum_1983",'
    + 'SPHEROID["GRS 1980",6378137,298.257222101],TOWGS84[100,100,100,0,0,0,0]],PRIMEM["Greenwich",0],'
    + 'UNIT["degree",0.0174532925199433]],PROJECTION["Transverse_Mercator"],PARAMETER["latitude_of_origin",0],'
    + 'PARAMETER["central_meridian",-75],PARAMETER["scale_factor",0.9996],PARAMETER["false_easting",500000],'
    + 'PARAMETER["false_northing",0],UNIT["metre",1],AXIS["E",EAST],AXIS["N",NORTH],AUTHORITY["EPSG","26918"]]';
  const parenTowgs = bracketTowgs.replace(/\[/g, '(').replace(/\]/g, ')');
  const [crsBracket, crsParen] = await Promise.all([
    geo.resolveCrs({ wkt: bracketTowgs }),
    geo.resolveCrs({ wkt: parenTowgs }),
  ]);
  assert.ok(crsBracket && crsParen);
  assert.equal(crsBracket.datumShift, 'as-defined');
  assert.equal(crsParen.datumShift, 'as-defined');
  const ptBracket = crsBracket.toWgs84([583_960, 4_507_380]);
  const ptParen = crsParen.toWgs84([583_960, 4_507_380]);
  assert.deepEqual(ptParen, ptBracket);
  assert.ok(ptParen && Math.abs(ptParen[1] - 40.7141465) < 1e-6 && Math.abs(ptParen[0] - -74.0045249) < 1e-6);

  const boundHoriz = (axesClause: string) =>
    `BOUNDCRS[SOURCECRS[${projWkt2(axesClause)}],`
    + 'TARGETCRS[GEOGCRS["WGS 84",DATUM["World Geodetic System 1984",ELLIPSOID["WGS 84",6378137,298.257223563]],'
    + 'CS[ellipsoidal,2],AXIS["lat",north],AXIS["lon",east],ANGLEUNIT["degree",0.0174532925199433]]],'
    + 'ABRIDGEDTRANSFORMATION["Shift",METHOD["Geocentric translations (geog2D domain)",ID["EPSG",9603]],'
    + 'PARAMETER["X-axis translation",100,LENGTHUNIT["metre",1]],'
    + 'PARAMETER["Y-axis translation",100,LENGTHUNIT["metre",1]],'
    + 'PARAMETER["Z-axis translation",100,LENGTHUNIT["metre",1]]]]';
  const bracketCompdTowgsDown = `COMPD_CS["c",${bracketTowgs},VERT_CS["Depth",VERT_DATUM["NAVD88",2005],UNIT["metre",1],AXIS["Depth",DOWN],AUTHORITY["EPSG","5703"]]]`;
  // B12: unsupported declared WKT axes must refuse with unsupported-axis even when
  // horizontal WKT parsing fails (e.g. lowercase projection[ without horizontal AUTHORITY).
  const unparseableHorizCompdDown = bracketCompdTowgsDown
    .replace(',AUTHORITY["EPSG","26918"]', '')
    .replace('PROJECTION[', 'projection[');
  for (const wkt of [
    boundHoriz('AXIS["W",west],AXIS["N",north]'),
    parenTowgs.replace('AXIS("E",EAST)', 'AXIS("W",WEST)'),
    bracketTowgs.replace('AXIS["E",EAST]', 'AXIS["W",WEST]'),
    `COMPD_CS("c",${parenTowgs},VERT_CS("Depth",VERT_DATUM("NAVD88",2005),UNIT("metre",1),AXIS("Depth",DOWN),AUTHORITY("EPSG","5703")))`,
    unparseableHorizCompdDown,
  ]) {
    assert.deepEqual(await run(wkt), { kind: 'refused', reason: 'unsupported-axis' });
  }
  assert.deepEqual(await resolveTransformOperation({
    source: { crs: { wkt: unparseableHorizCompdDown } },
    target: { crs: { epsg: 4326 } },
    requestedToleranceMetres: 2,
    accuracyPolicy: 'allow-unestablished',
    verticalPolicy: 'context-preview-unconverted',
  }), { kind: 'refused', reason: 'unsupported-axis' });
  // Combined-error refusal precedence: unsupported-epoch > vertical-declaration-conflict > unsupported-axis.
  for (const wkt of [bracketCompdTowgsDown, unparseableHorizCompdDown]) {
    assert.deepEqual(await resolveTransformOperation({
      source: { crs: { wkt }, vertical: { datum: 'EPSG:5728', unitToMetres: 1 } },
      target: { crs: { epsg: 4326 } },
      requestedToleranceMetres: 2,
      accuracyPolicy: 'allow-unestablished',
      verticalPolicy: 'context-preview-unconverted',
    }), { kind: 'refused', reason: 'vertical-declaration-conflict' });
    assert.deepEqual(await resolveTransformOperation({
      source: { crs: { wkt }, vertical: { datum: 'EPSG:5728', unitToMetres: 1 }, coordinateEpoch: 2020 },
      target: { crs: { epsg: 4326 } },
      requestedToleranceMetres: 2,
      accuracyPolicy: 'allow-unestablished',
      verticalPolicy: 'context-preview-unconverted',
    }), { kind: 'refused', reason: 'unsupported-epoch' });
    assert.deepEqual(await resolveTransformOperation({
      source: { crs: { wkt } },
      target: { crs: { epsg: 4326 } },
      requestedToleranceMetres: 2,
      accuracyPolicy: 'allow-unestablished',
      verticalPolicy: 'context-preview-unconverted',
    }), { kind: 'refused', reason: 'unsupported-axis' });
  }
  const boundHorizGood = await run(boundHoriz('AXIS["E",east],AXIS["N",north]'));
  assert.equal(boundHorizGood.kind, 'supported');
  if (boundHorizGood.kind === 'supported') {
    assert.equal(boundHorizGood.operation.source.axisOrder, 'east-north');
    assert.equal(boundHorizGood.operation.provenance.datumShifts[0], 'as-defined');
  }

  // Quoted TOWGS84 text inside a datum name must not be parsed as an explicit shift.
  const quotedFakeTowgs = bracketTowgs
    .replace('North_American_Datum_1983', 'NAD83 TOWGS84[100,100,100,0,0,0,0]')
    .replace(',TOWGS84[100,100,100,0,0,0,0]', '');
  const crsQuoted = await geo.resolveCrs({ wkt: quotedFakeTowgs });
  assert.ok(crsQuoted);
  assert.equal(crsQuoted.datumShift, 'helmert-approximation');
});
