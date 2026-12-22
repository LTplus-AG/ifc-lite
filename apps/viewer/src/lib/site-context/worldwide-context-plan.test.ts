/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { regionalContextRequest } from '@/hooks/ingest/regionalContextDescriptor';
import { sampleTerrainGroundGrid } from '@/hooks/ingest/regionalContextClient';
import { siteContextSpatialReference } from '@/lib/site-context/site-context-model';
import { useViewerStore } from '@/store';
import type { SiteContextModelInfo } from '@/store/slices/siteContextSlice';
import { fixtureModel } from '@/test/store-fixture';
import {
  boundsAroundWgs84,
  buildElevationRequestFile,
  buildFootprintRequestFile,
  clearWorldwideContextPlanCache,
  extractTerrainGroundGrid,
} from './worldwide-context-plan';
import { canFreezeContextModel } from './site-context-freeze-export';

test('worldwide request builders produce canonical IfcLiteContextSource descriptors', async () => {
  const bounds = boundsAroundWgs84(139.767, 35.681, 500);
  assert.ok(bounds[0] < bounds[2]);
  assert.ok(bounds[1] < bounds[3]);

  const elevFile = buildElevationRequestFile(bounds);
  const elevReq = regionalContextRequest(JSON.parse(await elevFile.text()));
  assert.deepEqual(elevReq, { provider: 'copernicus-pilot', bounds });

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
