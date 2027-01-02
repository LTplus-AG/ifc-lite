/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The public contract beyond positions: engines do not share what they
 * resolved, a transformer's datum-shift verdict is about the definition it
 * holds, the native unit is reported while coordinates stay metres, both
 * directions refuse alike, and the package is silent unless asked to talk.
 */

import proj4 from 'proj4';
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { writeArrayBuffer } from 'geotiff';

import {
  configureCrsDiagnostics,
  configureCrsLoaders,
  createCrsEngine,
  resolveCrs,
  type GridFileLoader,
} from './index.js';
import { resolveProjectionId } from './resolve-projection.js';
import { hasFailedPrecisionGrid, hasLoadedPrecisionGrid } from './precision-grids.js';

const UTM32 = '+proj=utm +zone=32 +datum=WGS84 +units=m +no_defs';

/** A real, decodable two-band zero-shift grid: proj4 accepts it as RD New's grid. */
function zeroGrid(): ArrayBuffer {
  return writeArrayBuffer(new Float32Array(8), {
    width: 2, height: 2, SamplesPerPixel: [2],
    ModelPixelScale: [2, 2, 0], ModelTiepoint: [0, 0, 0, 4, 54, 0],
    GeographicTypeGeoKey: 4326,
  }) as ArrayBuffer;
}

describe('engines keep what they resolved to themselves', () => {
  it('drops a definition from a previous loader when the loaders are replaced', async () => {
    // Reproduction from review: configureCrsLoaders({}) left the definition
    // the previous epsgDefinition loader fetched in the shared cache.
    const previous = configureCrsLoaders({ epsgDefinition: async () => UTM32 });
    try {
      assert.ok(await resolveCrs({ epsg: 999991 }), 'resolved through the loader');
      configureCrsLoaders({});
      assert.equal(await resolveCrs({ epsg: 999991 }), null, 'no loader, no definition');
    } finally {
      configureCrsLoaders(previous);
    }
  });

  it('does not let an engine see the default engine\'s definitions, or the reverse', async () => {
    const asked: string[] = [];
    const engine = createCrsEngine({
      loaders: { epsgDefinition: async (code) => { asked.push(code); return UTM32; } },
    });
    assert.ok(await engine.resolveCrs({ epsg: 999992 }));
    assert.equal(await resolveCrs({ epsg: 999992 }), null, 'nothing leaks out of the engine');

    const previous = configureCrsLoaders({ epsgDefinition: async () => UTM32 });
    try {
      assert.ok(await resolveCrs({ epsg: 999993 }));
      const isolated = createCrsEngine();
      assert.equal(await isolated.resolveCrs({ epsg: 999993 }), null, 'nothing leaks into an engine');
    } finally {
      configureCrsLoaders(previous);
    }
    assert.deepEqual(asked, ['999992']);
  });

  it('keeps a grid an engine loaded out of the default engine, and out of proj4\'s shared name', async (t) => {
    let requests = 0;
    const gridFile: GridFileLoader = async () => { requests++; return zeroGrid(); };
    const engine = createCrsEngine({ loaders: { gridFile } });
    const withGrid = await engine.resolveCrs({ epsg: 28992 });
    assert.ok(withGrid);
    assert.equal(withGrid.datumShift, 'as-defined');
    assert.equal(requests, 1);
    assert.match(withGrid.definition, /\+nadgrids=\S+~engine\d+/, 'registered under a name of its own');

    const byDefault = await resolveCrs({ epsg: 28992 });
    assert.equal(byDefault?.datumShift, 'helmert-approximation', 'the default engine has no grid loader');
    assert.equal(hasLoadedPrecisionGrid('28992'), false);

    // The engine keeps its grid: a second resolution makes no request.
    assert.equal((await engine.resolveCrs({ name: 'RD New' }))?.datumShift, 'as-defined');
    assert.equal(requests, 1);

    // The package's own grid does not change, so a run over points compiles once: two lookups.
    const expected = proj4(withGrid.definition, 'WGS84', [155000, 463000]);
    const lookups = t.mock.method(proj4.Proj.projections, 'get');
    for (let i = 0; i < 20; i += 1) assert.deepEqual(withGrid.toWgs84([155000, 463000]), expected);
    assert.equal(lookups.mock.callCount(), 2);
  });
});

describe('datumShift describes the definition the transformer holds', () => {
  it('reports a datum shift the WKT states as defined, even for a code whose own shift is approximate', async () => {
    // EPSG:28992 without its grid is a Helmert approximation, but this WKT
    // states its own TOWGS84, which replaces it. The verdict used to be read
    // from a per-code record and said `helmert-approximation`.
    const wkt = 'PROJCS["Amersfoort / RD New",GEOGCS["Amersfoort",DATUM["Amersfoort",SPHEROID["Bessel 1841",6377397.155,299.1528128],'
      + 'TOWGS84[565.2369,50.0087,465.658,-0.406857,0.350733,-1.87035,4.0812]],PRIMEM["Greenwich",0],UNIT["degree",0.0174532925199433]],'
      + 'PROJECTION["Oblique_Stereographic"],PARAMETER["latitude_of_origin",52.15616055555555],PARAMETER["central_meridian",5.38763888888889],'
      + 'PARAMETER["scale_factor",0.9999079],PARAMETER["false_easting",155000],PARAMETER["false_northing",463000],UNIT["metre",1],AUTHORITY["EPSG","28992"]]';
    const crs = await resolveCrs({ wkt });
    assert.ok(crs);
    assert.equal(crs.epsg, 28992);
    assert.equal(crs.datumShift, 'as-defined');
    assert.equal((await resolveCrs({ epsg: 28992 }))?.datumShift, 'helmert-approximation');
  });

  it('keeps an approximate verdict after the same engine later loads the grid', async () => {
    let available = false;
    const engine = createCrsEngine({ loaders: { gridFile: async () => (available ? zeroGrid() : null) } });
    const before = await engine.resolveCrs({ epsg: 28992 });
    available = true;
    const after = await engine.resolveCrs({ epsg: 28992 });
    assert.equal(after?.datumShift, 'as-defined');
    assert.equal(before?.datumShift, 'helmert-approximation');
    assert.doesNotMatch(before?.definition ?? '', /\+nadgrids=/);
  });
});

describe('units', () => {
  it('reports a US survey foot CRS\'s unit while taking and returning metres', async () => {
    // NAD83 / California zone 3 (ftUS): false origin 6,561,666.667 ftUS E,
    // 1,640,416.667 ftUS N at 36.5 N, 120.5 W.
    const crs = await resolveCrs({ epsg: 2227 });
    assert.ok(crs);
    assert.deepEqual(crs.linearUnit, { name: 'US survey foot', toMetres: 1200 / 3937 });
    const { toMetres } = crs.linearUnit;
    const origin = crs.toWgs84([6561666.667 * toMetres, 1640416.667 * toMetres]);
    assert.ok(origin && Math.abs(origin[0] + 120.5) < 1e-7 && Math.abs(origin[1] - 36.5) < 1e-7, `${origin}`);
    const back = crs.fromWgs84([-120.5, 36.5]);
    assert.ok(back && Math.abs(back[0] / toMetres - 6561666.667) < 1e-3 && Math.abs(back[1] / toMetres - 1640416.667) < 1e-3, `${back}`);
    assert.deepEqual((await resolveCrs({ epsg: 32632 }))?.linearUnit, { name: 'metre', toMetres: 1 });
    assert.equal((await resolveCrs({ epsg: 4326 }))?.linearUnit, null);
  });
});

describe('fromWgs84 refuses what toWgs84 refuses', () => {
  it('refuses a position outside the extent the WKT declares, in both directions', async () => {
    const wkt = 'PROJCRS["ETRS89 / UTM zone 33N",ID["EPSG",25833],USAGE[SCOPE["x"],AREA["x"],BBOX[52.0,12.5,52.8,14.0]]]';
    const crs = await resolveCrs({ wkt });
    assert.ok(crs);
    assert.ok(crs.fromWgs84([13.4, 52.5]), 'inside');
    assert.ok(crs.toWgs84([390000, 5800000]), 'inside');
    assert.equal(crs.toWgs84([500000, 5300000]), null, 'Bavaria is outside');
    assert.equal(crs.fromWgs84([15, 47.8]), null, 'and so is its WGS84 position');
  });
});

describe('diagnostics', () => {
  it('are silent by default and go to the installed handler', async (t) => {
    const warn = t.mock.method(console, 'warn', () => {});
    assert.equal(await resolveCrs({ wkt: 'PROJCRS["no conversion at all"' }), null);
    assert.equal(warn.mock.callCount(), 0, 'the package writes nothing to the console');

    const messages: string[] = [];
    const previous = configureCrsDiagnostics((message) => { messages.push(message); });
    try {
      assert.equal(await resolveCrs({ wkt: 'VERTCRS["height only"]' }), null);
    } finally {
      configureCrsDiagnostics(previous);
    }
    assert.ok(messages.some((message) => message.includes('no horizontal CRS')), messages.join('\n'));
    assert.equal(warn.mock.callCount(), 0);
  });
});

describe('replacing the loaders while a grid is loading', () => {
  it('does not let the old loader\'s late failure block the new loader (#10385 review)', async () => {
    let rejectOld: ((error: Error) => void) | undefined;
    const previous = configureCrsLoaders({
      gridFile: () => new Promise<ArrayBuffer | null>((_, reject) => { rejectOld = reject; }),
    });
    const previousDiagnostics = configureCrsDiagnostics(null);
    try {
      const pending = resolveCrs({ epsg: 28992 });
      for (let turn = 0; !rejectOld && turn < 1000; turn++) await new Promise((resolve) => setTimeout(resolve, 1));
      assert.ok(rejectOld, 'the first loader was asked for the grid');

      let requests = 0;
      configureCrsLoaders({ gridFile: async () => { requests++; return zeroGrid(); } });
      rejectOld(new Error('network gone'));
      assert.equal((await pending)?.datumShift, 'helmert-approximation');

      const crs = await resolveCrs({ epsg: 28992 });
      assert.equal(requests, 1, 'the new loader is asked');
      assert.equal(crs?.datumShift, 'as-defined');
    } finally {
      configureCrsLoaders(previous);
      configureCrsDiagnostics(previousDiagnostics);
    }
  });
});

describe('a transformer keeps its grid when the default engine is reconfigured (#10385 review)', () => {
  it('is not switched to grid bytes a later loader returns for the same file', async () => {
    const shifted = (): ArrayBuffer => writeArrayBuffer(new Float32Array(8).fill(10), {
      width: 2, height: 2, SamplesPerPixel: [2],
      ModelPixelScale: [2, 2, 0], ModelTiepoint: [0, 0, 0, 4, 54, 0],
      GeographicTypeGeoKey: 4326,
    }) as ArrayBuffer;
    const previous = configureCrsLoaders({ gridFile: async () => zeroGrid() });
    try {
      const first = await resolveCrs({ epsg: 28992 });
      assert.equal(first?.datumShift, 'as-defined');
      const before = first.toWgs84([155000, 463000]);
      configureCrsLoaders({ gridFile: async () => shifted() });
      const second = await resolveCrs({ epsg: 28992 });
      assert.equal(second?.datumShift, 'as-defined');
      const moved = second.toWgs84([155000, 463000]);
      assert.ok(before && moved && Math.abs(moved[0] - before[0]) > 1e-4, 'the second grid really shifts');
      assert.deepEqual(first.toWgs84([155000, 463000]), before, 'the earlier transformer kept its own grid');
    } finally {
      configureCrsLoaders(previous);
    }
  });
});

describe('a non-finite height (#10385 review)', () => {
  it('is refused in both directions, like a non-finite x or y', async () => {
    const crs = await resolveCrs({ epsg: 32632 });
    assert.ok(crs);
    assert.equal(crs.toWgs84([500000, 5200000, Number.NaN]), null);
    assert.equal(crs.fromWgs84([9, 47, Number.POSITIVE_INFINITY]), null);
    assert.equal((await resolveCrs({ epsg: 4326 }))?.toWgs84([8, 47, Number.NaN]), null);
  });
});

describe('a grid the loader reports as not available (#10385 review)', () => {
  it('reads as failed instead of loading, and is asked for again on the next resolution', async () => {
    let available = false;
    let requests = 0;
    const previous = configureCrsLoaders({ gridFile: async () => { requests++; return available ? zeroGrid() : null; } });
    try {
      assert.equal((await resolveCrs({ epsg: 28992 }))?.datumShift, 'helmert-approximation');
      assert.equal(hasFailedPrecisionGrid('28992'), true, 'the badge stops at failed, not loading');
      available = true;
      assert.equal((await resolveCrs({ epsg: 28992 }))?.datumShift, 'as-defined');
      assert.equal(requests, 2, 'a null answer is retried');
      assert.equal(hasFailedPrecisionGrid('28992'), false);
      assert.equal(hasLoadedPrecisionGrid('28992'), true);
    } finally {
      configureCrsLoaders(previous);
    }
  });
});

describe('offline datum evidence (#16114)', () => {
  it('refuses unsupported operations before trying network or guessing a zone', async () => {
    const requests: string[] = [];
    const messages: string[] = [];
    const previous = configureCrsDiagnostics(message => messages.push(message));
    try {
      const engine = createCrsEngine({ loaders: {
        epsgDefinition: async code => { requests.push(code); return UTM32; },
      } });
      for (const epsg of [2000, 9311]) {
        assert.equal(await engine.resolveCrs({ name: `EPSG:${epsg} UTM zone 32N` }), null);
      }
      assert.deepEqual(requests, []);
      assert.match(messages.join(' '), /EPSG:1447/);
      assert.match(messages.join(' '), /sphere radius/);
    } finally { configureCrsDiagnostics(previous); }
  });

  it('keeps unverified, regional and missing-grid previews without certifying them', async () => {
    const engine = createCrsEngine();
    for (const [epsg, x, y] of [
      [2044, 18507497.545, 1754736.997], [5170, 200000, 441180.823],
      [2978, 623616.103, 8988912.711], [27700, 304969.207, 610584.994],
      [2263, 381751, 80229],
    ]) {
      const transformer = await engine.resolveCrs({ epsg });
      assert.ok(transformer?.toWgs84([x, y]), `EPSG:${epsg}`);
      assert.notEqual(transformer?.datumShift, 'as-defined');
      assert.equal((await engine.resolveCrs({ epsg }))?.datumShift, transformer?.datumShift);
    }
  });

  it('keeps defined projections usable without bypassing required grids or certifying a map write', async () => {
    for (const epsg of [2229, 2263]) {
      const projection = await resolveProjectionId(`EPSG:${epsg}`);
      const map = await resolveCrs({ epsg });
      assert.ok(projection && map);
      assert.equal(map.definition, projection);
      assert.equal(map.datumShift, 'helmert-approximation');
    }
    for (const epsg of [2000, 9311, 28992, 27700]) {
      assert.equal(await resolveProjectionId(`EPSG:${epsg}`), null);
    }
  });

  it('applies the Eastings and Northings of the independent Israel 1993 control in both directions', async () => {
    const crs = await resolveCrs({ epsg: 2039 });
    assert.equal(crs?.datumShift, 'as-defined');
    const xy = crs?.fromWgs84([34.930693978872384, 31.365373231416484]);
    assert.ok(xy && Math.hypot(xy[0] - 193412.215923, xy[1] - 585981.701027) < 0.001);
    const ll = crs?.toWgs84([193412.215923, 585981.701027]);
    assert.ok(ll && Math.hypot(ll[0] - 34.930693978872384, ll[1] - 31.365373231416484) < 1e-8);
  });

  it('keeps whole-extent operations at regional CRS centres while still marking them approximate', async () => {
    // Independent PROJ 9.3.0 / 9.8.1 extent-centre controls (#16114):
    // sub-regional operations outside their own area must not replace the
    // broader shift at the CRS centre. Round-trip caps reflect measured proj4js
    // inverse residuals on the released definitions (2978: 0.000016 m,
    // 25395: 0.002141 m, 23029: 0.001526 m, 24877: 0.004442 m).
    const rad = Math.PI / 180;
    const distanceMetres = (
      [lon1, lat1]: readonly [number, number, ...number[]],
      [lon2, lat2]: readonly [number, number, ...number[]],
    ) => {
      const h = Math.sin((lat2 - lat1) * rad / 2) ** 2
        + Math.cos(lat1 * rad) * Math.cos(lat2 * rad) * Math.sin((lon2 - lon1) * rad / 2) ** 2;
      return 2 * 6371008.8 * Math.asin(Math.min(1, Math.sqrt(h)));
    };
    const cases: ReadonlyArray<readonly [
      epsg: number, x: number, y: number, lon: number, lat: number, maxMetres: number, roundTripMax: number,
    ]> = [
      // EPSG:2978 IGN72 Nuku Hiva / UTM 7S: EPSG:1914 covers all three islands; EPSG:8848 (Nuku Hiva only) was 149.20 m off here.
      [2978, 623616.1034382964, 8988912.711398948, -139.87641362361418, -9.14450738984798, 0.01, 0.001],
      // EPSG:25395 Luzon 1911 / Philippines zone V: EPSG:1161 (17 m acc) covers centre; EPSG:1162 (Mindanao, 44 m acc) was 20.55 m off.
      [25395, 520841.77212147025, 1086381.904701225, 125.19139534414248, 9.823803487838891, 0.01, 0.005],
      // EPSG:23029 ED50 / UTM 29N: EPSG:1133 is 1.14 m from EPSG:1311 here; Portugal-only EPSG:15964 was 11.43 m off.
      [23029, 500000.0, 5457579.842747384, -9.00150870089638, 49.268967051264354, 2, 0.005],
      // EPSG:24877 PSAD56 / UTM 17S: EPSG:1201 is 9.29 m from EPSG:1208 here; Ecuador-only EPSG:3990 was 10.35 m off.
      [24877, 643514.9095169946, 9417887.645206926, -79.70719418441466, -5.268446526089225, 9.5, 0.01],
    ];
    for (const [epsg, x, y, lon, lat, maxMetres, roundTripMax] of cases) {
      const crs = await resolveCrs({ epsg });
      assert.ok(crs, `EPSG:${epsg} resolves`);
      assert.equal(crs.datumShift, 'helmert-approximation', `EPSG:${epsg} stays approximate`);
      const ll = crs.toWgs84([x, y]);
      assert.ok(ll, `EPSG:${epsg} transforms forward`);
      const error = distanceMetres(ll, [lon, lat]);
      assert.ok(error < maxMetres, `EPSG:${epsg} centre error ${error.toFixed(3)} m exceeds ${maxMetres} m`);
      const inverse = crs.fromWgs84([lon, lat]);
      assert.ok(inverse, `EPSG:${epsg} transforms inverse`);
      const inverseError = Math.hypot(inverse[0] - x, inverse[1] - y);
      assert.ok(inverseError < maxMetres, `EPSG:${epsg} inverse error ${inverseError.toFixed(3)} m exceeds ${maxMetres} m`);
      const back = crs.fromWgs84(ll);
      assert.ok(back, `EPSG:${epsg} round-trips`);
      const roundTripError = Math.hypot(back[0] - x, back[1] - y);
      assert.ok(roundTripError < roundTripMax, `EPSG:${epsg} round-trip error ${roundTripError.toFixed(6)} m exceeds ${roundTripMax} m`);
    }
  });
});
