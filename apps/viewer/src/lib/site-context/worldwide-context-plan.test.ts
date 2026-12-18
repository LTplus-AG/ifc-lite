/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { WORLDWIDE_CONTEXT_CATALOG } from '@ifc-lite/site-context';
import { deferred } from '@/test/race';
import proj4 from 'proj4';
import type { CoordinateInfo } from '@ifc-lite/geometry';
import { fixtureModel } from '@/test/store-fixture';
import { useViewerStore } from '@/store';
import { spatialReferenceFromIfc } from '@/lib/geo/ifc-spatial-reference';
import { regionalContextRequest } from '@/hooks/ingest/regionalContextDescriptor';
import { sampleTerrainGroundGrid } from '@/hooks/ingest/regionalContextClient';
import { siteContextSpatialReference } from '@/lib/site-context/site-context-model';
import type { SiteContextModelInfo } from '@/store/slices/siteContextSlice';
import {
  boundsAroundWgs84,
  buildElevationRequestFile,
  buildFootprintRequestFile,
  clearWorldwideContextPlanCache,
  extractTerrainGroundGrid,
} from './worldwide-context-plan';
import * as worldwideContextPlan from './worldwide-context-plan';
import { canFreezeContextModel } from './site-context-freeze-export';

test('worldwide request builders produce canonical IfcLiteContextSource descriptors', async () => {
  const bounds = boundsAroundWgs84(139.767, 35.681, 500);
  assert.ok(bounds[0] < bounds[2]);
  assert.ok(bounds[1] < bounds[3]);

  const elevFile = buildElevationRequestFile(bounds);
  const elevReq = regionalContextRequest(JSON.parse(await elevFile.text()));
  assert.deepEqual(elevReq, { provider: 'copernicus-pilot', bounds });

  const dutchBounds: [number, number, number, number] = [120600, 487100, 120800, 487300];
  const bagFile = worldwideContextPlan.buildThreeDBagAreaRequestFile(dutchBounds);
  assert.deepEqual(regionalContextRequest(JSON.parse(await bagFile.text())), { provider: '3dbag-area', bounds: dutchBounds });
  assert.throws(() => regionalContextRequest({
    type: 'IfcLiteContextSource', version: 1, provider: '3dbag-area', bounds: dutchBounds, endpoint: 'https://example.com',
  }), /3DBAG area descriptor/);

  const fpFile = buildFootprintRequestFile(bounds, 'EPSG:32654');
  const fpReq = regionalContextRequest(JSON.parse(await fpFile.text()));
  assert.deepEqual(fpReq, { provider: 'prepared-footprints', bounds, targetCrs: 'EPSG:32654' });

  const fp3dFile = buildFootprintRequestFile(bounds, 'EPSG:32654', 'estimated');
  const fp3dReq = regionalContextRequest(JSON.parse(await fp3dFile.text()));
  assert.deepEqual(fp3dReq, { provider: 'prepared-footprints', bounds, targetCrs: 'EPSG:32654', massing: 'estimated' });

  const groundGrid = { minE: 458000, minN: 5438000, maxE: 459000, maxN: 5439000, cols: 2, rows: 2, heights: [110, 111, 112, 113], verticalCrs: 'EPSG:3855' };
  const fpSeatedFile = buildFootprintRequestFile(bounds, 'EPSG:32632', 'estimated', groundGrid);
  const fpSeatedReq = regionalContextRequest(JSON.parse(await fpSeatedFile.text()));
  assert.deepEqual(fpSeatedReq, { provider: 'prepared-footprints', bounds, targetCrs: 'EPSG:32632', massing: 'estimated', groundGrid });

  assert.throws(() => regionalContextRequest({
    type: 'IfcLiteContextSource', version: 1, provider: 'prepared-footprints', bounds, targetCrs: 'EPSG:32632',
    groundGrid: { ...groundGrid, heights: [110] },
  }), /ground grid/i);

  clearWorldwideContextPlanCache();
});

test('the rotated project centre selects native IGN datasets only with declared IGN69 heights', async () => {
  const original = useViewerStore.getState().models;
  const crs = 'EPSG:2154';
  proj4.defs(crs, '+proj=lcc +lat_0=46.5 +lon_0=3 +lat_1=49 +lat_2=44 +x_0=700000 +y_0=6600000 +ellps=GRS80 +units=m');
  const bounds = { min: { x: 10, y: 0, z: -30 }, max: { x: 30, y: 12, z: -10 } };
  const coordinateInfo: CoordinateInfo = {
    shiftedBounds: bounds, originalBounds: bounds, originShift: { x: 0, y: 0, z: 0 }, hasLargeCoordinates: false,
  };
  const base = fixtureModel('paris');
  const model = (verticalDatum?: string) => ({
    ...base,
    geometryResult: { meshes: [], totalVertices: 0, totalTriangles: 0, coordinateInfo },
    spatialReference: spatialReferenceFromIfc({
      coordinateInfo, lengthUnitScale: 1,
      projectedCRS: { id: 3, name: crs, mapUnitScale: 1, verticalDatum },
      mapConversion: { id: 1, sourceCRS: 2, targetCRS: 3, eastings: 653210, northings: 6862010, orthogonalHeight: 35,
        xAxisAbscissa: 0.8, xAxisOrdinate: 0.6, scale: 1 },
    }),
  });
  try {
    useViewerStore.setState({ models: new Map([[base.id, model('IGN69')]]) });
    const planned = await worldwideContextPlan.resolveWorldwideContextPlan(base.id, 100);
    // 20 m along both local axes -> E+4, N+28 in Lambert-93.
    assert.deepEqual(planned?.layers.map(layer => [layer.kind, layer.dataset.datasetId, layer.bounds]), [
      ['terrain', 'rge-alti', [653114, 6861938, 653314, 6862138]],
      ['buildings', 'bd-topo-buildings', [653114, 6861938, 653314, 6862138]],
    ]);
    useViewerStore.setState({ models: new Map([[base.id, model()]]) });
    const unknownHeight = await worldwideContextPlan.resolveWorldwideContextPlan(base.id, 100);
    assert.equal(unknownHeight?.verticalCrs, null);
    // #14151: offer an explicit declaration for the native survey datum or global terrain datum.
    assert.deepEqual(unknownHeight?.heightReferences, ['EPSG:5720', 'EPSG:3855']);
    assert.deepEqual(unknownHeight?.layers, []);
    assert.deepEqual(unknownHeight?.streetscape, [
      { provider: 'france', bounds: [653114, 6861938, 653314, 6862138] },
    ]);
  } finally {
    useViewerStore.setState({ models: original });
    clearWorldwideContextPlanCache();
  }
});

test('freeze guard permits offline packaging only when every source allows offline, export, and cache', () => {
  const makeInfo = (
    offline: 'allow' | 'unknown' | 'deny',
    exp: 'allow' | 'unknown' | 'deny',
    cache: 'allow' | 'unknown' | 'deny' = 'allow',
  ): SiteContextModelInfo => ({
    kind: 'terrain',
    complete: true,
    origin: [0, 0, 0],
    attribution: [],
    issues: [],
    heightAssumed: false,
    snapshot: {
      frame: { crs: 'EPSG:32654', verticalCrs: 'EPSG:3855', origin: [0, 0, 0], axes: 'east-north-up', unit: 'metre' },
      coverage: { status: 'complete', requestedExtent: null, receivedExtent: null, reasons: [] },
      sources: [{
        id: 'src',
        providerId: 'copernicus',
        datasetId: 'dsm',
        release: '2024',
        frame: { crs: 'EPSG:4326', verticalCrs: 'EPSG:3855', horizontalUnitToMetres: null, verticalUnitToMetres: 1, axes: ['east', 'north', 'up'] },
        operation: { kind: 'converted', description: 'test', accuracyMetres: null },
        rights: { display: 'allow', analysis: 'allow', export: exp, offline, cache },
        provenance: {},
      }],
    },
  });
  assert.equal(canFreezeContextModel(makeInfo('allow', 'allow', 'allow')), true);
  assert.equal(canFreezeContextModel(makeInfo('unknown', 'allow', 'allow')), false);
  assert.equal(canFreezeContextModel(makeInfo('allow', 'deny', 'allow')), false);
  assert.equal(canFreezeContextModel(makeInfo('allow', 'allow', 'unknown')), false);
  assert.equal(canFreezeContextModel(makeInfo('allow', 'allow', 'deny')), false);
  assert.equal(canFreezeContextModel(undefined), false);
});

test('extractTerrainGroundGrid selects the spatially containing and complete grid in targetCrs (#13908)', () => {
  const makeTerrainModel = (
    id: string,
    minE: number,
    minN: number,
    spanE: number,
    spanN: number,
    height: number,
    complete: boolean,
  ) => {
    const spatialReference = siteContextSpatialReference(
      { origin: [minE, minN, height], crs: 'EPSG:32632', verticalCrs: 'EPSG:3855' },
      'terrain',
      false,
    );
    const model = {
      ...fixtureModel(id),
      spatialReference,
      geometryResult: {
        meshes: [{
          expressId: 1,
          positions: new Float32Array([
            0, 0, 0,
            spanE, 0, 0,
            spanE, 0, -spanN,
            0, 0, -spanN,
          ]),
          normals: new Float32Array([0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1, 0]),
          indices: new Uint32Array([0, 1, 2, 0, 2, 3]),
          color: [0.6, 0.6, 0.6, 1] as [number, number, number, number],
        }],
        totalTriangles: 2,
        totalVertices: 4,
        coordinateInfo: {
          originShift: { x: 0, y: 0, z: 0 },
          originalBounds: { min: { x: 0, y: 0, z: -spanN }, max: { x: spanE, y: 0, z: 0 } },
          shiftedBounds: { min: { x: 0, y: 0, z: -spanN }, max: { x: spanE, y: 0, z: 0 } },
          hasLargeCoordinates: false,
        },
      },
    };
    const info: SiteContextModelInfo = {
      kind: 'terrain',
      attribution: [],
      issues: [],
      complete,
      origin: [minE, minN, height],
    };
    return { model, info };
  };

  try {
    const west = makeTerrainModel('t-west', 400_000, 5_200_000, 500, 500, 100, true);
    const east = makeTerrainModel('t-east', 450_000, 5_250_000, 500, 500, 250, true);
    useViewerStore.setState({
      models: new Map([['t-west', west.model], ['t-east', east.model]]),
      siteContextModels: new Map([['t-west', west.info], ['t-east', east.info]]),
    });

    const eastGrid = extractTerrainGroundGrid('EPSG:32632', 4, [450_250, 5_250_250]);
    assert.ok(eastGrid);
    assert.equal(eastGrid.minE, 450_000);
    assert.equal(eastGrid.heights[0], 250);

    const remoteGrid = extractTerrainGroundGrid('EPSG:32632', 4, [499_000, 5_299_000]);
    assert.equal(remoteGrid, null);

    // Overlapping grids containing targetPoint: complete wins over partial even when partial has smaller area;
    // among complete grids, smaller area wins.
    const partialSmall = makeTerrainModel('t-partial', 450_100, 5_250_100, 200, 200, 111, false);
    const completeSmall = makeTerrainModel('t-complete-small', 450_050, 5_250_050, 300, 300, 333, true);
    useViewerStore.setState({
      models: new Map([
        ['t-partial', partialSmall.model],
        ['t-east', east.model],
        ['t-complete-small', completeSmall.model],
      ]),
      siteContextModels: new Map([
        ['t-partial', partialSmall.info],
        ['t-east', east.info],
        ['t-complete-small', completeSmall.info],
      ]),
    });

    const preferredGrid = extractTerrainGroundGrid('EPSG:32632', 4, [450_200, 5_250_200]);
    assert.ok(preferredGrid);
    assert.equal(preferredGrid.minE, 450_050);
    assert.equal(preferredGrid.heights[0], 333);
  } finally {
    useViewerStore.setState({ models: new Map(), siteContextModels: new Map() });
  }
});

test('extractTerrainGroundGrid leaves terrain gaps null without fabrication and rejects partial terrain (#13908)', () => {
  const spatialReference = siteContextSpatialReference(
    { origin: [450_000, 5_250_000, 0], crs: 'EPSG:32632', verticalCrs: 'EPSG:3855' },
    'terrain',
    false,
  );
  const patchModel = {
    ...fixtureModel('t-patches'),
    spatialReference,
    geometryResult: {
      meshes: [{
        expressId: 1,
        // West patch: [0..100] at Z=100; East patch: [300..400] at Z=200; Gap: [100..300].
        positions: new Float32Array([
          0, 100, 0,
          100, 100, 0,
          100, 100, -100,
          0, 100, -100,
          300, 200, 0,
          400, 200, 0,
          400, 200, -100,
          300, 200, -100,
        ]),
        normals: new Float32Array(8 * 3).fill(0),
        indices: new Uint32Array([0, 1, 2, 0, 2, 3, 4, 5, 6, 4, 6, 7]),
        color: [0.6, 0.6, 0.6, 1] as [number, number, number, number],
      }],
      totalTriangles: 4,
      totalVertices: 8,
      coordinateInfo: {
        originShift: { x: 0, y: 0, z: 0 },
        originalBounds: { min: { x: 0, y: 100, z: -100 }, max: { x: 400, y: 200, z: 0 } },
        shiftedBounds: { min: { x: 0, y: 100, z: -100 }, max: { x: 400, y: 200, z: 0 } },
        hasLargeCoordinates: false,
      },
    },
  };

  try {
    const completeInfo: SiteContextModelInfo = {
      kind: 'terrain',
      attribution: [],
      issues: [],
      complete: true,
      origin: [450_000, 5_250_000, 0],
    };
    useViewerStore.setState({
      models: new Map([['t-patches', patchModel]]),
      siteContextModels: new Map([['t-patches', completeInfo]]),
    });

    assert.equal(extractTerrainGroundGrid('EPSG:32632', 9, [450_200, 5_250_050]), null);

    const grid = extractTerrainGroundGrid('EPSG:32632', 9, [450_050, 5_250_050]);
    assert.ok(grid);
    // cols=9 across [0..400] puts col=0,1,2 at x=0,50,100 (100m), col=3,4,5 at gap x=150,200,250 (null), col=6,7,8 at x=300,350,400 (200m).
    assert.equal(grid.heights[0], 100);
    assert.equal(grid.heights[2], 100);
    assert.equal(grid.heights[4], null);
    assert.equal(grid.heights[6], 200);
    assert.equal(grid.heights[8], 200);

    useViewerStore.setState({
      models: new Map([['t-patches', patchModel]]),
      siteContextModels: new Map([['t-patches', { ...completeInfo, complete: false }]]),
    });
    assert.equal(extractTerrainGroundGrid('EPSG:32632', 9, [450_050, 5_250_050]), null);

    useViewerStore.setState({
      models: new Map([['t-patches', patchModel]]),
      siteContextModels: new Map([['t-patches', {
        ...completeInfo,
        snapshot: {
          frame: { crs: 'EPSG:32632', verticalCrs: 'EPSG:3855', origin: [450_000, 5_250_000, 0], axes: 'east-north-up', unit: 'metre' },
          sources: [],
          coverage: { status: 'partial', requestedExtent: null, receivedExtent: null, reasons: ['gap'] },
        },
      }]]),
    });
    assert.equal(extractTerrainGroundGrid('EPSG:32632', 9, [450_050, 5_250_050]), null);
  } finally {
    useViewerStore.setState({ models: new Map(), siteContextModels: new Map() });
  }
});

test('extractTerrainGroundGrid blocks interpolation across sub-cell terrain gaps even when all 144 nodes are finite (#13908)', () => {
  const spatialReference = siteContextSpatialReference(
    { origin: [450_000, 5_250_000, 0], crs: 'EPSG:32632', verticalCrs: 'EPSG:3855' },
    'terrain',
    false,
  );
  const subCellGapModel = {
    ...fixtureModel('t-subcell-gap'),
    spatialReference,
    geometryResult: {
      meshes: [{
        expressId: 1,
        // West patch: X=0..190 at Z=100; East patch: X=210..400 at Z=200; Gap X=190..210 lies between col 5 and col 6 of a 12x12 grid.
        positions: new Float32Array([
          0, 100, 0,
          190, 100, 0,
          190, 100, -100,
          0, 100, -100,
          210, 200, 0,
          400, 200, 0,
          400, 200, -100,
          210, 200, -100,
        ]),
        normals: new Float32Array(8 * 3).fill(0),
        indices: new Uint32Array([0, 1, 2, 0, 2, 3, 4, 5, 6, 4, 6, 7]),
        color: [0.6, 0.6, 0.6, 1] as [number, number, number, number],
      }],
      totalTriangles: 4,
      totalVertices: 8,
      coordinateInfo: {
        originShift: { x: 0, y: 0, z: 0 },
        originalBounds: { min: { x: 0, y: 100, z: -100 }, max: { x: 400, y: 200, z: 0 } },
        shiftedBounds: { min: { x: 0, y: 100, z: -100 }, max: { x: 400, y: 200, z: 0 } },
        hasLargeCoordinates: false,
      },
    },
  };

  try {
    useViewerStore.setState({
      models: new Map([['t-subcell-gap', subCellGapModel]]),
      siteContextModels: new Map([['t-subcell-gap', {
        kind: 'terrain',
        attribution: [],
        issues: [],
        complete: true,
        origin: [450_000, 5_250_000, 0],
      }]]),
    });

    assert.equal(extractTerrainGroundGrid('EPSG:32632', 12, [450_200, 5_250_050]), null);

    const grid = extractTerrainGroundGrid('EPSG:32632', 12, [450_050, 5_250_050]);
    assert.ok(grid);
    assert.equal(grid.heights.length, 144);
    assert.equal(grid.heights.every((h) => h !== null), true);
    assert.equal(sampleTerrainGroundGrid(grid, 450_050, 5_250_050), 100);
    assert.equal(sampleTerrainGroundGrid(grid, 450_350, 5_250_050), 200);
    assert.equal(sampleTerrainGroundGrid(grid, 450_200, 5_250_050), null);
  } finally {
    useViewerStore.setState({ models: new Map(), siteContextModels: new Map() });
  }
});

test('buildWorldwideLayerFile forwards projectedCenter and refuses terrain missing verticalCrs', async () => {
  const spatialReference = siteContextSpatialReference(
    { origin: [450_000, 5_250_000, 0], crs: 'EPSG:32632', verticalCrs: 'EPSG:3855' },
    'terrain',
    false,
  );
  const noVerticalRef = siteContextSpatialReference(
    { origin: [400_000, 5_200_000, 0], crs: 'EPSG:32632', verticalCrs: null },
    'terrain',
    false,
  );
  const makeTerrain = (id: string, ref: ReturnType<typeof siteContextSpatialReference>, ox: number, oy: number) => ({
    ...fixtureModel(id),
    spatialReference: ref,
    geometryResult: {
      meshes: [{
        expressId: 1,
        positions: new Float32Array([0, 0, 0, 500, 0, 0, 500, 0, -500, 0, 0, -500]),
        normals: new Float32Array([0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1, 0]),
        indices: new Uint32Array([0, 1, 2, 0, 2, 3]),
        color: [0.6, 0.6, 0.6, 1] as [number, number, number, number],
      }],
      totalTriangles: 2,
      totalVertices: 4,
      coordinateInfo: {
        originShift: { x: 0, y: 0, z: 0 },
        originalBounds: { min: { x: 0, y: 0, z: -500 }, max: { x: 500, y: 0, z: 0 } },
        shiftedBounds: { min: { x: 0, y: 0, z: -500 }, max: { x: 500, y: 0, z: 0 } },
        hasLargeCoordinates: false,
      },
    },
    info: { kind: 'terrain' as const, attribution: [], issues: [], complete: true, origin: [ox, oy, 0] as [number, number, number] },
  });
  const east = makeTerrain('t-east-layer', spatialReference, 450_000, 5_250_000);
  const westNoVert = makeTerrain('t-west-novert', noVerticalRef, 400_000, 5_200_000);
  const fpDataset = WORLDWIDE_CONTEXT_CATALOG.datasets.find((d) => d.adapterId === 'footprint-preview-v1');
  assert.ok(fpDataset);

  try {
    useViewerStore.setState({
      models: new Map([['t-west-novert', westNoVert], ['t-east-layer', east]]),
      siteContextModels: new Map([['t-west-novert', westNoVert.info], ['t-east-layer', east.info]]),
    });
    const file = worldwideContextPlan.buildWorldwideLayerFile(
      { kind: 'buildings', dataset: fpDataset, bounds: [8.3, 47.4, 8.31, 47.41] },
      'EPSG:32632',
      'estimated',
      [450_250, 5_250_250],
    );
    const req = regionalContextRequest(JSON.parse(await file.text()));
    assert.equal(req.provider, 'prepared-footprints');
    assert.equal(req.groundGrid?.minE, 450_000);
    assert.equal(req.groundGrid?.verticalCrs, 'EPSG:3855');

    assert.throws(
      () => worldwideContextPlan.buildWorldwideLayerFile(
        { kind: 'buildings', dataset: fpDataset, bounds: [8.3, 47.4, 8.31, 47.41] },
        'EPSG:32632',
        'estimated',
        [400_250, 5_200_250],
      ),
      /complete terrain in the project’s coordinate system/,
    );
  } finally {
    useViewerStore.setState({ models: new Map(), siteContextModels: new Map() });
  }
});

test('reopening a Dutch plan retries the failed relay at the original probe deadline (#13877)', async t => {
  const original = useViewerStore.getState().models;
  const crs = 'EPSG:32631';
  const bounds = { min: { x: 0, y: 0, z: 0 }, max: { x: 0, y: 0, z: 0 } };
  const coordinateInfo: CoordinateInfo = {
    shiftedBounds: bounds, originalBounds: bounds, originShift: { x: 0, y: 0, z: 0 }, hasLargeCoordinates: false,
  };
  const base = fixtureModel('canal');
  // The Node runner disables datum grids. Locate the site in UTM and verify
  // capability refresh independently of admission into RD New.
  const [eastings, northings] = proj4('EPSG:4326', crs, [4.884, 52.373]);
  const model = {
    ...base, geometryResult: { meshes: [], totalVertices: 0, totalTriangles: 0, coordinateInfo },
    spatialReference: spatialReferenceFromIfc({
      coordinateInfo, lengthUnitScale: 1,
      projectedCRS: { id: 3, name: crs, mapUnitScale: 1, verticalDatum: 'NAP' },
      mapConversion: { id: 1, sourceCRS: 2, targetCRS: 3, eastings, northings,
        orthogonalHeight: 1, xAxisAbscissa: 1, xAxisOrdinate: 0, scale: 1 },
    }),
  };
  let now = Date.now();
  t.mock.method(Date, 'now', () => now);
  const probe = t.mock.method(globalThis, 'fetch', async () => new Response(null, { status: 503 }));
  const subscribe = (fn: () => void) => worldwideContextPlan.subscribeWorldwideContextPlan(base.id, 100, fn);
  const current = () => worldwideContextPlan.getWorldwideContextPlanSnapshot(base.id, 100);
  try {
    useViewerStore.setState({ models: new Map([[base.id, model]]) });
    const first = deferred();
    const stop = subscribe(first.resolve);
    await first.promise;
    assert.equal(probe.mock.callCount(), 1);
    assert.equal(current()?.layers.some(layer => layer.dataset.adapterId === 'ahn4-dtm-05m-v1'), false);
    now += 59_999;
    subscribe(() => assert.fail('removed listener'))();
    assert.equal(probe.mock.callCount(), 1);
    probe.mock.mockImplementation(async () => Response.json({ capability: 'dutch-ahn-relay', revision: 1 }));
    now++;
    const ready = deferred();
    const unsubscribe = subscribe(ready.resolve);
    stop();
    assert.equal(current(), null);
    await ready.promise;
    unsubscribe();
    assert.equal(probe.mock.callCount(), 2);
    assert.equal(probe.mock.calls[1].arguments[0], '/api/context/dutch-ahn');
    assert.ok(current());
  } finally {
    useViewerStore.setState({ models: original });
    clearWorldwideContextPlanCache();
  }
});

test('Maastricht municipal overlap and capped 500 m plan requests (#13883)', async () => {
  const original = useViewerStore.getState().models;
  const crs = 'EPSG:32631';
  proj4.defs('EPSG:2154', '+proj=lcc +lat_1=49 +lat_2=44 +lat_0=46.5 +lon_0=3 +x_0=700000 +y_0=6600000 +ellps=GRS80 +units=m');
  const bounds = { min: { x: 0, y: 0, z: 0 }, max: { x: 0, y: 0, z: 0 } };
  const coordinateInfo: CoordinateInfo = {
    shiftedBounds: bounds, originalBounds: bounds, originShift: { x: 0, y: 0, z: 0 }, hasLargeCoordinates: false,
  };
  const base = fixtureModel('maastricht');
  const locate = async (lon: number, lat: number) => {
    const [eastings, northings] = proj4('EPSG:4326', crs, [lon, lat]);
    const model = {
      ...base, geometryResult: { meshes: [], totalVertices: 0, totalTriangles: 0, coordinateInfo },
      spatialReference: spatialReferenceFromIfc({
        coordinateInfo, lengthUnitScale: 1, projectedCRS: { id: 3, name: crs, mapUnitScale: 1 },
        mapConversion: { id: 1, sourceCRS: 2, targetCRS: 3, eastings, northings,
          orthogonalHeight: 1, xAxisAbscissa: 1, xAxisOrdinate: 0, scale: 1 },
      }),
    };
    useViewerStore.setState({ models: new Map([[base.id, model]]) });
    return worldwideContextPlan.resolveWorldwideContextPlan(base.id, 500);
  };
  try {
    const plan = await locate(5.69, 50.85);
    const france = plan?.streetscape.find(query => query.provider === 'france');
    assert.ok(plan && france);
    assert.ok(WORLDWIDE_CONTEXT_CATALOG.datasets.some(dataset => dataset.adapterId === 'bgt-context-v1'
      && dataset.coverage.bounds.some(([w, s, e, n]) => w <= plan.lon && plan.lon <= e && s <= plan.lat && plan.lat <= n)));
    assert.equal(france.limitedRadius, 450);
    assert.equal(france.bounds[2] - france.bounds[0], 900);
    const berlin = await locate(13.4, 52.52);
    const local = berlin?.streetscape.find(query => query.provider === 'berlin');
    assert.ok(berlin && local);
    assert.equal(local.limitedRadius, 240);
    assert.deepEqual(local.bounds, boundsAroundWgs84(berlin.lon, berlin.lat, 240));
  } finally {
    useViewerStore.setState({ models: original });
    clearWorldwideContextPlanCache();
  }
});
