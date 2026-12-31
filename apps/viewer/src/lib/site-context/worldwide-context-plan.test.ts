/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';
import { configureCrsLoaders } from '@ifc-lite/geo';
import * as siteContext from '@ifc-lite/site-context';
import { datumGrid, WESTERTOREN, zeroShiftGrid } from '@/test/datum-grid';
import proj4 from 'proj4';
import { deferred } from '@/test/race';
import { writeArrayBuffer } from 'geotiff';
import type { CoordinateInfo } from '@ifc-lite/geometry';
import { fixtureModel } from '@/test/store-fixture';
import { useViewerStore } from '@/store';
import { spatialReferenceFromIfc } from '@/lib/geo/ifc-spatial-reference';
import { resolveProjectionId } from '@/lib/geo/reproject';
import { regionalContextRequest } from '@/hooks/ingest/regionalContextDescriptor';
import { sampleTerrainGroundGrid } from '@/hooks/ingest/terrainGroundGrid';
import { siteContextSpatialReference } from '@/lib/site-context/site-context-model';
import type { SiteContextModelInfo } from '@/store/slices/siteContextSlice';
import {
  buildElevationRequestFile,
  buildFootprintRequestFile,
  clearWorldwideContextPlanCache,
  extractTerrainGroundGrid,
} from './worldwide-context-plan';
import * as worldwideContextPlan from './worldwide-context-plan';
import { requestCell } from './request-boxes';
import { AREA_ADAPTERS } from './worldwide-adapters';
import { canFreezeContextModel } from './site-context-freeze-export';

const { WORLDWIDE_CONTEXT_CATALOG } = siteContext;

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
  const wholeFile = worldwideContextPlan.buildThreeDBagAreaRequestFile(dutchBounds, true);
  assert.deepEqual(regionalContextRequest(JSON.parse(await wholeFile.text())), { provider: '3dbag-area', bounds: dutchBounds, requireAll: true });
  assert.throws(() => regionalContextRequest({
    type: 'IfcLiteContextSource', version: 1, provider: '3dbag-area', bounds: dutchBounds, requireAll: false,
  }), /3DBAG area descriptor/);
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
    // Its grid cell, projected and widened by the radius.
    assert.deepEqual(planned?.layers.map(layer => [layer.kind, layer.dataset.datasetId, layer.bounds]), [
      ['terrain', 'rge-alti', [653072, 6861861, 653377, 6862175]],
      ['buildings', 'bd-topo-buildings', [653072, 6861861, 653377, 6862175]],
    ]);
    assert.equal(planned?.layers.some(layer => layer.approximatePreview), false, 'surveyed IGN layers are not approximate previews');

    // Unknown vertical datum: never selects measured IGN layers, never invents a datum,
    // and offers browser-direct approximate worldwide preview only.
    const noHeightModel = model();
    useViewerStore.setState({ models: new Map([[base.id, noHeightModel]]) });
    const unknownHeight = await worldwideContextPlan.resolveWorldwideContextPlan(base.id, 100);
    assert.equal(unknownHeight?.verticalCrs, null);
    assert.deepEqual(unknownHeight?.heightReferences, ['EPSG:5720', 'EPSG:3855']);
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
      queries: [{ provider: 'france', bounds: [653072, 6861861, 653377, 6862175] }], unplaced: [],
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

    // A datum the file names but we do not recognise stays the author's: nothing offers to replace it.
    useViewerStore.setState({ models: new Map([[base.id, model('Site datum 1987')]]) });
    const namedUnknown = await worldwideContextPlan.resolveWorldwideContextPlan(base.id, 100);
    assert.equal(namedUnknown?.verticalCrs, null);
    assert.deepEqual(namedUnknown?.heightReferences, []);

    // Mismatched vertical datum (LN02 in Paris) refuses the measured IGN datasets; the global terrain stands in, marked approximate.
    useViewerStore.setState({ models: new Map([[base.id, model('LN02')]]) });
    const mismatched = await worldwideContextPlan.resolveWorldwideContextPlan(base.id, 100);
    assert.equal(mismatched?.verticalCrs, 'EPSG:5728');
    assert.deepEqual(mismatched?.heightReferences, []);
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
    assert.equal(preferredGrid.sourceDatasetId, undefined, 'terrain without a declared source names none');

    // The dataset travels with the heights, so that a building is measured only on a surface that belongs to them.
    const named = (...ids: string[]) => {
      const { frame } = WORLDWIDE_CONTEXT_CATALOG.datasets[0];
      const sources = ids.map(datasetId => ({ id: datasetId, providerId: 'test', datasetId, release: null, frame, rights: WORLDWIDE_CONTEXT_CATALOG.datasets[0].rights, operation: { kind: 'unknown' as const, description: '', accuracyMetres: null }, provenance: {} }));
      const coverage = { status: 'complete' as const, requestedExtent: null, receivedExtent: null, reasons: [] };
      useViewerStore.setState({ siteContextModels: new Map([['t-complete-small', { ...completeSmall.info, snapshot: { frame: { crs: 'EPSG:32632', verticalCrs: 'EPSG:3855', origin: [450_050, 5_250_050, 333], axes: 'east-north-up' as const, unit: 'metre' as const }, sources, coverage } }]]) });
      return extractTerrainGroundGrid('EPSG:32632', 4, [450_200, 5_250_200])?.sourceDatasetId;
    };
    assert.equal(named('dtm'), 'dtm');
    assert.equal(named('dtm', 'other'), undefined, 'a mix of sources is none of them');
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
      const site = await locate(4.8 + step * 0.0001, 45.7505);
      const france = site?.streetscape.queries.find(query => query.provider === 'france');
      assert.ok(site && france);
      assert.equal(france.limitedRadius, 430);
      const [west, south, east, north] = france.bounds;
      assert.ok(Math.max(east - west, north - south) <= 1000, 'the reader admits it');
      const [x, y] = proj4('EPSG:4326', 'EPSG:2154', [site.lon, site.lat]);
      assert.ok(Math.min(x - west, east - x, y - south, north - y) >= 430, 'the box reaches the stated radius');
      requests.set(france.bounds.join(), (requests.get(france.bounds.join()) ?? 0) + 1);
    }
    // 148 m of sites, eight metres apart, in cells of 100 m.
    assert.ok(requests.size <= 3, `${requests.size} different boxes`);
  } finally {
    useViewerStore.setState({ models: original });
    clearWorldwideContextPlanCache();
  }
});

test('Lower Manhattan plans USGS ground with NAVD88 and credits both possible building sources', async t => {
  restoreAfter(t);
  const planned = await planFor(placedModel('new-york', 'EPSG:32618', [583960, 4507380], 'NAVD88'), 200);
  assert.equal(planned.verticalCrs, 'EPSG:5703');
  const buildings = planned.layers.find(layer => layer.kind === 'buildings');
  assert.ok(buildings);
  assert.deepEqual(buildings.dataset.attribution.map(a => a.datasetId), ['5zhs-2jue', 'overture-footprints-preview']);
  const descriptor = regionalContextRequest(JSON.parse(await worldwideContextPlan.buildWorldwideLayerFile(
    buildings, planned.crs, 'estimated',
  ).text()));
  assert.equal(descriptor.provider, 'prepared-footprints');
  assert.deepEqual(descriptor.bounds, planned.bounds, 'both providers get the same grid box');
  assert.deepEqual(summary(planned), [['terrain', 'nyc-3dep', false], APPROXIMATE_ONLY[1]]);
  assert.equal(planned.layers[0].fallback?.approximatePreview, true);
  assert.equal(planned.layers[0].fallback?.dataset.datasetId, 'copernicus-dsm-30m');
});

test('the NYC terrain descriptor covers the privacy cell and requires matching heights inside the city', async t => {
  restoreAfter(t);
  const crs = 'EPSG:32618';
  const at: Point = [585631.396, 4511327.034];
  const model = placedModel('midtown', crs, at, 'NAVD88');
  for (const radius of [100, 200, 300, 500]) {
    const plan = await planFor(model, radius);
    assert.equal(plan.layers[0].dataset.datasetId, 'nyc-3dep');
    if (radius !== 100) continue;
    const file = worldwideContextPlan.buildWorldwideLayerFile(plan.layers[0], crs, 'estimated');
    assert.deepEqual(regionalContextRequest(JSON.parse(await file.text())), {
      provider: 'nyc-3dep', layer: 'terrain', bounds: [585502, 4511177, 585805, 4511490],
    });
  }
  const undeclared = await planFor(placedModel('no-datum', crs, at), 100);
  assert.deepEqual(summary(undeclared), APPROXIMATE_ONLY);
  assert.deepEqual(undeclared.heightReferences, ['EPSG:5703', 'EPSG:3855']);
  assert.deepEqual(summary(await planFor(placedModel('other-datum', crs, at, 'EPSG:3855'), 100)), APPROXIMATE_ONLY);
  // Jersey City lies inside the catalogue rectangle but outside the city polygon.
  const outside = await planFor(placedModel('jersey-city', crs, [580600, 4507900], 'NAVD88'), 100);
  assert.equal(outside.verticalCrs, 'EPSG:5703');
  assert.deepEqual(summary(outside), APPROXIMATE_ONLY);
  assert.deepEqual(outside.unavailable, []);
});

test('every layer and radius asks for the same boxes wherever the site lies in its grid cell', async t => {
  restoreAfter(t);
  // Berlin and Helsinki mix sources in metres with worldwide ones in degrees.
  for (const [crs, datum, at] of [
    ['EPSG:25833', 'DHHN2016', [391730, 5819960]], ['EPSG:3879', 'N2000', [25496730, 6672940]],
    ['EPSG:2154', 'IGN69', [653214, 6862038]], ['EPSG:32618', 'NAVD88', [583960, 4507385]],
  ] satisfies [string, string, Point][]) {
    const projection = await resolveProjectionId(crs);
    assert.ok(projection);
    const { lon, lat } = await planFor(placedModel('site', crs, at, datum), 100);
    const [west, south, east, north] = requestCell(lon, lat);
    const boxes = async (x: number, y: number) => {
      const [e, n] = proj4('EPSG:4326', projection, [west + x * (east - west), south + y * (north - south)]);
      const model = placedModel('site', crs, [e, n], datum);
      const plans: unknown[] = [];
      for (const radius of [100, 200, 300, 500]) plans.push((await planFor(model, radius)).layers.map(layer => [layer.dataset.datasetId, layer.bounds]));
      return plans;
    };
    const first = await boxes(0.01, 0.01);
    for (const [x, y] of [[0.01, 0.99], [0.45, 0.55], [0.55, 0.45], [0.99, 0.01], [0.99, 0.99]]) assert.deepEqual(await boxes(x, y), first, `${crs} ${x}/${y}`);
    assert.notDeepEqual(await boxes(1.01, 0.5), first, 'the next cell has its own boxes');
  }
});

test('a detailed source that cannot serve the whole radius gives way to the approximate one', async t => {
  restoreAfter(t);
  // Berlin and Helsinki serve up to 1000 m a side. 500 m around the grid cell needs more.
  const berlin = placedModel('berlin', 'EPSG:25833', [391730, 5819960], 'DHHN2016');
  assert.deepEqual(summary(await planFor(berlin, 300)), [['terrain', 'berlin-dgm1', false], ['buildings', 'berlin-lod2', false]]);
  // Montréal stays degraded without `montreal-download-transport`, so browser-direct planning falls back honestly to worldwide layers.
  const montreal = await planFor(placedModel('montreal', 'EPSG:2950', [295620, 5041610], 'CGVD28'), 300);
  assert.equal(montreal.verticalCrs, 'EPSG:5713');
  assert.deepEqual(summary(montreal), APPROXIMATE_ONLY);
  const cgvd2013 = await planFor(placedModel('montreal-2013', 'EPSG:2950', [295620, 5041610], 'CGVD2013'), 300);
  assert.equal(cgvd2013.verticalCrs, 'EPSG:6647');
  assert.deepEqual(summary(cgvd2013), APPROXIMATE_ONLY);
  const helsinki = placedModel('helsinki', 'EPSG:3879', [25496730, 6672940], 'N2000');
  assert.deepEqual(summary(await planFor(helsinki, 300)), [['terrain', 'elevation-model', false], APPROXIMATE_ONLY[1]]);
  const within = { terrain: 300, buildings: 300 };
  for (const [model, detailedWithin] of [[berlin, within], [helsinki, { terrain: 300 }]] as const) {
    const beyond = await planFor(model, 500);
    assert.deepEqual(beyond.detailedWithin, detailedWithin, 'the radius that would bring the detailed source is named');
    assert.deepEqual((await planFor(model, 300)).detailedWithin, {}, 'nothing to say where that source is planned');
    assert.deepEqual(summary(beyond), APPROXIMATE_ONLY);
    assert.deepEqual(beyond.unavailable, [], 'a radius the source does not serve is not a failure');
  }
});

test('the radius named for a detailed source follows from what that source serves', async t => {
  restoreAfter(t);
  const terrain = AREA_ADAPTERS['berlin-dgm1'];
  const { maxWidth } = terrain;
  t.after(() => { terrain.maxWidth = maxWidth; });
  const berlin = placedModel('berlin', 'EPSG:25833', [391730, 5819960], 'DHHN2016');
  terrain.maxWidth = 600;
  assert.deepEqual((await planFor(berlin, 500)).detailedWithin, { terrain: 200, buildings: 300 });
  terrain.maxWidth = 100;
  assert.deepEqual((await planFor(berlin, 500)).detailedWithin, { buildings: 300 }, 'no radius on offer is small enough');
  // Without a height system the source is refused whatever the radius, so no radius is recommended.
  assert.deepEqual((await planFor(placedModel('berlin', 'EPSG:25833', [391730, 5819960]), 500)).detailedWithin, {});
});

test('a Dutch project with NAP heights gets the Dutch terrain at every radius, and the worldwide one behind it', async t => {
  restoreAfter(t);
  configureCrsLoaders({ gridFile: async () => datumGrid(WESTERTOREN) });
  const at = WESTERTOREN.projected;
  for (const radius of [100, 200, 300, 500]) {
    const { layers } = await planFor(placedModel('nap', WESTERTOREN.crs, at, 'NAP'), radius);
    const terrain = layers.find(layer => layer.kind === 'terrain');
    assert.deepEqual([terrain?.dataset.datasetId, terrain?.fallback?.dataset.datasetId], ['ahn4-dtm-05m', 'copernicus-dsm-30m'], `${radius} m`);
    assert.ok(terrain?.bounds, `${radius} m has an area`);
    const [west, south, east, north] = terrain.bounds;
    assert.ok(west <= at[0] - radius && east >= at[0] + radius && south <= at[1] - radius && north >= at[1] + radius, `${radius} m is covered`);
  }
  const heightless = await planFor(placedModel('no-heights', WESTERTOREN.crs, at), 100);
  assert.deepEqual(summary(heightless), APPROXIMATE_ONLY, 'nothing is assumed about a model that names no height system');
  assert.ok(heightless.heightReferences?.includes('EPSG:5709'), 'NAP is offered to declare');
});

test('an Austrian project gets the Austrian terrain in its own heights at every radius, and the worldwide one behind it', async t => {
  restoreAfter(t);
  configureCrsLoaders({ gridFile: async () => zeroShiftGrid() });
  // St. Stephen's, and a site at the edge between two of the published files; both also by PROJ in EPSG:3035.
  const systems = [['EPSG:9274', 'als-dtm-1m'], ['EPSG:5778', 'als-dtm-1m-trieste'], ['Wiener Null', 'als-dtm-1m-vienna']] as const;
  for (const [datum, dataset] of systems) for (const [at, [e, n]] of [[[602012.63, 5340385.84], [4794226, 2808768]], [[607947.47, 5342615.43], [4800000, 2811400]]] satisfies [Point, Point][]) {
    for (const radius of [100, 200, 300, 500]) {
      const { layers, unavailable } = await planFor(placedModel('austria', 'EPSG:25833', at, datum), radius);
      const terrain = layers.find(layer => layer.kind === 'terrain');
      assert.deepEqual([terrain?.dataset.datasetId, terrain?.fallback?.dataset.datasetId], [dataset, 'copernicus-dsm-30m'], `${datum}, ${radius} m`);
      assert.deepEqual(unavailable, []);
      assert.ok(terrain?.bounds, `${radius} m has an area`);
      const [west, south, east, north] = terrain.bounds;
      assert.ok(west <= e - radius && east >= e + radius && south <= n - radius && north >= n + radius, `${radius} m is covered`);
      assert.ok(Math.max(east - west, north - south) <= 1200, `${radius} m is an area the source serves`);
    }
  }
});

test('Austrian terrain is never put under a project with foreign heights or none, or with Wiener Null outside Vienna, but its own height system can be declared', async t => {
  restoreAfter(t);
  const [vienna, graz]: Point[] = [[625810.29, 483168.60], [557300, 356200]];
  for (const [at, datum] of [[vienna, 'EPSG:3855'], [vienna, undefined], [graz, 'Wiener Null']] as const) {
    const planned = await planFor(placedModel('austria', 'EPSG:3416', at, datum), 200);
    assert.deepEqual(summary(planned), APPROXIMATE_ONLY, `${datum}`);
    assert.deepEqual(planned.unavailable, []);
    if (!datum) assert.deepEqual(planned.heightReferences, ['EPSG:5778', 'EPSG:8881', 'EPSG:9274', 'EPSG:3855']);
  }
});

test('an English project with ODN heights gets the English terrain at every radius, and the worldwide one behind it', async t => {
  restoreAfter(t);
  configureCrsLoaders({ gridFile: async () => zeroShiftGrid() });
  // Westminster, Cornwall and Northumberland: the box is widest where the grid is turned most against north.
  for (const at of [[530_000, 179_700], [200_000, 60_000], [400_000, 640_000]] satisfies Point[]) for (const radius of [100, 200, 300, 500]) {
    const { layers } = await planFor(placedModel('england', 'EPSG:27700', at, 'ODN'), radius);
    const terrain = layers.find(layer => layer.kind === 'terrain');
    assert.deepEqual([terrain?.dataset.datasetId, terrain?.fallback?.dataset.datasetId], ['ea-lidar-composite-dtm-1m-cog', 'copernicus-dsm-30m'], `${at}, ${radius} m`);
    assert.ok(terrain?.bounds);
    const [west, south, east, north] = terrain.bounds, side = Math.max(east - west, north - south);
    // Above 1,000 m the reader takes the terrain every 2 m, above 1,120 m it refuses.
    assert.ok(radius === 500 ? side > 1_000 && side <= 1_118 : side <= 718, `${at}, ${radius} m: ${side} m`);
  }
  assert.equal(siteContext.ENGLAND_TERRAIN_DATASET_ID, 'ea-lidar-composite-dtm-1m-cog');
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
  // 3DBAG and the Dutch terrain need RD New, which is refused without its datum grid. This one covers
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
  assert.deepEqual(offline.value?.unavailable, ['terrain', 'buildings']);
  assert.deepEqual(summary(offline.value), APPROXIMATE_ONLY);
  assert.ok(warned.mock.calls.some(call => String(call.arguments[0]).includes('Could not plan the provider extent')));

  // The projection engine never asks again for a download that threw; the retry button makes it.
  download = () => null;
  worldwideContextPlan.retryWorldwideContextPlan(id, 100, worldwideContextPlan.worldwideContextPlanKey(id, 100));
  assert.deepEqual((await planAsNewSubscriber(id, 100)).value?.unavailable, ['terrain', 'buildings']);

  // Reopening the panel is enough after a download that was only unavailable.
  download = () => grid;
  const recovered = await planAsNewSubscriber(id, 100);
  assert.deepEqual(recovered.value?.unavailable, []);
  assert.deepEqual(summary(recovered.value), [['terrain', 'ahn4-dtm-05m', false], ['buildings', '3dbag-api-pand-area', false]]);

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
  assert.deepEqual(summary(worldwideContextPlan.getWorldwideContextPlanSnapshot(model.id, 100, key)), [['terrain', 'nyc-3dep', false], APPROXIMATE_ONLY[1]]);
});

test('Vienna plans blocks then worldwide footprints with BEV terrain in Wiener Null and Trieste heights', async t => {
  restoreAfter(t);
  configureCrsLoaders({ gridFile: async () => zeroShiftGrid() });
  const chain = async (datum?: string) => {
    const model = placedModel('vienna', 'EPSG:31256', [2_900, 341_100], datum);
    showOnly(model);
    const { value } = await planAsNewSubscriber(model.id, 100);
    assert.ok(value);
    const buildings = value.layers.find(layer => layer.kind === 'buildings');
    return {
      buildings: [buildings?.dataset.datasetId, buildings?.fallback?.dataset.datasetId].filter((id): id is string => Boolean(id)),
      terrain: value.layers.find(layer => layer.kind === 'terrain')?.dataset.datasetId,
      verticalCrs: value.verticalCrs,
      layers: value.layers,
    };
  };
  const [blocks, worldwide] = ['wien-baukoerpermodell', 'overture-footprints-preview'];
  assert.deepEqual((await chain('Wiener Null')).buildings, [blocks, worldwide]);
  assert.deepEqual((await chain('EPSG:5778')).buildings, [`${blocks}-trieste`, worldwide]);
  assert.deepEqual((await chain('EPSG:9274')).buildings, [worldwide]);
  assert.deepEqual((await chain()).buildings, [worldwide]);
  clearWorldwideContextPlanCache();
  for (const [datum, terrain] of [['Wiener Null', 'als-dtm-1m-vienna'], ['EPSG:5778', 'als-dtm-1m-trieste'], ['EPSG:9274', 'als-dtm-1m']]) {
    const planned = await chain(datum);
    assert.equal(planned.terrain, terrain);
    for (const layer of planned.layers) if (!layer.approximatePreview) assert.equal(layer.dataset.frame.verticalCrs, planned.verticalCrs);
  }
});

test('the Tokyo plan discloses GSI before loading and keeps its credit out of other sites', async t => {
  restoreAfter(t);
  const terrain = async (id: string, crs: string, at: Point) =>
    (await planFor(placedModel(id, crs, at), 500)).layers.find(layer => layer.kind === 'terrain');
  const tokyo = await terrain('tokyo', 'EPSG:32654', [388433, 3949290]);
  assert.equal(tokyo?.approximatePreview, true);
  assert.equal(tokyo?.dataset.attribution[0].datasetId, 'gsi-dem10b');
  const london = await terrain('london', 'EPSG:32630', [699316, 5710163]);
  assert.ok(london && london.dataset.attribution.every(credit => credit.datasetId !== 'gsi-dem10b'));
});
