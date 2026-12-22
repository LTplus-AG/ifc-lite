/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';
import { configureCrsLoaders } from '@ifc-lite/geo';
import { WORLDWIDE_CONTEXT_CATALOG } from '@ifc-lite/site-context';
import { datumGrid, WESTERTOREN } from '@/test/datum-grid';
import proj4 from 'proj4';
import { deferred } from '@/test/race';
import { writeArrayBuffer } from 'geotiff';
import type { CoordinateInfo } from '@ifc-lite/geometry';
import { fixtureModel } from '@/test/store-fixture';
import { useViewerStore } from '@/store';
import { spatialReferenceFromIfc } from '@/lib/geo/ifc-spatial-reference';
import { regionalContextRequest } from '@/hooks/ingest/regionalContextDescriptor';
import { sampleTerrainGroundGrid } from '@/hooks/ingest/regionalContextClient';
import { siteContextSpatialReference } from '@/lib/site-context/site-context-model';
import type { SiteContextModelInfo } from '@/store/slices/siteContextSlice';
import {
  buildElevationRequestFile,
  buildFootprintRequestFile,
  clearWorldwideContextPlanCache,
  extractTerrainGroundGrid,
} from './worldwide-context-plan';
import * as worldwideContextPlan from './worldwide-context-plan';
import { canFreezeContextModel } from './site-context-freeze-export';

type Point = readonly [number, number];
type Bounds = CoordinateInfo['shiftedBounds'];
const ORIGIN: Bounds = { min: { x: 0, y: 0, z: 0 }, max: { x: 0, y: 0, z: 0 } };

/** A model placed by an IfcMapConversion; without `bounds` its centre is exactly `at`. */
function placedModel(id: string, crs: string, at: Point, verticalDatum?: string, bounds = ORIGIN, axis: Point = [1, 0]) {
  const coordinateInfo: CoordinateInfo = {
    shiftedBounds: bounds, originalBounds: bounds, originShift: { x: 0, y: 0, z: 0 }, hasLargeCoordinates: false,
  };
  return {
    ...fixtureModel(id),
    geometryResult: { meshes: [], totalVertices: 0, totalTriangles: 0, coordinateInfo },
    spatialReference: spatialReferenceFromIfc({
      coordinateInfo, lengthUnitScale: 1,
      projectedCRS: { id: 3, name: crs, mapUnitScale: 1, verticalDatum },
      mapConversion: { id: 1, sourceCRS: 2, targetCRS: 3, eastings: at[0], northings: at[1], orthogonalHeight: 35,
        xAxisAbscissa: axis[0], xAxisOrdinate: axis[1], scale: 1 },
    }),
  };
}

const showOnly = (model: ReturnType<typeof placedModel>) => useViewerStore.setState({ models: new Map([[model.id, model]]) });

async function planFor(model: ReturnType<typeof placedModel>, radius: number) {
  showOnly(model);
  const planned = await worldwideContextPlan.resolveWorldwideContextPlan(model.id, radius);
  assert.ok(planned);
  return planned;
}

const summary = (planned: worldwideContextPlan.WorldwideContextPlanResult | null) =>
  planned?.layers.map(layer => [layer.kind, layer.dataset.datasetId, layer.approximatePreview ?? false]);
const APPROXIMATE_ONLY = [
  ['terrain', 'copernicus-dsm-30m', true],
  ['buildings', 'overture-footprints-preview', true],
];

/** Put the store, the plan cache and the projection loaders back after the test. */
function restoreAfter(t: TestContext) {
  const { models } = useViewerStore.getState();
  const loaders = configureCrsLoaders({});
  configureCrsLoaders(loaders);
  t.after(() => {
    configureCrsLoaders(loaders);
    useViewerStore.setState({ models });
    clearWorldwideContextPlanCache();
  });
}

/** Subscribe as the panel does, check that no settled plan is reused, and wait for the result. */
async function planAsNewSubscriber(modelId: string, radius: number) {
  const key = worldwideContextPlan.worldwideContextPlanKey(modelId, radius);
  const settled = deferred();
  const stop = worldwideContextPlan.subscribeWorldwideContextPlan(modelId, radius, settled.resolve, key);
  assert.equal(worldwideContextPlan.getWorldwideContextPlanStatus(key), 'pending', 'no settled plan is reused');
  await settled.promise;
  stop();
  return {
    status: worldwideContextPlan.getWorldwideContextPlanStatus(key),
    value: worldwideContextPlan.getWorldwideContextPlanSnapshot(modelId, radius, key),
  };
}

test('worldwide request builders produce canonical IfcLiteContextSource descriptors', async () => {
  const bounds: [number, number, number, number] = [139.761, 35.676, 139.773, 35.686];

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
  const bounds = { min: { x: 10, y: 0, z: -30 }, max: { x: 30, y: 12, z: -10 } };
  const base = fixtureModel('paris');
  const model = (verticalDatum?: string) =>
    placedModel(base.id, 'EPSG:2154', [653210, 6862010], verticalDatum, bounds, [0.8, 0.6]);
  try {
    useViewerStore.setState({ models: new Map([[base.id, model('IGN69')]]) });
    const planned = await worldwideContextPlan.resolveWorldwideContextPlan(base.id, 100);
    // 20 m along both local axes -> E+4, N+28 in Lambert-93, so the centre is 653214, 6862038.
    // The 100 m around it is widened outward to the 100 m request grid.
    assert.deepEqual(planned?.layers.map(layer => [layer.kind, layer.dataset.datasetId, layer.bounds]), [
      ['terrain', 'rge-alti', [653100, 6861900, 653400, 6862200]],
      ['buildings', 'bd-topo-buildings', [653100, 6861900, 653400, 6862200]],
    ]);
    assert.equal(planned?.layers.some(layer => layer.approximatePreview), false, 'surveyed IGN layers are not approximate previews');

    // Unknown vertical datum: never selects measured IGN layers, never invents a datum,
    // and offers browser-direct approximate worldwide preview only.
    const noHeightModel = model();
    useViewerStore.setState({ models: new Map([[base.id, noHeightModel]]) });
    const unknownHeight = await worldwideContextPlan.resolveWorldwideContextPlan(base.id, 100);
    assert.equal(unknownHeight?.verticalCrs, null);
    assert.equal(useViewerStore.getState().models.get(base.id)?.spatialReference?.vertical, undefined, 'must not invent or edit model vertical datum');
    assert.equal(unknownHeight?.layers.some(layer => layer.dataset.adapterId === 'ign-france-v1'), false, 'measured IGN layers must remain refused without declared IGN69');
    assert.deepEqual(
      unknownHeight?.layers.map(layer => [layer.kind, layer.dataset.datasetId, layer.approximatePreview]),
      [
        ['terrain', 'copernicus-dsm-30m', true],
        ['buildings', 'overture-footprints-preview', true],
      ],
    );
    assert.deepEqual(unknownHeight?.streetscape, {
      queries: [{ provider: 'france', bounds: [653100, 6861900, 653400, 6862200] }], unplaced: [],
    });

    // Configured operator services still refuse unknown vertical datum.
    Object.assign(import.meta.env, {
      VITE_ELEVATION_SERVICE_URL: '/api/context/elevation',
      VITE_FOOTPRINT_SERVICE_URL: '/api/context/footprints',
    });
    clearWorldwideContextPlanCache();
    const configuredUnknown = await worldwideContextPlan.resolveWorldwideContextPlan(base.id, 100);
    assert.deepEqual(configuredUnknown?.layers, []);
    Object.assign(import.meta.env, { VITE_ELEVATION_SERVICE_URL: undefined, VITE_FOOTPRINT_SERVICE_URL: undefined });
    clearWorldwideContextPlanCache();

    // Mismatched vertical datum (LN02 in Paris) refuses the measured IGN datasets; the global terrain stands in, marked approximate.
    useViewerStore.setState({ models: new Map([[base.id, model('LN02')]]) });
    const mismatched = await worldwideContextPlan.resolveWorldwideContextPlan(base.id, 100);
    assert.equal(mismatched?.verticalCrs, 'EPSG:5728');
    assert.equal(mismatched?.layers.some(layer => layer.dataset.adapterId === 'ign-france-v1'), false);
    assert.deepEqual(
      mismatched?.layers.filter(layer => layer.kind === 'terrain').map(layer => [layer.dataset.datasetId, layer.approximatePreview]),
      [['copernicus-dsm-30m', true]],
    );
  } finally {
    Object.assign(import.meta.env, { VITE_ELEVATION_SERVICE_URL: undefined, VITE_FOOTPRINT_SERVICE_URL: undefined });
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

test('sampleTerrainGroundGrid interpolates between four different node heights', () => {
  const grid = { minE: 0, minN: 0, maxE: 200, maxN: 100, cols: 3, rows: 2, heights: [400, 440, 900, 500, 620, 900] };
  // fx = 0.25, fy = 0.4: south edge 400 + 0.25 * 40 = 410, north edge 500 + 0.25 * 120 = 530, then 410 + 0.4 * 120 = 458.
  assert.equal(sampleTerrainGroundGrid(grid, 25, 40)?.toFixed(9), '458.000000000');
});

test('extractTerrainGroundGrid interpolates node heights inside sloping triangles', () => {
  const positions = new Float32Array([0, 100, 0, 400, 140, 0, 400, 260, -400, 0, 180, -400]);
  const bounds = { min: { x: 0, y: 100, z: -400 }, max: { x: 400, y: 260, z: 0 } };
  const model = {
    ...fixtureModel('t-slope'),
    spatialReference: siteContextSpatialReference(
      { origin: [450_000, 5_250_000, 0], crs: 'EPSG:32632', verticalCrs: 'EPSG:3855' }, 'terrain', false),
    geometryResult: {
      meshes: [{
        expressId: 1, positions, normals: new Float32Array(12), indices: new Uint32Array([0, 1, 2, 0, 2, 3]),
        color: [0.6, 0.6, 0.6, 1] as [number, number, number, number],
      }],
      totalTriangles: 2,
      totalVertices: 4,
      coordinateInfo: { originShift: { x: 0, y: 0, z: 0 }, originalBounds: bounds, shiftedBounds: bounds, hasLargeCoordinates: false },
    },
  };
  try {
    useViewerStore.setState({
      models: new Map([['t-slope', model]]),
      siteContextModels: new Map([['t-slope', { kind: 'terrain', attribution: [], issues: [], complete: true, origin: [450_000, 5_250_000, 0] }]]),
    });
    const grid = extractTerrainGroundGrid('EPSG:32632', 5, [450_200, 5_250_200]);
    assert.ok(grid, 'the sloping terrain yields a ground grid');
    // Nodes are 100 m apart. Corners: SW 100, SE 140, NE 260, NW 180; the diagonal runs SW to NE.
    // 300 m east, 100 m north, in SW-SE-NE: 100 + 0.75 * (140 - 100) + 0.25 * (260 - 140) = 160.
    assert.equal(grid.heights[1 * 5 + 3], 160);
    // 100 m east, 300 m north, in SW-NE-NW: 100 + 0.75 * (180 - 100) + 0.25 * (260 - 180) = 180.
    assert.equal(grid.heights[3 * 5 + 1], 180);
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

    // Loaded approximate terrain (context-heights-approximate) forwards approximateHeights: true even without verticalCrs.
    const approxTerrain = makeTerrain('t-approx', noVerticalRef, 400_000, 5_200_000);
    const approxInfo: SiteContextModelInfo = {
      ...approxTerrain.info,
      issues: [{ code: 'context-heights-approximate', severity: 'warning', message: 'Approximate terrain' }],
    };
    useViewerStore.setState({
      models: new Map([['t-approx', approxTerrain]]),
      siteContextModels: new Map([['t-approx', approxInfo]]),
    });
    const approxFile = worldwideContextPlan.buildWorldwideLayerFile(
      { kind: 'buildings', dataset: fpDataset, bounds: [8.3, 47.4, 8.31, 47.41] },
      'EPSG:32632',
      'estimated',
      [400_250, 5_200_250],
    );
    const approxReq = regionalContextRequest(JSON.parse(await approxFile.text()));
    assert.equal(approxReq.provider, 'prepared-footprints');
    assert.equal(approxReq.groundGrid?.approximateHeights, true);

    // Plan-only (Flat 2D) skips terrain ground grid altogether.
    const planarFile = worldwideContextPlan.buildWorldwideLayerFile(
      { kind: 'buildings', dataset: fpDataset, bounds: [8.3, 47.4, 8.31, 47.41] },
      'EPSG:32632',
      'planar',
      [400_250, 5_200_250],
    );
    const planarReq = regionalContextRequest(JSON.parse(await planarFile.text()));
    assert.equal(planarReq.provider, 'prepared-footprints');
    assert.equal(planarReq.massing, 'planar');
    assert.equal(planarReq.groundGrid, undefined);

    // Standalone browser-direct 3D preview omits groundGrid when no terrain is loaded.
    useViewerStore.setState({ models: new Map(), siteContextModels: new Map() });
    const standaloneFile = worldwideContextPlan.buildWorldwideLayerFile(
      { kind: 'buildings', dataset: fpDataset, bounds: [8.3, 47.4, 8.31, 47.41] },
      'EPSG:32632',
      'estimated',
      [450_250, 5_250_250],
    );
    const standaloneReq = regionalContextRequest(JSON.parse(await standaloneFile.text()));
    assert.equal(standaloneReq.provider, 'prepared-footprints');
    assert.equal(standaloneReq.groundGrid, undefined);

    // Configured operator footprint service still requires a loaded measured terrain grid with verticalCrs.
    Object.assign(import.meta.env, { VITE_FOOTPRINT_SERVICE_URL: '/api/context/footprints' });
    assert.throws(
      () => worldwideContextPlan.buildWorldwideLayerFile(
        { kind: 'buildings', dataset: fpDataset, bounds: [8.3, 47.4, 8.31, 47.41] },
        'EPSG:32632',
        'estimated',
        [450_250, 5_250_250],
      ),
      /complete terrain in the project’s coordinate system/,
    );
  } finally {
    Object.assign(import.meta.env, { VITE_FOOTPRINT_SERVICE_URL: undefined });
    useViewerStore.setState({ models: new Map(), siteContextModels: new Map() });
  }
});

test('street plans ask the site’s own country, in capped boxes that do not give the position away (#13883)', async () => {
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
    // The French catalogue box holds Maastricht as well.
    const maastricht = await locate(5.69, 50.85);
    assert.ok(maastricht && WORLDWIDE_CONTEXT_CATALOG.datasets.some(dataset => dataset.adapterId === 'ign-france-v1'
      && dataset.coverage.bounds.some(([w, s, e, n]) => w <= maastricht.lon && maastricht.lon <= e && s <= maastricht.lat && maastricht.lat <= n)));
    assert.equal(maastricht.streetscape.queries.some(query => query.provider === 'france'), false);

    const requests = new Map<string, number>();
    for (let step = 0; step < 20; step++) {
      const site = await locate(4.8 + step * 0.0001, 45.75);
      const france = site?.streetscape.queries.find(query => query.provider === 'france');
      assert.ok(site && france);
      assert.equal(france.limitedRadius, 450);
      const [west, south, east, north] = france.bounds;
      assert.deepEqual([east - west, north - south], [1000, 1000]);
      const [x, y] = proj4('EPSG:4326', 'EPSG:2154', [site.lon, site.lat]);
      assert.ok(x - west >= 450 && east - x >= 450 && y - south >= 450 && north - y >= 450, 'the box reaches the stated radius');
      requests.set(france.bounds.join(), (requests.get(france.bounds.join()) ?? 0) + 1);
    }
    // 148 m of sites, eight metres apart, on a 100 m grid.
    assert.ok(requests.size <= 3, `${requests.size} different boxes`);
  } finally {
    useViewerStore.setState({ models: original });
    clearWorldwideContextPlanCache();
  }
});

test('a declared height system without measured terrain nearby gets the approximate worldwide layers', async t => {
  restoreAfter(t);
  // Lower Manhattan: no catalogued source has NAVD88 heights.
  const planned = await planFor(placedModel('new-york', 'EPSG:32618', [583960, 4507380], 'NAVD88'), 200);
  assert.equal(planned.verticalCrs, 'EPSG:5703');
  assert.deepEqual(summary(planned), APPROXIMATE_ONLY);
  assert.deepEqual(planned.unavailable, [], 'no detailed source was tried, so none failed');
});

test('request boxes stay the same when the project moves a few metres, and still hold the whole radius', async t => {
  restoreAfter(t);
  const cases: { crs: string; datum: string; radius: number; here: Point; nearby: Point; projected: boolean }[] = [
    { crs: 'EPSG:2154', datum: 'IGN69', radius: 100, here: [653214, 6862038], nearby: [653221, 6862033], projected: true },
    // On a grid line in both axes.
    { crs: 'EPSG:2154', datum: 'IGN69', radius: 200, here: [653200, 6862000], nearby: [653207, 6862009], projected: true },
    { crs: 'EPSG:3879', datum: 'N2000', radius: 200, here: [25496730, 6672940], nearby: [25496722, 6672951], projected: true },
    { crs: 'EPSG:32618', datum: 'NAVD88', radius: 200, here: [583960, 4507385], nearby: [583967, 4507392], projected: false },
  ];
  for (const { crs, datum, radius, here, nearby, projected } of cases) {
    const planned = await planFor(placedModel('site', crs, here, datum), radius);
    const moved = await planFor(placedModel('site', crs, nearby, datum), radius);
    const requests = ({ layers }: typeof planned) => layers.map(layer => [layer.dataset.datasetId, layer.bounds]);
    assert.notDeepEqual([planned.lon, planned.lat], [moved.lon, moved.lat]);
    assert.deepEqual(requests(planned), requests(moved), crs);
    assert.equal(planned.layers.some(layer => layer.dataset.frame.crs === crs), projected, `${crs}: which kind of box this case covers`);
    for (const layer of planned.layers) {
      const native = layer.dataset.frame.crs === crs;
      const [x, y] = native ? here : [planned.lon, planned.lat];
      const dy = native ? radius : radius / 111_320;
      const dx = native ? radius : dy / Math.cos((planned.lat * Math.PI) / 180);
      const [west, south, east, north] = layer.bounds;
      assert.ok(west <= x - dx && south <= y - dy && east >= x + dx && north >= y + dy, `${crs} ${layer.dataset.datasetId}: ${layer.bounds}`);
    }
  }
});

test('the width of a geographic request box says nothing about where the site lies inside its grid cell', async t => {
  restoreAfter(t);
  const boxes = new Map<string, Set<string>>();
  // Walk diagonally through more than one 0.001° × 0.002° cell of Lower Manhattan.
  for (let step = 0; step < 60; step += 1) {
    const { lon, lat, bounds } = await planFor(placedModel('site', 'EPSG:32618', [583960 + step * 3, 4507380 + step * 3], 'NAVD88'), 500);
    const cell = `${Math.floor(lon / 0.002)}/${Math.floor(lat / 0.001)}`;
    boxes.set(cell, (boxes.get(cell) ?? new Set()).add(bounds.join()));
  }
  assert.ok(boxes.size > 1, 'the walk crosses a cell border');
  for (const [cell, seen] of boxes) assert.equal(seen.size, 1, `cell ${cell} has one box: ${[...seen].join(' | ')}`);
});

test('a source at its size limit gets a box of exactly that size, centred on its grid cell', async t => {
  restoreAfter(t);
  // A box holding 500 m around the whole cell would be 1100 m wide; Berlin serves 1000 m.
  const planned = await planFor(placedModel('berlin', 'EPSG:25833', [391730, 5819960], 'DHHN2016'), 500);
  assert.deepEqual(planned.layers.map(layer => [layer.kind, layer.dataset.datasetId, layer.bounds]), [
    ['terrain', 'berlin-dgm1', [391250, 5819450, 392250, 5820450]],
    ['buildings', 'berlin-lod2', [391250, 5819450, 392250, 5820450]],
  ]);
});

test('loading a site at several radii gives away no more than its 100 m cell', async t => {
  restoreAfter(t);
  const berlinBoxes = async ([e, n]: Point) => Promise.all([100, 300, 500].map(async radius =>
    (await planFor(placedModel('berlin', 'EPSG:25833', [e, n], 'DHHN2016'), radius)).layers.map(layer => layer.bounds)));
  // Both grid lines of the cell, the two sides of its middle, and its far corner.
  const cell: Point[] = [[391700, 5819900], [391700, 5819960], [391749, 5819949], [391750, 5819950], [391799, 5819999]];
  const first = await berlinBoxes(cell[0]);
  const wide = [391400, 5819600, 392100, 5820300];
  const limit = [391250, 5819450, 392250, 5820450];
  assert.deepEqual(first.slice(1), [[wide, wide], [limit, limit]]);
  for (const point of cell) assert.deepEqual(await berlinBoxes(point), first, point.join());
  assert.notDeepEqual(await berlinBoxes([391800, 5819950]), first, 'the next cell has its own boxes');
});

test('Copernicus and Overture stay marked as approximate behind an operator service', async t => {
  restoreAfter(t);
  t.after(() => Object.assign(import.meta.env, { VITE_ELEVATION_SERVICE_URL: undefined, VITE_FOOTPRINT_SERVICE_URL: undefined }));
  Object.assign(import.meta.env, {
    VITE_ELEVATION_SERVICE_URL: '/api/context/elevation',
    VITE_FOOTPRINT_SERVICE_URL: '/api/context/footprints',
  });
  assert.deepEqual(summary(await planFor(placedModel('new-york', 'EPSG:32618', [583960, 4507380], 'EPSG:3855'), 200)), APPROXIMATE_ONLY);
  // Measured sources still come first.
  assert.deepEqual(summary(await planFor(placedModel('paris', 'EPSG:2154', [653214, 6862038], 'IGN69'), 200)),
    [['terrain', 'rge-alti', false], ['buildings', 'bd-topo-buildings', false]]);
});

test('Helsinki terrain is planned up to its size limit, and the approximate terrain beyond it', async t => {
  restoreAfter(t);
  const model = placedModel('helsinki', 'EPSG:3879', [25496730, 6672940], 'N2000');
  const within = await planFor(model, 200);
  assert.deepEqual(within.layers.find(layer => layer.kind === 'terrain')?.bounds, [25496500, 6672700, 25497000, 6673200]);
  assert.deepEqual(summary(within), [['terrain', 'elevation-model', false], APPROXIMATE_ONLY[1]]);

  const beyond = await planFor(model, 300);
  assert.deepEqual(summary(beyond), APPROXIMATE_ONLY);
  assert.deepEqual(beyond.unavailable, [], 'a radius the source does not serve is not a failure');
});

test('French sources planned in Luxembourg are only a coverage hint', async t => {
  restoreAfter(t);
  // Luxembourg City lies in the box of the French catalogue entries but not in France.
  const planned = await planFor(placedModel('luxembourg', 'EPSG:25832', [292670, 5499227], 'IGN69'), 100);
  const french = planned.layers.filter(layer => layer.dataset.adapterId === 'ign-france-v1');
  assert.deepEqual(french.map(layer => [layer.kind, layer.dataset.coverage.confidence]), [['terrain', 'hint'], ['buildings', 'hint']]);
});

test('a source that cannot be placed is reported, replaced by the approximate layer, and tried again', async t => {
  restoreAfter(t);
  const warned = t.mock.method(console, 'warn', () => {});
  // 3DBAG needs RD New, which is refused without its datum grid. This one covers
  // the Netherlands and shifts nothing, which is enough to admit the projection.
  const grid = writeArrayBuffer(new Float32Array(8), {
    width: 2, height: 2, SamplesPerPixel: [2],
    ModelPixelScale: [3, 3, 0], ModelTiepoint: [0, 0, 0, 3, 54, 0], GeographicTypeGeoKey: 4326,
  });
  let download: () => ArrayBuffer | null = () => { throw new TypeError('Failed to fetch'); };
  configureCrsLoaders({ gridFile: async () => download() });
  const id = 'canal';
  showOnly(placedModel(id, 'EPSG:32631', [628254, 5804196], 'NAP'));

  const offline = await planAsNewSubscriber(id, 100);
  assert.equal(offline.status, 'ready');
  assert.deepEqual(offline.value?.unavailable, ['buildings']);
  assert.deepEqual(summary(offline.value), APPROXIMATE_ONLY);
  assert.ok(warned.mock.calls.some(call => String(call.arguments[0]).includes('Could not plan the provider extent')));

  // The projection engine never asks again for a download that threw; the retry button makes it.
  download = () => null;
  worldwideContextPlan.retryWorldwideContextPlan(id, 100, worldwideContextPlan.worldwideContextPlanKey(id, 100));
  assert.deepEqual((await planAsNewSubscriber(id, 100)).value?.unavailable, ['buildings']);

  // Reopening the panel is enough after a download that was only unavailable.
  download = () => grid;
  const recovered = await planAsNewSubscriber(id, 100);
  assert.deepEqual(recovered.value?.unavailable, []);
  assert.deepEqual(summary(recovered.value), [APPROXIMATE_ONLY[0], ['buildings', '3dbag-api-pand-area', false]]);

  // A complete plan is kept.
  worldwideContextPlan.subscribeWorldwideContextPlan(id, 100, () => assert.fail('planned again'))();
  assert.equal(worldwideContextPlan.getWorldwideContextPlanSnapshot(id, 100), recovered.value);
});

test('a site in RD New is found with the datum grid and not guessed without it', async t => {
  restoreAfter(t);
  t.mock.method(console, 'warn', () => {});
  configureCrsLoaders({ gridFile: async () => null });
  const model = placedModel('westertoren', WESTERTOREN.crs, [...WESTERTOREN.projected], 'NAP');
  showOnly(model);
  assert.deepEqual(await planAsNewSubscriber(model.id, 100), { status: 'failed', value: null });

  configureCrsLoaders({ gridFile: async () => datumGrid(WESTERTOREN) });
  const { value } = await planAsNewSubscriber(model.id, 100);
  assert.ok(value);
  const [lon, lat] = WESTERTOREN.wgs84;
  const metres = Math.hypot((value.lon - lon) * 67_950, (value.lat - lat) * 111_320);
  assert.ok(metres < 1, `${metres.toFixed(1)} m away`);
});

test('a plan fails while its projection cannot be resolved, and a retry reaches the waiting panel', async t => {
  restoreAfter(t);
  let definition: string | null = null;
  configureCrsLoaders({ epsgDefinition: async () => definition });
  const model = placedModel('unlisted', 'EPSG:99999', [583960, 4507380], 'NAVD88');
  showOnly(model);
  assert.deepEqual(await planAsNewSubscriber(model.id, 100), { status: 'failed', value: null });

  const key = worldwideContextPlan.worldwideContextPlanKey(model.id, 100);
  const seen: string[] = [];
  let settled = deferred();
  const stop = worldwideContextPlan.subscribeWorldwideContextPlan(model.id, 100, () => {
    const status = worldwideContextPlan.getWorldwideContextPlanStatus(key);
    seen.push(status);
    if (status !== 'pending') settled.resolve();
  }, key);
  await settled.promise;

  definition = '+proj=utm +zone=18 +datum=WGS84 +units=m +no_defs';
  settled = deferred();
  worldwideContextPlan.retryWorldwideContextPlan(model.id, 100, key);
  await settled.promise;
  stop();
  assert.deepEqual(seen, ['failed', 'pending', 'ready']);
  assert.deepEqual(summary(worldwideContextPlan.getWorldwideContextPlanSnapshot(model.id, 100, key)), APPROXIMATE_ONLY);
});
