/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Compiled point-projection reuse, staleness guards, error parity, and
 * bit-exact equivalence against fresh per-call proj4 invocations.
 */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import proj4 from 'proj4';

import {
  configureCrsDiagnostics,
  createCrsEngine,
  resolveCrs,
  type CrsTransformer,
} from './index.js';
import {
  computeGridPointFactors,
  projectedDefinitionInMetres,
} from './proj4.js';

const UTM32_WKT =
  'PROJCRS["Site grid",BASEGEOGCRS["WGS 84",DATUM["World Geodetic System 1984",'
  + 'ELLIPSOID["WGS 84",6378137,298.257223563]]],CONVERSION["tm",METHOD["Transverse Mercator"],'
  + 'PARAMETER["Latitude of natural origin",0,ANGLEUNIT["degree",0.0174532925199433]],'
  + 'PARAMETER["Longitude of natural origin",9,ANGLEUNIT["degree",0.0174532925199433]],'
  + 'PARAMETER["Scale factor at natural origin",0.9996,SCALEUNIT["unity",1]],'
  + 'PARAMETER["False easting",500000,LENGTHUNIT["metre",1]],'
  + 'PARAMETER["False northing",0,LENGTHUNIT["metre",1]]],'
  + 'CS[Cartesian,2],AXIS["E",east],AXIS["N",north],LENGTHUNIT["metre",1]]';

const BOUNDED_WKT =
  'PROJCRS["Bounded UTM 32N",BASEGEOGCRS["WGS 84",DATUM["World Geodetic System 1984",'
  + 'ELLIPSOID["WGS 84",6378137,298.257223563]]],CONVERSION["tm",METHOD["Transverse Mercator"],'
  + 'PARAMETER["Latitude of natural origin",0,ANGLEUNIT["degree",0.0174532925199433]],'
  + 'PARAMETER["Longitude of natural origin",9,ANGLEUNIT["degree",0.0174532925199433]],'
  + 'PARAMETER["Scale factor at natural origin",0.9996,SCALEUNIT["unity",1]],'
  + 'PARAMETER["False easting",500000,LENGTHUNIT["metre",1]],'
  + 'PARAMETER["False northing",0,LENGTHUNIT["metre",1]]],'
  + 'CS[Cartesian,2],AXIS["E",east],AXIS["N",north],LENGTHUNIT["metre",1],'
  + 'USAGE[SCOPE["Engineering"],BBOX[46.0,6.0,48.0,11.0]]]';

describe('compiled point projection: avoids per-point proj4 recompilation', () => {
  it('compiles proj4 once per CrsTransformer across toWgs84, fromWgs84 and gridFactors', async (t) => {
    const crs = await resolveCrs({ epsg: 2056 });
    assert.ok(crs);

    const getSpy = t.mock.method(proj4.Proj.projections, 'get');
    for (let i = 0; i < 50; i += 1) {
      const wgs = crs.toWgs84([2683000 + i * 10, 1248000 + i * 10]);
      if (!wgs) assert.fail('expected toWgs84 result');
      const back = crs.fromWgs84([wgs[0], wgs[1]]);
      if (!back) assert.fail('expected fromWgs84 result');
    }
    for (let i = 0; i < 10; i += 1) {
      const factors = crs.gridFactors(2683000 + i * 10, 1248000 + i * 10);
      if (!factors) assert.fail('expected gridFactors result');
    }

    // One compilation resolves the source CRS projection and WGS84 (2 lookups total).
    assert.equal(getSpy.mock.callCount(), 2);
  });

  it('compiles proj4 once inside computeGridPointFactors instead of once per probe point', async (t) => {
    const crs = await resolveCrs({ epsg: 2056 });
    assert.ok(crs);

    const getSpy = t.mock.method(proj4.Proj.projections, 'get');
    const factors = computeGridPointFactors(crs.definition, 2683000, 1248000);
    assert.ok(factors);
    assert.equal(getSpy.mock.callCount(), 2);
  });
});

describe('compiled point projection: error parity and invalidation', () => {
  it('reports the same error on every call for an unknown or broken definition, and stays silent on invalid inputs', async () => {
    const engine = createCrsEngine({
      loaders: {
        epsgDefinition: async () => '+proj=nonexistent_projection_10wh +units=m',
      },
    });
    const crs = await engine.resolveCrs({ epsg: 999901 });
    assert.ok(crs);

    const diagnostics: Array<{ message: string; cause: unknown }> = [];
    const previous = configureCrsDiagnostics((message, cause) => {
      diagnostics.push({ message, cause });
    });
    try {
      // Invalid inputs must fail before proj4 is invoked (no diagnostic).
      assert.equal(crs.toWgs84([Number.NaN, 1000]), null);
      assert.equal(crs.toWgs84([Number.POSITIVE_INFINITY, 1000]), null);
      assert.equal(crs.toWgs84([1000, 1000, Number.NaN]), null);
      assert.equal(crs.fromWgs84([200, 47]), null);
      assert.equal(crs.fromWgs84([8.5, 95]), null);
      assert.equal(crs.fromWgs84([8.5, 47, Number.NaN]), null);
      assert.equal(diagnostics.length, 0);

      // Valid inputs on a broken definition must fail with the same error on every call.
      assert.equal(crs.toWgs84([500000, 5000000]), null);
      assert.equal(crs.toWgs84([500000, 5000000]), null);
      assert.equal(crs.fromWgs84([8.5, 47.3]), null);
      assert.equal(crs.fromWgs84([8.5, 47.3]), null);

      assert.equal(diagnostics.length, 4);
      assert.equal(diagnostics[0].message, '[reproject] coordinate transformation failed');
      assert.equal(diagnostics[1].message, '[reproject] coordinate transformation failed');
      assert.equal(diagnostics[0].cause, diagnostics[1].cause);
      assert.equal(diagnostics[2].message, '[reproject] inverse coordinate transformation failed');
      assert.equal(diagnostics[3].message, '[reproject] inverse coordinate transformation failed');
      assert.equal(diagnostics[2].cause, diagnostics[3].cause);
    } finally {
      configureCrsDiagnostics(previous);
    }
  });

  it('recompiles when proj4.defs changes or removes a registered definition between calls', async () => {
    const crs = await resolveCrs({ wkt: UTM32_WKT });
    assert.ok(crs);
    const metreKey = projectedDefinitionInMetres(crs.definition);
    const originalDef = proj4.defs(metreKey);
    assert.ok(originalDef);

    const diagnostics: Array<{ message: string; cause: unknown }> = [];
    const previous = configureCrsDiagnostics((message, cause) => {
      diagnostics.push({ message, cause });
    });
    try {
      const before = crs.toWgs84([500000, 5246000]);
      assert.ok(before);
      assert.ok(Math.abs(before[0] - 9) < 1e-6);

      // Replace the registered definition with UTM zone 33N (central meridian 15°E).
      proj4.defs(metreKey, '+proj=utm +zone=33 +datum=WGS84 +units=m +no_defs');
      const after = crs.toWgs84([500000, 5246000]);
      assert.ok(after);
      assert.ok(Math.abs(after[0] - 15) < 1e-6, `expected ~15°E after defs update, got ${after[0]}`);
      const expectedRef = proj4(metreKey, 'WGS84', [500000, 5246000]);
      assert.deepEqual(after, expectedRef);

      const invAfter = crs.fromWgs84([15, before[1]]);
      const expectedInv = proj4('WGS84', metreKey, [15, before[1]]);
      assert.deepEqual(invAfter, expectedInv);

      // Remove the registered definition: subsequent calls must fail every time.
      Reflect.apply(proj4.defs, proj4, [metreKey, null]);
      assert.equal(crs.toWgs84([500000, 5246000]), null);
      assert.equal(crs.toWgs84([500000, 5246000]), null);
      assert.equal(diagnostics.length, 2);
    } finally {
      proj4.defs(metreKey, originalDef);
      configureCrsDiagnostics(previous);
    }
  });

  it('recompiles when proj4.defs changes WGS84 or EPSG:3857 between calls', async () => {
    const utm = await resolveCrs({ epsg: 32632 });
    const mercEngine = createCrsEngine({
      loaders: {
        epsgDefinition: async () => '+title=EPSG:3857 +proj=merc +a=6378137 +b=6378137 +units=m +no_defs',
      },
    });
    const merc = await mercEngine.resolveCrs({ epsg: 999902 });
    assert.ok(utm && merc);

    const originalWgs84 = proj4.defs('WGS84');
    const original3857 = proj4.defs('EPSG:3857');
    try {
      const baseMerc = merc.toWgs84([950000, 6000000]);
      assert.ok(baseMerc);

      // Shifting EPSG:3857's false easting must immediately take effect (checkMercator redirects to defs['EPSG:3857']).
      proj4.defs('EPSG:3857', '+proj=merc +a=6378137 +b=6378137 +lat_ts=0 +lon_0=0 +x_0=100000 +y_0=0 +k=1 +units=m +nadgrids=@null +no_defs');
      const shiftedMerc = merc.toWgs84([950000, 6000000]);
      assert.ok(shiftedMerc);
      assert.notEqual(shiftedMerc[0], baseMerc[0]);
      assert.deepEqual(shiftedMerc, proj4(projectedDefinitionInMetres(merc.definition), 'WGS84', [950000, 6000000]));

      // Replacing WGS84 with a shifted prime meridian must invalidate compiled transformers.
      const baseUtm = utm.toWgs84([500000, 5246000]);
      assert.ok(baseUtm);
      proj4.defs('WGS84', '+proj=longlat +datum=WGS84 +pm=2 +no_defs');
      const shiftedUtm = utm.toWgs84([500000, 5246000]);
      assert.ok(shiftedUtm);
      assert.notEqual(shiftedUtm[0], baseUtm[0]);
      assert.deepEqual(shiftedUtm, proj4(projectedDefinitionInMetres(utm.definition), 'WGS84', [500000, 5246000]));
    } finally {
      proj4.defs('WGS84', originalWgs84);
      proj4.defs('EPSG:3857', original3857);
    }
  });
});

/** A small NTv2 grid with one shift for longitudes 0 to 20 and latitudes 40 to 60 (NTv2 counts longitude west). */
function constantShiftGrid(latSeconds: number, lonSeconds: number): ArrayBuffer {
  const view = new DataView(new ArrayBuffer(352 + 4 * 16));
  for (const [offset, value] of [[8, 11], [24, 11], [40, 1], [176 + 168, 4]]) view.setInt32(offset, value, true);
  const bounds = [40, 60, -20, 0, 20, 20]; // lower/upper latitude, lower/upper longitude, steps
  bounds.forEach((degrees, i) => view.setFloat64(176 + 72 + i * 16, degrees * 3600, true));
  for (let node = 0; node < 4; node++) {
    view.setFloat32(352 + node * 16, latSeconds, true);
    view.setFloat32(352 + node * 16 + 4, lonSeconds, true);
  }
  return view.buffer;
}

describe('compiled point projection: what is loaded between two runs', () => {
  const point: [number, number] = [500000, 5246000];

  /** Runs `check` with the registered definition of a transformer replaced by `definition`. */
  async function withRegistered(
    definition: string,
    check: (crs: CrsTransformer, expected: () => [number, number], key: string) => Promise<void>,
  ): Promise<void> {
    const crs = await resolveCrs({ wkt: UTM32_WKT });
    assert.ok(crs);
    const key = projectedDefinitionInMetres(crs.definition);
    const original = proj4.defs(key);
    const previous = configureCrsDiagnostics(() => {});
    try {
      proj4.defs(key, definition);
      await check(crs, () => proj4(key, 'WGS84', point), key);
    } finally {
      proj4.defs(key, original);
      configureCrsDiagnostics(previous);
    }
  }
  const loadGrid = (key: string, latSeconds: number) =>
    Promise.resolve().then(() => Reflect.apply(Reflect.get(proj4, 'nadgrid'), proj4, [key, constantShiftGrid(latSeconds, 0)]));

  // To proj4 `none` is a grid name like any other.
  for (const [kind, prefix, grid] of [
    ['required', '', 'late-required-grid'], ['optional', '@', 'late-optional-grid'], ['named none', '', 'none'],
  ] as const) {
    it(`uses a datum grid (${kind}) that is loaded late, and its replacement`, async () => {
      await withRegistered(`+proj=utm +zone=32 +ellps=bessel +nadgrids=${prefix}${grid} +units=m +no_defs`, async (crs, expected) => {
        assert.equal(crs.toWgs84(point), null);
        await loadGrid(grid, 30);
        const first = crs.toWgs84(point);
        assert.deepEqual(first, expected());
        await loadGrid(grid, 60);
        const second = crs.toWgs84(point);
        assert.deepEqual(second, expected());
        assert.ok(first && second && Math.abs(second[1] - first[1] - 30 / 3600) < 1e-6, 'the replacement shifts by 30 seconds more');
        // Replaced in the same synchronous run, between two points.
        Reflect.apply(Reflect.get(proj4, 'nadgrid'), proj4, [grid, constantShiftGrid(90, 0)]);
        assert.deepEqual(crs.toWgs84(point), expected());
      });
    });
  }

  // However a plain definition names the grid, proj4 decides whether it is used.
  const utm32 = '+proj=utm +zone=32 +ellps=bessel +units=m +no_defs';
  const boundWkt = 'BOUNDCRS[SOURCECRS[PROJCRS["Site grid",BASEGEOGCRS["Bessel",DATUM["Bessel",'
    + 'ELLIPSOID["Bessel 1841",6377397.155,299.1528128]]],CONVERSION["tm",METHOD["Transverse Mercator"],'
    + 'PARAMETER["Latitude of natural origin",0,ANGLEUNIT["degree",0.0174532925199433]],'
    + 'PARAMETER["Longitude of natural origin",9,ANGLEUNIT["degree",0.0174532925199433]],'
    + 'PARAMETER["Scale factor at natural origin",0.9996,SCALEUNIT["unity",1]],'
    + 'PARAMETER["False easting",500000,LENGTHUNIT["metre",1]],'
    + 'PARAMETER["False northing",0,LENGTHUNIT["metre",1]]],'
    + 'CS[Cartesian,2],AXIS["E",east],AXIS["N",north],LENGTHUNIT["metre",1]]],'
    + 'TARGETCRS[GEOGCRS["WGS 84",DATUM["World Geodetic System 1984",ELLIPSOID["WGS 84",6378137,298.257223563]],'
    + 'CS[ellipsoidal,2],AXIS["lat",north],AXIS["lon",east],ANGLEUNIT["degree",0.0174532925199433]]],'
    + 'ABRIDGEDTRANSFORMATION["shift",METHOD["NTv2"],'
    + 'PARAMETERFILE["Latitude and longitude difference file","late-wkt-grid"]]]';
  for (const [kind, grid, definition] of [
    ['a second parameter', 'late-second-grid', `${utm32} +nadgrids=@null +nadgrids=late-second-grid`],
    ['a list with a space in it', 'late-space-grid', `${utm32} +nadgrids=@null ,late-space-grid`],
    ['the parameter file of a WKT', 'late-wkt-grid', boundWkt],
  ] as const) {
    it(`uses the replacement of a datum grid named by ${kind}`, async () => {
      const replace = (latSeconds: number) =>
        Reflect.apply(Reflect.get(proj4, 'nadgrid'), proj4, [grid, constantShiftGrid(latSeconds, 0)]);
      replace(30);
      const crs = await createCrsEngine({ loaders: { epsgDefinition: async () => definition } }).resolveCrs({ epsg: 999994 });
      assert.ok(crs);
      const first = crs.toWgs84(point);
      replace(60);
      const second = crs.toWgs84(point);
      assert.deepEqual(second, proj4(projectedDefinitionInMetres(crs.definition), 'WGS84', point));
      assert.ok(first && second && Math.abs(second[1] - first[1] - 30 / 3600) < 1e-6);
    });
  }

  it('uses a registered definition that is changed in place', async () => {
    await withRegistered('+proj=utm +zone=32 +datum=WGS84 +units=m +no_defs', async (crs, expected, key) => {
      const before = crs.toWgs84(point);
      const registered = proj4.defs(key);
      assert.ok(before && registered);
      await Promise.resolve();
      registered.zone = 33;
      const after = crs.toWgs84(point);
      assert.deepEqual(after, expected());
      assert.ok(after && Math.abs(after[0] - before[0] - 6) < 1e-6);
    });
  });
});

describe('compiled point projection: bit-exact equivalence against fresh proj4', () => {
  it('matches fresh per-call proj4 bit-for-bit across projected, geographic, foot, and bounded WKT CRSs', async () => {
    const cases = [
      { label: 'LV95 (EPSG:2056)', input: { epsg: 2056 }, points: [[2600000, 1200000], [2683000, 1248000], [2683000, 1248000], [2485000, 1075000]] as const },
      { label: 'UTM 32N (EPSG:32632)', input: { epsg: 32632 }, points: [[500000, 0], [465000, 5246000], [500000, 5246000]] as const },
      { label: 'Lambert-93 (EPSG:2154)', input: { epsg: 2154 }, points: [[652000, 6862000], [700000, 6600000]] as const },
      { label: 'Web Mercator (EPSG:3857)', input: { epsg: 3857 }, points: [[0, 0], [950668.4, 6002729.6]] as const },
      { label: 'CA Zone 5 ftUS (EPSG:2229)', input: { epsg: 2229 }, points: [[1970000, 560000]] as const },
      { label: 'WGS84 geographic (EPSG:4326)', input: { epsg: 4326 }, points: [[8.54, 47.37], [-180, -90], [180, 90], [0, 0]] as const },
      { label: 'Bounded WKT', input: { wkt: BOUNDED_WKT }, points: [[465000, 5246000]] as const },
    ];

    for (const c of cases) {
      const crs = await resolveCrs(c.input);
      assert.ok(crs, c.label);
      const metreDef = projectedDefinitionInMetres(crs.definition);

      for (const [x, y] of c.points) {
        const expectedWgs = proj4(metreDef, 'WGS84', [x, y]);
        const gotWgs = crs.toWgs84([x, y]);
        assert.ok(gotWgs, `${c.label} toWgs84(${x}, ${y})`);
        assert.ok(Object.is(gotWgs[0], expectedWgs[0]), `${c.label} lon bit-exact`);
        assert.ok(Object.is(gotWgs[1], expectedWgs[1]), `${c.label} lat bit-exact`);

        const gotWgsZ = crs.toWgs84([x, y, 412.5]);
        assert.deepEqual(gotWgsZ, [expectedWgs[0], expectedWgs[1], 412.5]);

        const expectedProj = proj4('WGS84', metreDef, [expectedWgs[0], expectedWgs[1]]);
        const gotProj = crs.fromWgs84([expectedWgs[0], expectedWgs[1]]);
        assert.ok(gotProj, `${c.label} fromWgs84`);
        assert.ok(Object.is(gotProj[0], expectedProj[0]), `${c.label} x bit-exact`);
        assert.ok(Object.is(gotProj[1], expectedProj[1]), `${c.label} y bit-exact`);

        const gotProjZ = crs.fromWgs84([expectedWgs[0], expectedWgs[1], -12.25]);
        assert.deepEqual(gotProjZ, [expectedProj[0], expectedProj[1], -12.25]);

        if (crs.kind === 'projected') {
          const refFactors = computeGridPointFactors(crs.definition, x, y);
          const gotFactors = crs.gridFactors(x, y);
          assert.deepEqual(gotFactors, refFactors, `${c.label} gridFactors bit-exact`);
        }
      }
    }

    // Bounded WKT must still refuse points outside its BBOX in both directions.
    const bounded = await resolveCrs({ wkt: BOUNDED_WKT });
    assert.ok(bounded);
    assert.equal(bounded.fromWgs84([0, 0]), null);
    assert.equal(bounded.toWgs84([500000, 0]), null);
    // And continue working for valid points afterwards.
    assert.ok(bounded.toWgs84([465000, 5246000]));
  });
});
