/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type { SiteContextLayer } from '@ifc-lite/site-context';
import { useViewerStore } from '@/store';
import type { SiteContextModelInfo } from '@/store/slices/siteContextSlice';
import {
  CONTEXT_VISUAL_STYLES,
  hypsometricTerrainColor,
  resolveContextPalette,
} from './context-lookdev';
import { applySiteContextVisualStyle, clearSavedSiteContextDrapes } from './apply-lookdev-style';
import { assessSiteContextGeodeticTrust } from './geodetic-trust';
import { NEIGHBOUR_TONES, siteContextMeshes, siteContextViewerModel } from './site-context-model';
import { fixtureModel } from '@/test/store-fixture';

describe('architectural context look-dev presets', () => {
  it('preserves default clay tones, PBR materials, terrain UVs with parts, building luminance variation, and hypsometric terrain ramp', () => {
    const clay = resolveContextPalette('architectural-clay');
    assert.deepEqual(clay.buildings, NEIGHBOUR_TONES.wall);
    assert.deepEqual(clay.buildingRoof, NEIGHBOUR_TONES.roof);

    const shadow = resolveContextPalette('shadow-study');
    assert.ok(shadow.terrain[0] > clay.terrain[0]);
    assert.equal(CONTEXT_VISUAL_STYLES.length, 4);

    const low = hypsometricTerrainColor(100, 100, 500);
    const high = hypsometricTerrainColor(500, 100, 500);
    assert.ok(high[0] > low[0]);
    assert.equal(low[3], 1);

    const terrainLayer: SiteContextLayer = {
      kind: 'terrain',
      complete: true,
      attribution: [],
      issues: [],
      features: [
        {
          id: 'terrain:0',
          ifcType: 'IfcGeographicElement',
          name: 'Terrain Low',
          origin: [0, 0, 100],
          attributes: {},
          provenance: {},
          mesh: {
            positions: new Float32Array([0, 0, 0, 10, 0, 0, 0, 10, 0]),
            normals: new Float32Array([0, 0, 1, 0, 0, 1, 0, 0, 1]),
            indices: new Uint32Array([0, 1, 2]),
            uvs: new Float32Array([0, 0, 1, 0, 0, 1]),
            parts: [{ name: 'surface', firstIndex: 0, indexCount: 3 }],
          },
        },
        {
          id: 'terrain:1',
          ifcType: 'IfcGeographicElement',
          name: 'Terrain High',
          origin: [10, 0, 500],
          attributes: {},
          provenance: {},
          mesh: {
            positions: new Float32Array([0, 0, 0, 10, 0, 0, 0, 10, 0]),
            normals: new Float32Array([0, 0, 1, 0, 0, 1, 0, 0, 1]),
            indices: new Uint32Array([0, 1, 2]),
            uvs: new Float32Array([0, 0, 1, 0, 0, 1]),
          },
        },
        {
          id: 'terrain:skirt',
          ifcType: 'IfcGeographicElement',
          name: 'Skirt',
          origin: [0, 0, 0],
          attributes: {},
          provenance: {},
          mesh: {
            positions: new Float32Array([0, 0, 0, 10, 0, 0, 0, 0, -10]),
            normals: new Float32Array([0, -1, 0, 0, -1, 0, 0, -1, 0]),
            indices: new Uint32Array([0, 1, 2]),
          },
        },
      ],
    };
    const clayMeshes = siteContextMeshes({ origin: [0, 0, 0] }, terrainLayer, { style: 'architectural-clay' });
    const shadowMeshes = siteContextMeshes({ origin: [0, 0, 0] }, terrainLayer, { style: 'shadow-study' });
    const topoMeshes = siteContextMeshes({ origin: [0, 0, 0] }, terrainLayer, { style: 'topographic-elevation' });
    assert.deepEqual(clayMeshes[0]!.color, [...clay.terrain]);
    assert.deepEqual(shadowMeshes[0]!.color, [...shadow.terrain]);
    // Preserves UVs on terrain even when mesh.parts is non-empty.
    assert.ok(clayMeshes[0]!.uvs instanceof Float32Array);
    // Differentiated PBR material roughness and smooth normals on terrain vs flat skirt.
    assert.equal(clayMeshes[0]!.material?.roughness, 0.94);
    assert.equal((clayMeshes[0]!.material as { smoothNormals?: boolean } | undefined)?.smoothNormals, true);
    assert.equal(clayMeshes[2]!.material?.roughness, 0.97);
    assert.equal((clayMeshes[2]!.material as { smoothNormals?: boolean } | undefined)?.smoothNormals, undefined);
    // Hypsometric tint differentiates low vs high terrain chunks.
    assert.notDeepEqual(topoMeshes[0]!.color, topoMeshes[1]!.color);
    assert.ok(topoMeshes[1]!.color[0] > topoMeshes[0]!.color[0]);

    // Buildings: distinct roof/wall roughness and ±4% deterministic per-building luminance variation.
    const buildingLayer: SiteContextLayer = {
      kind: 'buildings',
      complete: true,
      attribution: [],
      issues: [],
      features: ['bldg-a', 'bldg-b'].map((id) => ({
        id,
        ifcType: 'IfcBuilding',
        name: id,
        origin: [0, 0, 0] as [number, number, number],
        attributes: {},
        provenance: {},
        mesh: {
          positions: new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0, 5, 1, 0, 5, 0, 1, 5]),
          normals: new Float32Array([0, -1, 0, 0, -1, 0, 0, -1, 0, 0, 0, 1, 0, 0, 1, 0, 0, 1]),
          indices: new Uint32Array([0, 1, 2, 3, 4, 5]),
          parts: [
            { name: 'wall', firstIndex: 0, indexCount: 3 },
            { name: 'roof', firstIndex: 3, indexCount: 3 },
          ],
        },
      })),
    };
    const bldgMeshes = siteContextMeshes({ origin: [0, 0, 0] }, buildingLayer, { style: 'architectural-clay' });
    assert.equal(bldgMeshes[0]!.material?.roughness, 0.84);
    assert.equal(bldgMeshes[1]!.material?.roughness, 0.72);
    assert.notDeepEqual(bldgMeshes[0]!.color, bldgMeshes[2]!.color);

    // Live style switching updates store style, activates shadow-study lighting defaults, and restores on leave.
    useViewerStore.setState({
      envPreset: 'default',
      envShadowsEnabled: false,
      envSunTimeEnabled: false,
      envSunTime: 12,
      envHardness: 1,
      envSoftness: 1,
      siteContextVisualStyle: 'architectural-clay',
    });
    clearSavedSiteContextDrapes();
    applySiteContextVisualStyle('shadow-study');
    const state = useViewerStore.getState();
    assert.equal(state.siteContextVisualStyle, 'shadow-study');
    assert.equal(state.envPreset, 'daylight');
    assert.equal(state.envShadowsEnabled, true);
    assert.equal(state.envSunTimeEnabled, true);
    assert.equal(state.envSunTime, 15.5);
    assert.equal(state.visualEnhancementsEnabled, true);
    assert.notEqual(state.contactShadingQuality, 'off');
    applySiteContextVisualStyle('architectural-clay');
    const restored = useViewerStore.getState();
    assert.equal(restored.envPreset, 'default');
    assert.equal(restored.envShadowsEnabled, false);
    assert.equal(restored.envSunTimeEnabled, false);
  });

  it('bands terrain live on Topo, syncs imagery attribution when leaving/returning to Natural, and flattens CityJSON Attributes', () => {
    clearSavedSiteContextDrapes();
    const slopedTerrain = {
      expressId: 1,
      ifcType: 'IfcGeographicElement',
      origin: [0, 0, 0] as [number, number, number],
      positions: new Float32Array([
        0, 0, 0, 10, 0, 0, 0, 5, 10,
        10, 10, 0, 20, 20, 0, 10, 25, 10,
        20, 40, 0, 30, 50, 0, 20, 60, 10,
        30, 80, 0, 40, 90, 0, 30, 100, 10,
      ]),
      normals: new Float32Array(36),
      indices: new Uint32Array([0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11]),
      uvs: new Float32Array(24),
      color: [1, 1, 1, 1] as [number, number, number, number],
      textureRef: { textureId: -1, url: 'swissimage.png', repeatS: false, repeatT: false },
    };
    const terrainId = 'terrain-live-test';
    const imageryMeta = {
      attribution: {
        datasetId: 'swissimage' as const,
        text: '© swisstopo SWISSIMAGE',
        licence: 'OGD',
        termsUrl: 'https://www.swisstopo.admin.ch',
        restrictions: [],
        termsVerifiedOn: '2026-01-01',
      },
      groundSampleDistance: 0.25,
    };
    const model = {
      ...fixtureModel(terrainId),
      geometryResult: { meshes: [slopedTerrain], totalVertices: 12, totalTriangles: 4, coordinateInfo: { originShift: { x: 0, y: 0, z: 0 }, originalBounds: { min: { x: 0, y: 0, z: 0 }, max: { x: 40, y: 100, z: 10 } }, shiftedBounds: { min: { x: 0, y: 0, z: 0 }, max: { x: 40, y: 100, z: 10 } }, hasLargeCoordinates: false } },
    };
    useViewerStore.setState({
      models: new Map([[terrainId, model]]),
      siteContextModels: new Map([[terrainId, {
        kind: 'terrain', attribution: [], issues: [], complete: true, origin: [0, 0, 0], imagery: imageryMeta,
      }]]),
      siteContextVisualStyle: 'satellite-natural',
    });

    try {
      applySiteContextVisualStyle('topographic-elevation');
      const topoMeshes = useViewerStore.getState().models.get(terrainId)?.geometryResult?.meshes ?? [];
      assert.ok(topoMeshes.length >= 3, `expected multi-band hypsometric meshes, got ${topoMeshes.length}`);
      assert.ok(topoMeshes.every((m) => m.textureRef === undefined));
      assert.equal(useViewerStore.getState().siteContextModels.get(terrainId)?.imagery, undefined);

      applySiteContextVisualStyle('satellite-natural');
      const naturalMeshes = useViewerStore.getState().models.get(terrainId)?.geometryResult?.meshes ?? [];
      assert.equal(naturalMeshes.length, 1);
      assert.equal(naturalMeshes[0]!.textureRef?.textureId, -1);
      assert.deepEqual(useViewerStore.getState().siteContextModels.get(terrainId)?.imagery, imageryMeta);
    } finally {
      clearSavedSiteContextDrapes();
      useViewerStore.setState({ models: new Map(), siteContextModels: new Map(), siteContextVisualStyle: 'architectural-clay' });
    }

    // CityJSON nested Attributes flatten into individual typed properties in the viewer property table.
    const cityLayer: SiteContextLayer = {
      kind: 'buildings',
      complete: true,
      attribution: [],
      issues: [],
      features: [{
        id: 'bldg-cityjson-1',
        ifcType: 'IfcBuilding',
        name: 'Building 1',
        origin: [0, 0, 0],
        attributes: {
          CityJSON: {
            Type: 'Building',
            Attributes: { b3_h_dak_max: 14.2, bouwjaar: 1998, roofType: 'gabled' },
            Parents: [],
            Children: [],
          },
        },
        provenance: {},
        mesh: {
          positions: new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]),
          normals: new Float32Array([0, 0, 1, 0, 0, 1, 0, 0, 1]),
          indices: new Uint32Array([0, 1, 2]),
        },
      }],
    };
    const payload = siteContextViewerModel(
      { origin: [0, 0, 0], crs: 'EPSG:2056', verticalCrs: 'EPSG:5728' },
      cityLayer,
      new ArrayBuffer(0),
      1,
    );
    const props = payload.dataStore.properties.getForEntity(1);
    const cityPset = props.find((p) => p.name === 'CityJSON');
    assert.ok(cityPset, 'CityJSON property set present');
    const byName = new Map(cityPset.properties.map((p) => [p.name, p.value]));
    assert.equal(byName.get('Type'), 'Building');
    assert.equal(byName.get('b3_h_dak_max'), 14.2);
    assert.equal(byName.get('bouwjaar'), 1998);
    assert.equal(byName.get('roofType'), 'gabled');
    assert.equal(byName.has('Attributes'), false);
  });
});

describe('geodetic placement trust assessment', () => {
  const swissInfo: SiteContextModelInfo = {
    kind: 'terrain',
    attribution: [],
    issues: [],
    complete: true,
    origin: [2683000, 1247000, 410],
    legacySwiss: true,
  };

  it('distinguishes survey-verified, grid-converted, declared-frame, and contextual-assumed tiers without overclaiming', () => {
    assert.equal(assessSiteContextGeodeticTrust(swissInfo).tier, 'declared-frame');
    assert.equal(assessSiteContextGeodeticTrust({ ...swissInfo, heightAssumed: true }).tier, 'contextual-assumed');

    // Non-legacy model without snapshot frame must NOT default to EPSG:2056/EPSG:5728.
    const unframed = assessSiteContextGeodeticTrust({
      kind: 'terrain',
      attribution: [],
      issues: [],
      complete: true,
      origin: [0, 0, 0],
    });
    assert.equal(unframed.horizontalCrs, null);
    assert.equal(unframed.verticalCrs, null);
    assert.equal(unframed.tier, 'contextual-assumed');

    const verifiedReceipt = {
      receipt_sha256: 'a'.repeat(64),
      horizontal_crs: 'EPSG:2056',
      vertical_crs: 'EPSG:5728',
      grid_digests: ['b'.repeat(64)],
      control_count: 3,
      horizontal_rmse_m: 0.015,
      vertical_rmse_m: 0.012,
      max_horizontal_error_m: 0.02,
      max_vertical_error_m: 0.018,
      passed: true,
      residuals: [],
    };
    const verified = assessSiteContextGeodeticTrust({ ...swissInfo, placementReceipt: verifiedReceipt });
    assert.equal(verified.tier, 'survey-verified');
    assert.equal(verified.receiptSha256Prefix, 'aaaaaaaaaaaa');

    // A failed receipt MUST ALWAYS classify as contextual-assumed, never grid-converted.
    const failedReceipt = assessSiteContextGeodeticTrust(swissInfo, {
      receipt_sha256: 'c'.repeat(64),
      horizontal_crs: 'EPSG:2056',
      vertical_crs: 'EPSG:5728',
      grid_digests: ['b'.repeat(64)],
      control_count: 1,
      horizontal_rmse_m: 0.5,
      vertical_rmse_m: 0.5,
      max_horizontal_error_m: 0.5,
      max_vertical_error_m: 0.5,
      passed: false,
      residuals: [],
    });
    assert.equal(failedReceipt.tier, 'contextual-assumed');

    // A snapshot carrying pinned grid digests with valid vertical CRS and no failed receipt is grid-converted.
    const gridConverted = assessSiteContextGeodeticTrust({
      kind: 'terrain',
      attribution: [],
      issues: [],
      complete: true,
      origin: [2683000, 1247000, 410],
      snapshot: {
        frame: { crs: 'EPSG:2056', verticalCrs: 'EPSG:5728', origin: [2683000, 1247000, 410], axes: 'east-north-up', unit: 'metre' },
        coverage: { status: 'complete', requestedExtent: null, receivedExtent: null, reasons: [] },
        sources: [{
          id: 'src',
          providerId: 'swisstopo',
          datasetId: 'swissalti3d',
          release: '2024',
          frame: { crs: 'EPSG:2056', verticalCrs: 'EPSG:5728', horizontalUnitToMetres: 1, verticalUnitToMetres: 1, axes: ['east', 'north', 'up'] },
          operation: { kind: 'converted', description: 'grid', accuracyMetres: 0.05 },
          rights: { display: 'allow', analysis: 'allow', export: 'allow', offline: 'allow', cache: 'allow' },
          provenance: { grid_digests: ['d'.repeat(64)] },
        }],
      },
    });
    assert.equal(gridConverted.tier, 'grid-converted');
  });

  it('requires matching CRS, datum, control count, and SHA-256 conversion evidence before promoting trust (#13906)', () => {
    const baseReceipt = {
      receipt_sha256: 'a'.repeat(64),
      horizontal_crs: 'EPSG:2056',
      vertical_crs: 'EPSG:5728',
      grid_digests: ['b'.repeat(64)],
      control_count: 3,
      horizontal_rmse_m: 0.015,
      vertical_rmse_m: 0.012,
      max_horizontal_error_m: 0.02,
      max_vertical_error_m: 0.018,
      passed: true,
      residuals: [],
    };

    const makeSnapshotModel = (overrides: {
      operation?: { kind: 'identity' | 'converted' | 'assumed' | 'unknown'; description: string; accuracyMetres: number | null };
      digests?: string[];
      verticalCrs?: string | null;
      issues?: Array<{ code: string; severity: 'error' | 'warning' | 'info'; message: string }>;
      heightAssumed?: boolean;
      extraAssumedSource?: boolean;
    } = {}): SiteContextModelInfo => ({
      kind: 'terrain',
      attribution: [],
      issues: overrides.issues ?? [],
      heightAssumed: overrides.heightAssumed,
      complete: true,
      origin: [2683000, 1247000, 410],
      snapshot: {
        frame: {
          crs: 'EPSG:2056',
          verticalCrs: overrides.verticalCrs === undefined ? 'EPSG:5728' : overrides.verticalCrs,
          origin: [2683000, 1247000, 410],
          axes: 'east-north-up',
          unit: 'metre',
        },
        coverage: { status: 'complete', requestedExtent: null, receivedExtent: null, reasons: [] },
        sources: [
          {
            id: 'src',
            providerId: 'swisstopo',
            datasetId: 'swissalti3d',
            release: '2024',
            frame: { crs: 'EPSG:2056', verticalCrs: 'EPSG:5728', horizontalUnitToMetres: 1, verticalUnitToMetres: 1, axes: ['east', 'north', 'up'] },
            operation: overrides.operation ?? { kind: 'converted', description: 'grid', accuracyMetres: 0.05 },
            rights: { display: 'allow', analysis: 'allow', export: 'allow', offline: 'allow', cache: 'allow' },
            provenance: { grid_digests: overrides.digests ?? ['d'.repeat(64)] },
          },
          ...(overrides.extraAssumedSource ? [{
            id: 'assumed-src',
            providerId: 'approx',
            datasetId: 'assumed',
            release: null,
            frame: { crs: 'EPSG:2056', verticalCrs: 'EPSG:5728', horizontalUnitToMetres: 1, verticalUnitToMetres: 1, axes: ['east', 'north', 'up'] as ['east', 'north', 'up'] },
            operation: { kind: 'assumed' as const, description: 'assumed heights', accuracyMetres: null },
            rights: { display: 'allow' as const, analysis: 'allow' as const, export: 'allow' as const, offline: 'allow' as const, cache: 'allow' as const },
            provenance: {},
          }] : []),
        ],
      },
    });

    // Wrong horizontal CRS receipt must not promote to survey-verified or count receipt digests.
    const wrongH = assessSiteContextGeodeticTrust(swissInfo, { ...baseReceipt, horizontal_crs: 'EPSG:32632' });
    assert.equal(wrongH.tier, 'declared-frame');
    assert.equal(wrongH.gridDigestCount, 0);
    assert.equal(wrongH.receiptSha256Prefix, null);

    // Wrong vertical CRS, missing vertical CRS, heightAssumed, datum caveat, control_count=0, or invalid SHA-256 cannot promote.
    const wrongV = assessSiteContextGeodeticTrust(swissInfo, { ...baseReceipt, vertical_crs: 'EPSG:3855' });
    assert.equal(wrongV.tier, 'declared-frame');

    const missingModelV = assessSiteContextGeodeticTrust(makeSnapshotModel({ verticalCrs: null }), baseReceipt);
    assert.equal(missingModelV.tier, 'contextual-assumed');

    const assumedHeightReceipt = assessSiteContextGeodeticTrust({ ...swissInfo, heightAssumed: true }, baseReceipt);
    assert.equal(assumedHeightReceipt.tier, 'contextual-assumed');

    const datumCaveatReceipt = assessSiteContextGeodeticTrust({
      ...swissInfo,
      issues: [{ code: 'datum-shift-unestablished', severity: 'warning', message: 'unverified datum' }],
    }, baseReceipt);
    assert.equal(datumCaveatReceipt.tier, 'contextual-assumed');

    const zeroControls = assessSiteContextGeodeticTrust(swissInfo, { ...baseReceipt, control_count: 0 });
    assert.equal(zeroControls.tier, 'declared-frame');

    const badShaReceipt = assessSiteContextGeodeticTrust(swissInfo, { ...baseReceipt, receipt_sha256: 'not-a-sha256' });
    assert.equal(badShaReceipt.tier, 'declared-frame');

    // Source grid digests require converted op + finite nonnegative accuracyMetres + 64-hex SHA-256 + no assumed sources + no caveats.
    assert.equal(
      assessSiteContextGeodeticTrust(makeSnapshotModel({
        operation: { kind: 'identity', description: 'identity', accuracyMetres: 0 },
      })).tier,
      'declared-frame',
    );
    assert.equal(
      assessSiteContextGeodeticTrust(makeSnapshotModel({
        operation: { kind: 'converted', description: 'unestablished', accuracyMetres: null },
      })).tier,
      'declared-frame',
    );
    assert.equal(
      assessSiteContextGeodeticTrust(makeSnapshotModel({ digests: ['short-id'] })).tier,
      'declared-frame',
    );
    assert.equal(
      assessSiteContextGeodeticTrust(makeSnapshotModel({ extraAssumedSource: true })).tier,
      'contextual-assumed',
    );
    const assumedWithReceipt = assessSiteContextGeodeticTrust(
      makeSnapshotModel({ extraAssumedSource: true, digests: ['d'.repeat(64)] }),
      { ...baseReceipt, grid_digests: ['d'.repeat(64)] },
    );
    assert.equal(assumedWithReceipt.tier, 'contextual-assumed');
    assert.equal(assumedWithReceipt.gridDigestCount, 0);
    assert.equal(assumedWithReceipt.receiptSha256Prefix, null);

    const mismatchedReceipt = assessSiteContextGeodeticTrust(
      makeSnapshotModel({ digests: ['d'.repeat(64)] }),
      { ...baseReceipt, grid_digests: ['b'.repeat(64)] },
    );
    assert.equal(mismatchedReceipt.tier, 'grid-converted');
    assert.equal(mismatchedReceipt.gridDigestCount, 1);
    assert.equal(mismatchedReceipt.receiptSha256Prefix, null);

    const emptyDigestsReceipt = assessSiteContextGeodeticTrust(
      makeSnapshotModel({ digests: ['d'.repeat(64)] }),
      { ...baseReceipt, grid_digests: [] },
    );
    assert.equal(emptyDigestsReceipt.tier, 'grid-converted');
    assert.equal(emptyDigestsReceipt.receiptSha256Prefix, null);

    const extraDigestsReceipt = assessSiteContextGeodeticTrust(
      makeSnapshotModel({ digests: [] }),
      { ...baseReceipt, grid_digests: ['b'.repeat(64)] },
    );
    assert.equal(extraDigestsReceipt.tier, 'declared-frame');
    assert.equal(extraDigestsReceipt.receiptSha256Prefix, null);

    const matchingReceipt = assessSiteContextGeodeticTrust(
      makeSnapshotModel({ digests: ['d'.repeat(64)] }),
      { ...baseReceipt, grid_digests: ['d'.repeat(64)] },
    );
    assert.equal(matchingReceipt.tier, 'survey-verified');
    assert.equal(matchingReceipt.gridDigestCount, 1);

    const invalidDigestReceipt = assessSiteContextGeodeticTrust(
      swissInfo,
      { ...baseReceipt, grid_digests: ['not-a-sha256'] },
    );
    assert.equal(invalidDigestReceipt.tier, 'declared-frame');
    assert.equal(invalidDigestReceipt.receiptSha256Prefix, null);

    assert.equal(
      assessSiteContextGeodeticTrust(makeSnapshotModel({
        issues: [{ code: 'elevation-accuracy-warning', severity: 'warning', message: 'caveat' }],
      })).tier,
      'contextual-assumed',
    );

    const manuallyMoved = assessSiteContextGeodeticTrust(
      makeSnapshotModel({ digests: ['d'.repeat(64)] }),
      { ...baseReceipt, grid_digests: ['d'.repeat(64)] },
      { placementEdited: true },
    );
    assert.equal(manuallyMoved.tier, 'contextual-assumed');
    assert.equal(manuallyMoved.receiptSha256Prefix, null);
    assert.equal(manuallyMoved.horizontalRmseM, null);
    assert.equal(manuallyMoved.verticalRmseM, null);
  });

  it('invalidates stored site-context placementReceipt when the user translates or rotates the model', () => {
    const initial = useViewerStore.getState();
    try {
      const receipt = {
        receipt_sha256: 'c'.repeat(64),
        horizontal_crs: 'EPSG:2056',
        vertical_crs: 'EPSG:5728',
        grid_digests: [],
        control_count: 3,
        horizontal_rmse_m: 0.01,
        vertical_rmse_m: 0.01,
        max_horizontal_error_m: 0.02,
        max_vertical_error_m: 0.02,
        passed: true,
        residuals: [],
      };
      const verifiedInfo: SiteContextModelInfo = {
        kind: 'terrain',
        attribution: [],
        issues: [],
        complete: true,
        origin: [2_600_000, 1_200_000, 500],
        legacySwiss: true,
        placementReceipt: receipt,
      };
      useViewerStore.setState({
        models: new Map([['ctx-move', fixtureModel('ctx-move')], ['ctx-rot', fixtureModel('ctx-rot')]]),
        siteContextModels: new Map([['ctx-move', verifiedInfo], ['ctx-rot', verifiedInfo]]),
      });
      assert.equal(assessSiteContextGeodeticTrust(useViewerStore.getState().siteContextModels.get('ctx-move')!).tier, 'survey-verified');

      // Translate ctx-move via canonical placement slice actions.
      useViewerStore.getState().openReposition(['ctx-move']);
      useViewerStore.getState().previewModelTranslation([2.5, 0, 0]);
      useViewerStore.getState().applyModelTranslation();
      const afterMove = useViewerStore.getState().siteContextModels.get('ctx-move')!;
      assert.equal(afterMove.placementReceipt, undefined);
      assert.notEqual(assessSiteContextGeodeticTrust(afterMove).tier, 'survey-verified');

      // Rotate ctx-rot via canonical placement slice action.
      useViewerStore.getState().setModelRotation(['ctx-rot'], { angle: 0.25, pivot: [0, 0, 0] });
      const afterRot = useViewerStore.getState().siteContextModels.get('ctx-rot')!;
      assert.equal(afterRot.placementReceipt, undefined);
      assert.notEqual(assessSiteContextGeodeticTrust(afterRot).tier, 'survey-verified');
    } finally {
      useViewerStore.setState(initial, true);
    }
  });
});
