/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import assert from 'node:assert/strict';
import { afterEach, test } from 'node:test';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';
import { NOOP_LOAD_TRACE } from '@ifc-lite/load-trace';
import {
  decodeContextSnapshotGlb,
  encodeContextSnapshotGlb,
  freezeContextSnapshot,
  type CityModelData,
  type JsonValue,
} from '@ifc-lite/site-context';
import { resetFeaturesForTest } from '@/lib/features';
import { siteContextSpatialReference } from '@/lib/site-context/site-context-model';
import {
  FOOTPRINT_GROUND_UNAVAILABLE,
  inspectFootprintGroundState,
  isApproximateContextSnapshot,
  snapshotAdmissionRefusal,
} from '@/lib/site-context/site-context-snapshot';
import { extractTerrainGroundGrid } from '@/lib/site-context/terrain-ground-grid';
import { markContextGpuOwnership } from '@/lib/site-context/context-budget-session';
import { clearSceneSupersedingReplays } from '@/components/viewer/geometry-rebuild';
import { useViewerStore, type FederatedModel } from '@/store';
import { fixtureModel } from '@/test/store-fixture';
import { appearanceInstanceScene } from '@/test/appearance-instance-scene';
import { decodeElevationContext } from './elevationContextDecode';
import { decodeFootprintContext } from './footprintContextDecode';
import { loadCityModel } from './cityModelLoad';
import { loadSiteContextModel } from './siteContextLoad';
import { assertIssuesTranslated } from '@/test/translated-issues';

const here = dirname(fileURLToPath(import.meta.url));
const rastersFixturePath = resolve(here, '../../../../../packages/site-context/src/providers/__fixtures__/elevation-rasters.json');
function loadAreaCogFixture(): Uint8Array {
  const json = JSON.parse(readFileSync(rastersFixturePath, 'utf8')) as { files: { area: string } };
  return Uint8Array.from(atob(json.files.area), (c) => c.charCodeAt(0));
}

function terrariumPixels(elevationMetres: number): Uint8ClampedArray {
  const encoded = Math.round((elevationMetres + 32_768) * 256);
  const r = (encoded >> 16) & 0xff;
  const g = (encoded >> 8) & 0xff;
  const b = encoded & 0xff;
  const pixels = new Uint8ClampedArray(512 * 512 * 4);
  for (let i = 0; i < pixels.length; i += 4) {
    pixels[i] = r;
    pixels[i + 1] = g;
    pixels[i + 2] = b;
    pixels[i + 3] = 255;
  }
  return pixels;
}

function stubBuildHeightGrid(bytes: Uint8Array): CityModelData {
  const input = JSON.parse(new TextDecoder().decode(bytes)) as {
    width: number; height: number; positions: number[][]; valid: boolean[];
    metadata: Record<string, JsonValue>;
  };
  const first = input.positions.find((_, i) => input.valid[i]) ?? [0, 0, 0];
  return {
    version: '2.0',
    complete: input.valid.every(Boolean),
    diagnostics: [],
    metadata: input.metadata,
    features: [{
      id: 'terrain-grid',
      object_type: 'TINRelief',
      parents: [],
      children: [],
      attributes: {},
      origin: [first[0], first[1], first[2]],
      mesh: {
        positions: [0, 0, 0, 10, 0, 0, 0, 10, 0],
        normals: [0, 0, 1, 0, 0, 1, 0, 0, 1],
        indices: [0, 1, 2],
        parts: [{ name: 'TINRelief', first_index: 0, index_count: 3, geometry_index: 0, surface_index: 0, boundary_path: [0], lod: '1', semantic: null }],
      },
    }],
  };
}

function syntheticOvertureModel(): CityModelData {
  return {
    version: '2.0',
    complete: true,
    diagnostics: [],
    metadata: {
      artifact_kind: 'context-footprint-intermediate-v1',
      horizontal_crs: 'OGC:CRS84',
      height_reference: 'unknown',
      massing: 'disabled',
      trusted_placement: false,
      release: 'Overture 2026-12-01.0',
      license: 'ODbL-1.0',
      terms_url: 'https://docs.overturemaps.org/attribution/',
      attribution: '© OpenStreetMap contributors, Overture Maps Foundation. Building sources here: OpenStreetMap',
    },
    features: [{
      id: 'overture-bldg-1',
      object_type: 'Building',
      parents: [],
      children: [],
      attributes: { source_wkb_hex: '010300000000000000', source_height: 14, source_min_height: 0 },
      origin: [8.53, 47.37, 0],
      mesh: {
        positions: [0, 0, 0, 0.0002, 0, 0, 0.0002, 0.0002, 0, 0, 0.0002, 0],
        normals: [0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1],
        indices: [0, 1, 2, 0, 2, 3],
        parts: [{ name: 'GroundSurface', first_index: 0, index_count: 6, geometry_index: 0, surface_index: 0, boundary_path: [0], lod: '0', semantic: null }],
      },
    }],
  };
}

afterEach(() => {
  resetFeaturesForTest();
});

test('no-operator terrain loads directly from Mapterhorn, blocks /api/context/*, and replays as approximate backdrop', async () => {
  const hosts = new Set<string>();
  const snapshot = await decodeElevationContext([8.53, 47.37, 8.54, 47.38], {
    endpoint: '',
    initWasm: async () => {},
    decoderVersion: 'test-wasm',
    buildHeightGrid: stubBuildHeightGrid,
    buildHeightGridSeam: () => null,
    decodeTile: async () => terrariumPixels(408),
    fetch: async (url) => {
      assert.doesNotMatch(url, /\/api\/context\//, 'operator API must never be called in browser-direct mode');
      hosts.add(new URL(url).host);
      if (!url.includes('/12/')) return new Response(null, { status: 404 });
      return new Response(new Uint8Array([1, 2, 3, 4]), { status: 200, headers: { 'content-type': 'image/webp' } });
    },
  });
  assert.deepEqual([...hosts], ['tiles.mapterhorn.com']);
  assert.equal(snapshot.sources[0].providerId, 'mapterhorn');
  assert.ok(snapshot.layers[0].issues.some((i) => i.code === 'context-heights-approximate'));

  const replay = await decodeContextSnapshotGlb(await encodeContextSnapshotGlb(snapshot));
  // Joins an anchor with a national/undeclared vertical datum without refusing.
  const anchorWithoutVertical = siteContextSpatialReference({ origin: [464_900, 5_246_700, 0], crs: 'EPSG:32632', verticalCrs: null }, 'terrain', false);
  assert.equal(snapshotAdmissionRefusal(replay, anchorWithoutVertical), null);
});

test('terrain automatically falls back to Planetary Computer Copernicus GLO-30 when Mapterhorn fails, and respects AbortSignal', async () => {
  const cogBytes = loadAreaCogFixture();
  const etag = '"0x8D-area-fixture"';
  const hosts = new Set<string>();
  const expiry = new Date(Date.now() + 60 * 60_000).toISOString();

  const snapshot = await decodeElevationContext([7.15, 46.65, 7.18, 46.68], {
    endpoint: '',
    initWasm: async () => {},
    decoderVersion: 'test-wasm',
    buildHeightGrid: stubBuildHeightGrid,
    buildHeightGridSeam: () => null,
    decodeTile: async () => terrariumPixels(408),
    fetch: async (url, init) => {
      assert.doesNotMatch(url, /\/api\/context\//);
      const host = new URL(url).host;
      hosts.add(host);
      if (host === 'tiles.mapterhorn.com') return new Response(null, { status: 503 });
      if (host === 'planetarycomputer.microsoft.com') {
        return new Response(JSON.stringify({ token: 'se=2099&sig=ok', 'msft:expiry': expiry }), { status: 200 });
      }
      if (host === 'elevationeuwest.blob.core.windows.net') {
        if (init?.method === 'HEAD') {
          return new Response(null, { status: 200, headers: { etag, 'content-length': String(cogBytes.byteLength), 'last-modified': 'Wed, 01 Jan 2025 00:00:00 GMT' } });
        }
        const headers = init?.headers as Record<string, string> | undefined;
        const m = /^bytes=(\d+)-(\d+)$/.exec(headers?.Range ?? '');
        assert.ok(m, 'expected explicit byte range');
        const start = Number(m[1]), end = Math.min(Number(m[2]), cogBytes.byteLength - 1);
        const slice = cogBytes.slice(start, end + 1);
        // Simulate Azure omitting Content-Range while returning 206 + ETag + Content-Length.
        return new Response(slice, { status: 206, headers: { etag, 'content-length': String(slice.byteLength) } });
      }
      throw new Error(`unexpected host ${host}`);
    },
  });

  assert.ok(hosts.has('tiles.mapterhorn.com'));
  assert.ok(hosts.has('planetarycomputer.microsoft.com'));
  assert.ok(hosts.has('elevationeuwest.blob.core.windows.net'));
  assert.equal(snapshot.sources[0].providerId, 'copernicus');
  assert.equal(snapshot.sources[0].provenance?.fallbackFrom, 'mapterhorn');
  assert.ok(snapshot.layers[0].issues.some((i) => i.code === 'elevation-provider-fallback'));

  // Cancelled loads abort immediately without attempting fallback.
  const ac = new AbortController();
  ac.abort(new Error('cancelled by user'));
  let fallbackTouched = false;
  await assert.rejects(
    decodeElevationContext([8.53, 47.37, 8.54, 47.38], {
      endpoint: '',
      signal: ac.signal,
      initWasm: async () => {},
      decoderVersion: 'test-wasm',
      buildHeightGrid: stubBuildHeightGrid,
      fetch: async (url) => {
        if (url.includes('planetarycomputer')) fallbackTouched = true;
        return new Response(null, { status: 503 });
      },
    }),
    /cancelled by user/,
  );
  assert.equal(fallbackTouched, false);
});

test('no-operator Overture footprints suppress 3D on terrain outage, retain plan-only/zero-ground, and recover without dropping existing layers', async () => {
  let extrudeCalls = 0;
  const extrudeStub = (json: string) => {
    extrudeCalls++;
    const reqs = JSON.parse(json) as Array<{ id: string; height: { kind: string; height_m: number } }>;
    return JSON.stringify(reqs.map((req) => ({
      id: req.id,
      origin: [0, 0, 0],
      positions: [0, 0, 0, 1, 0, 0, 0, 1, req.height.height_m],
      normals: [0, 0, 1, 0, 0, 1, 0, 0, 1],
      indices: [0, 1, 2],
      parts: [{ name: 'WallSurface', first_index: 0, index_count: 3 }],
      estimated: req.height.kind === 'estimated',
      height_provenance: req.height.kind,
      height_m: req.height.height_m,
      min_height_m: 0,
    })));
  };

  // Terrain ground succeeds -> buildings seated on ground.
  const grounded = await decodeFootprintContext([8.53, 47.37, 8.54, 47.38], 'EPSG:32632', '', 'estimated', undefined, {
    readPublicFootprints: async () => ({ model: syntheticOvertureModel(), release: '2026-12-01.0', transport: { requests: 4, bytes: 2048 } }),
    readTerrainGround: async () => () => 689,
    extrude: extrudeStub,
  });
  assert.equal(grounded.sources[0].providerId, 'overture-maps');
  assert.equal(grounded.sources[0].provenance?.transport, 'browser-range-reads');
  assert.equal(grounded.layers[0].attribution[0].licence, 'ODbL-1.0');
  assert.ok(grounded.layers[0].features[0].mesh);
  const groundedAttrs = (grounded.layers[0].features[0].attributes.FootprintPreview as { Attributes?: { ground_elevation_m?: number } }).Attributes;
  assert.equal(groundedAttrs?.ground_elevation_m, 689);
  assert.equal(isApproximateContextSnapshot(grounded), true);
  assert.deepEqual(inspectFootprintGroundState(grounded.layers[0]), {
    status: 'grounded',
    placedCount: 1,
    unplacedCount: 0,
    totalCount: 1,
    approximatePreview: true,
    groundIssue: null,
  });
  await assert.rejects(freezeContextSnapshot(await encodeContextSnapshotGlb(grounded)), /does not explicitly allow export/);

  // Measured snapshots (without context-heights-approximate) still strictly refuse undeclared/mismatched vertical datums.
  const measuredSnapshot = {
    ...grounded,
    frame: { ...grounded.frame, verticalCrs: 'EPSG:3855' },
    layers: grounded.layers.map((layer) => ({
      ...layer,
      issues: layer.issues.filter((i) => i.code !== 'context-heights-approximate'),
    })),
  };
  assert.equal(isApproximateContextSnapshot(measuredSnapshot), false);
  const undeclaredAnchor = siteContextSpatialReference({ origin: [464_900, 5_246_700, 0], crs: 'EPSG:32632', verticalCrs: null }, 'terrain', false);
  assert.match(snapshotAdmissionRefusal(measuredSnapshot, undeclaredAnchor) ?? '', /need declared vertical CRSs/);
  const mismatchedAnchor = siteContextSpatialReference({ origin: [464_900, 5_246_700, 0], crs: 'EPSG:32632', verticalCrs: 'EPSG:5728' }, 'terrain', false);
  assert.match(snapshotAdmissionRefusal(measuredSnapshot, mismatchedAnchor) ?? '', /No vertical conversion was performed/);

  // Valid measured zero (0 m sea level) is NEVER treated as missing in either 3D mode.
  for (const mode of ['estimated', 'source-heights'] as const) {
    const seaLevel = await decodeFootprintContext([8.53, 47.37, 8.54, 47.38], 'EPSG:32632', '', mode, undefined, {
      readPublicFootprints: async () => ({ model: syntheticOvertureModel(), release: '2026-12-01.0', transport: { requests: 4, bytes: 2048 } }),
      readTerrainGround: async () => () => 0,
      extrude: extrudeStub,
    });
    const feature = seaLevel.layers[0].features[0];
    assert.ok(feature.mesh, `valid measured 0 m ground must produce 3D mesh in ${mode} mode`);
    const attrs = (feature.attributes.FootprintPreview as { Attributes?: { ground_elevation_m?: number } }).Attributes;
    assert.equal(attrs?.ground_elevation_m, 0);
    assert.equal(seaLevel.layers[0].complete, true);
    assert.equal(seaLevel.layers[0].issues.some((i) => i.code === FOOTPRINT_GROUND_UNAVAILABLE || i.code === 'footprint-preview-unplaced'), false);
    assert.equal(inspectFootprintGroundState(seaLevel.layers[0]).status, 'grounded');
  }

  // Full terrain outage in 3D modes -> Overture records & ODbL attribution preserved, 3D suppressed (0 Z=0 meshes), explicit warning.
  for (const mode of ['estimated', 'source-heights'] as const) {
    const callsBefore = extrudeCalls;
    const terrainFailed = await decodeFootprintContext([8.53, 47.37, 8.54, 47.38], 'EPSG:32632', '', mode, undefined, {
      readPublicFootprints: async () => ({ model: syntheticOvertureModel(), release: '2026-12-01.0', transport: { requests: 4, bytes: 2048 } }),
      readTerrainGround: async () => { throw new Error('terrain host offline'); },
      extrude: extrudeStub,
    });
    assert.equal(extrudeCalls, callsBefore, `3D extrusion must not run during terrain outage (${mode})`);
    assert.equal(terrainFailed.layers[0].features.length, 1, 'fetched footprint record must be preserved');
    assert.equal(terrainFailed.layers[0].features[0].sourceObjectId, 'overture-bldg-1');
    assert.equal(terrainFailed.layers[0].features[0].mesh, null, 'must never place buildings at fabricated Z=0 during terrain outage');
    assert.equal(terrainFailed.layers[0].complete, false);
    assert.equal(terrainFailed.layers[0].coverage.status, 'partial');
    assert.equal(terrainFailed.layers[0].coverage.receivedExtent, null);
    assert.equal(terrainFailed.layers[0].attribution[0].licence, 'ODbL-1.0');
    assert.equal(terrainFailed.layers[0].issues[0].code, FOOTPRINT_GROUND_UNAVAILABLE);
    assert.equal(terrainFailed.layers[0].issues[0].count, 1);
    const groundState = inspectFootprintGroundState(terrainFailed.layers[0]);
    assert.equal(groundState.status, 'ground-unavailable');
    assert.equal(groundState.placedCount, 0);
    assert.equal(groundState.unplacedCount, 1);
    assert.equal(groundState.approximatePreview, true);
    const roundTripped = await decodeContextSnapshotGlb(await encodeContextSnapshotGlb(terrainFailed));
    assert.equal(roundTripped.layers[0].features.length, 1);
    assert.equal(roundTripped.layers[0].features[0].mesh, null);
    assert.equal(roundTripped.layers[0].issues[0].code, FOOTPRINT_GROUND_UNAVAILABLE);
  }

  // Explicit Flat 2D (planar) mode stays available independently during a full terrain outage.
  let terrainAttempted = false;
  const planarOutage = await decodeFootprintContext([8.53, 47.37, 8.54, 47.38], 'EPSG:32632', '', 'planar', undefined, {
    readPublicFootprints: async () => ({ model: syntheticOvertureModel(), release: '2026-12-01.0', transport: { requests: 4, bytes: 2048 } }),
    readTerrainGround: async () => { terrainAttempted = true; throw new Error('terrain host offline'); },
    extrude: extrudeStub,
  });
  assert.equal(terrainAttempted, false, 'planar mode must not require terrain ground');
  assert.ok(planarOutage.layers[0].features[0].mesh, 'explicit Flat 2D mode still emits plan-only footprint geometry');
  assert.ok(planarOutage.layers[0].issues.some((i) => i.code === 'footprint-visualization-plane-only'));
  assert.equal(inspectFootprintGroundState(planarOutage.layers[0]).status, 'planar-only');

  // extractTerrainGroundGrid exposes approximateHeights for approximate terrain without inventing a measured verticalCrs.
  const gridStore = useViewerStore.getState();
  try {
    const terrainRef = siteContextSpatialReference({ origin: [500_000, 4_500_000, 0], crs: 'EPSG:32633', verticalCrs: 'EPSG:3855' }, 'terrain', true, true);
    const terrainMesh = {
      expressId: 1,
      positions: new Float32Array([0, 689, 0, 100, 689, 0, 100, 689, -100, 0, 689, -100]),
      normals: new Float32Array([0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1, 0]),
      indices: new Uint32Array([0, 1, 2, 0, 2, 3]),
      color: [0.5, 0.5, 0.5, 1] as [number, number, number, number],
      ifcType: 'IfcGeographicElement',
    };
    const terrainModel = {
      ...fixtureModel('approx-terrain'),
      spatialReference: terrainRef,
      geometryResult: {
        meshes: [terrainMesh],
        totalTriangles: 2,
        totalVertices: 4,
        coordinateInfo: {
          originShift: { x: 0, y: 0, z: 0 },
          originalBounds: { min: { x: 0, y: 689, z: -100 }, max: { x: 100, y: 689, z: 0 } },
          shiftedBounds: { min: { x: 0, y: 689, z: -100 }, max: { x: 100, y: 689, z: 0 } },
          hasLargeCoordinates: false,
        },
      },
    } as unknown as FederatedModel;
    useViewerStore.setState({
      models: new Map([['approx-terrain', terrainModel]]),
      siteContextModels: new Map([['approx-terrain', {
        kind: 'terrain',
        attribution: [],
        issues: [{ code: 'context-heights-approximate', severity: 'warning', message: 'Approximate terrain' }],
        complete: true,
        origin: [500_000, 4_500_000, 0],
      }]]),
    });
    const extracted = extractTerrainGroundGrid('EPSG:32633', 2, [500_050, 4_500_050]);
    assert.ok(extracted);
    assert.equal(extracted.verticalCrs, undefined, 'approximate terrain must not assert a measured verticalCrs');
    assert.equal(extracted.approximateHeights, true, 'approximate terrain must explicitly tag approximateHeights');
  } finally {
    useViewerStore.setState(gridStore, true);
  }

  // End-to-end outage & recovery through loadSiteContextModel: existing placed buildings stay intact during outage, then update on recovery.
  const initialStore = useViewerStore.getState();
  const budgetScene = appearanceInstanceScene([]);
  try {
    const loadGlb = async (modelId: string, bytes: Uint8Array): Promise<{ ok: boolean; errors: Array<{ code: string; message: string }> }> => {
      const errors: Array<{ code: string; message: string }> = [];
      let finalized = false;
      await loadSiteContextModel({
        buffer: bytes.slice().buffer,
        modelId,
        fileName: 'buildings.context.glb',
        fileSizeMB: 0.01,
        targetKind: 'federated',
        totalStartTime: 0,
        wasHidden: false,
        trace: NOOP_LOAD_TRACE,
        isStale: () => false,
        setProgress: () => {},
        settleLoadUi: () => {},
        onPrimary: () => {},
        finalize: async (dataStore, geometryResult) => {
          const model = { ...fixtureModel(modelId), name: 'buildings.context.glb', ifcDataStore: dataStore, geometryResult, loadedAt: Date.now() } as unknown as FederatedModel;
          useViewerStore.setState((s) => ({ models: new Map([...s.models, [modelId, model]]) }));
          markContextGpuOwnership(budgetScene.scene, geometryResult.meshes);
          budgetScene.scene.appendToBatches(geometryResult.meshes, budgetScene.device, budgetScene.pipeline, false);
          finalized = true;
        },
        loadSibling: () => {},
        onError: (code, message) => { errors.push({ code, message }); },
      });
      return { ok: finalized && errors.length === 0, errors };
    };

    // 1. Grounded initial load (~689 m) succeeds.
    const first = await loadGlb('bldg-grounded', await encodeContextSnapshotGlb(grounded));
    assert.equal(first.ok, true);
    assert.equal(useViewerStore.getState().siteContextCategories.buildings?.modelId, 'bldg-grounded');
    assert.ok(useViewerStore.getState().models.has('bldg-grounded'));

    // 2. Full terrain outage (both Mapterhorn and Planetary Computer HTTP 503) suppresses 3D and retains existing grounded buildings.
    const outageSnapshot = await decodeFootprintContext([8.53, 47.37, 8.54, 47.38], 'EPSG:32632', '', 'estimated', undefined, {
      readPublicFootprints: async () => ({ model: syntheticOvertureModel(), release: '2026-12-01.0', transport: { requests: 4, bytes: 2048 } }),
      fetch: async () => new Response(null, { status: 503 }),
      extrude: extrudeStub,
    });
    const duringOutage = await loadGlb('bldg-outage', await encodeContextSnapshotGlb(outageSnapshot));
    assert.equal(duringOutage.ok, false);
    assert.equal(duringOutage.errors[0]?.code, 'no-geometry');
    assert.match(duringOutage.errors[0]?.message ?? '', /3D building placement suppressed/);
    assert.equal(useViewerStore.getState().models.has('bldg-outage'), false, 'unplaced outage attempt must not enter scene');
    assert.equal(useViewerStore.getState().models.has('bldg-grounded'), true, 'existing grounded buildings must remain in scene');
    assert.equal(useViewerStore.getState().siteContextCategories.buildings?.modelId, 'bldg-grounded');

    // 3. Terrain recovers -> new grounded load (~692 m) succeeds and replaces the previous layer.
    const recoveredSnapshot = await decodeFootprintContext([8.53, 47.37, 8.54, 47.38], 'EPSG:32632', '', 'estimated', undefined, {
      readPublicFootprints: async () => ({ model: syntheticOvertureModel(), release: '2026-12-01.0', transport: { requests: 4, bytes: 2048 } }),
      readTerrainGround: async () => () => 692,
      extrude: extrudeStub,
    });
    const recovered = await loadGlb('bldg-recovered', await encodeContextSnapshotGlb(recoveredSnapshot));
    assert.equal(recovered.ok, true);
    assert.equal(useViewerStore.getState().models.has('bldg-recovered'), true);
    assert.equal(useViewerStore.getState().models.has('bldg-grounded'), false);
    assert.equal(useViewerStore.getState().siteContextCategories.buildings?.modelId, 'bldg-recovered');
  } finally {
    useViewerStore.setState(initialStore, true);
    clearSceneSupersedingReplays(budgetScene.scene);
  }

  // Building source fails -> error surfaces cleanly.
  await assert.rejects(
    decodeFootprintContext([8.53, 47.37, 8.54, 47.38], 'EPSG:32632', '', 'estimated', undefined, {
      readPublicFootprints: async () => { throw new Error('Overture buildings unavailable (HTTP 503)'); },
      readTerrainGround: async () => () => 408,
      extrude: extrudeStub,
    }),
    /Overture buildings unavailable/,
  );
});

test('privacy.third-party refusal blocks context-source ingest', async t => {
  resetFeaturesForTest({ default: 'all', disable: ['privacy.third-party'] });
  const fetched = t.mock.method(globalThis, 'fetch', async () => { throw new Error('no request may go out'); });
  const bounds = [4.88, 52.37, 4.89, 52.38];
  // The second one would also need a datum grid from cdn.proj.org.
  for (const source of [{ provider: 'copernicus-pilot', bounds }, { provider: 'prepared-footprints', bounds, targetCrs: 'EPSG:28992' }]) {
    await assert.rejects(
      loadCityModel({
        file: new File([JSON.stringify({ type: 'IfcLiteContextSource', version: 1, ...source })], 'site.context.json', { type: 'application/json' }),
        signal: new AbortController().signal,
        contentKind: 'context-source',
        modelId: 'ctx-1',
        fileName: 'site.context.json',
        fileSizeMB: 0.001,
        targetKind: 'federated',
        totalStartTime: 0,
        wasHidden: false,
        trace: NOOP_LOAD_TRACE,
        isStale: () => false,
        setProgress: () => {},
        settleLoadUi: () => {},
        onPrimary: () => {},
        finalize: async () => {},
        loadSibling: () => {},
        onError: () => {},
      }),
      /Third-party site context services are disabled/,
    );
  }
  assert.equal(fetched.mock.callCount(), 0);
});

const TOKYO: [number, number, number, number] = [139.7668, 35.681, 139.7674, 35.6814];
const directTerrain = {
  endpoint: '', initWasm: async () => {}, decoderVersion: 'test', buildHeightGrid: stubBuildHeightGrid,
};

test('Tokyo direct terrain survives the worker GLB boundary without inventing a vertical CRS or export rights', async () => {
  const pixels = new Uint8ClampedArray(256 * 256 * 4);
  for (let i = 0; i < pixels.length; i += 4) pixels.set([0, 1, 84, 255], i);
  // One missing sample near the edge of the Tokyo window. It must stay open through GLB replay.
  pixels.set([128, 0, 0, 255], (169 * 256 + 246) * 4);
  const snapshot = await decodeElevationContext(TOKYO, {
    ...directTerrain, decodeTile: async () => pixels,
    fetch: async () => new Response(Uint8Array.from(Buffer.from('89504e470d0a1a0a0000000d4948445200000100000001000802000000', 'hex')),
      { headers: { 'content-type': 'image/png' } }),
  });
  const bytes = await encodeContextSnapshotGlb(snapshot);
  const replay = await decodeContextSnapshotGlb(bytes);
  assert.equal(replay.sources[0].datasetId, 'gsi-dem10b');
  assert.equal(replay.frame.verticalCrs, null);
  assert.equal(replay.frame.origin[2], 3.4);
  assert.equal(replay.layers[0].coverage.status, 'partial');
  assert.ok(replay.layers[0].issues.some(issue => issue.code === 'gsi-terrain-partial'));
  assert.equal(replay.layers[0].attribution[0].termsUrl, 'https://maps.gsi.go.jp/development/ichiran.html');
  // The unconverted-height and gap notices reach other languages too.
  assertIssuesTranslated(replay.layers[0].issues);
  assert.ok(isApproximateContextSnapshot(replay));
  const anchor = siteContextSpatialReference({ origin: [388433, 3949290, 0], crs: 'EPSG:32654', verticalCrs: null }, 'terrain', false);
  assert.equal(snapshotAdmissionRefusal(replay, anchor), null);
  await assert.rejects(freezeContextSnapshot(bytes), /does not explicitly allow export/);
});

test('GSI outage replaces the whole grid with worldwide relief, while cancellation stops before fallback', async () => {
  const hosts = new Set<string>();
  const snapshot = await decodeElevationContext(TOKYO, {
    ...directTerrain, decodeTile: async () => terrariumPixels(4),
    fetch: async url => {
      hosts.add(new URL(url).hostname);
      return url.endsWith('.png') ? new Response(null, { status: 404 }) : new Response(new Uint8Array([1]));
    },
  });
  assert.deepEqual([...hosts], ['cyberjapandata.gsi.go.jp', 'tiles.mapterhorn.com']);
  assert.deepEqual(snapshot.sources.map(source => source.providerId), ['mapterhorn']);
  assert.match(snapshot.layers[0].issues.find(issue => issue.code === 'gsi-terrain-fallback')?.message ?? '', /GSI terrain unavailable/);
  assertIssuesTranslated(snapshot.layers[0].issues);
  const controller = new AbortController();
  let calls = 0;
  await assert.rejects(decodeElevationContext(TOKYO, {
    ...directTerrain, signal: controller.signal, fetch: async () => {
      calls++;
      controller.abort(new Error('user cancelled'));
      throw new Error('network stopped');
    },
  }), /user cancelled/);
  assert.equal(calls, 1);
});

test('explicit Planetary Computer configuration bypasses GSI in Tokyo', async () => {
  const hosts = new Set<string>();
  await assert.rejects(decodeElevationContext(TOKYO, {
    ...directTerrain, endpoint: 'planetary-computer',
    fetch: async url => { hosts.add(new URL(url).hostname); throw new Error('offline'); },
  }));
  assert.deepEqual([...hosts], ['planetarycomputer.microsoft.com']);
});
