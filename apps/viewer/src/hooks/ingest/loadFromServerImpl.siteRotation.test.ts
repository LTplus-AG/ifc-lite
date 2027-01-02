/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Regression tests for #16113 item 5:
 * Opening a moved and turned site through the processing server must preserve
 * the site's rotation in both 3D display (flat meshes + GPU-instanced shards)
 * and world-position metadata (`coordinateInfo`, `instancedGeometryAabbs`).
 */

import '@/test/setup-dom.js';
import { afterEach, describe, it, mock } from 'node:test';
import assert from 'node:assert/strict';
import { decodeInstancedShard, type CoordinateInfo, type MeshData } from '@ifc-lite/geometry';
import { ifcToViewerAxes, totalYupOffset, viewerToIfcAxes } from '@ifc-lite/geometry/world-frame';
import {
  IfcServerClient,
  type MeshCoordinateSpace,
  type ModelMetadata,
  type ParquetParseResponse,
  type ParseResponse,
  type ProcessingStats,
  type SharedShape,
  type SharedShapeOccurrence,
} from '@ifc-lite/server-client';
import { prepareInstancedRender } from '../../../../../packages/renderer/src/instanced-render.js';
import { setProcessingServerUrl, getProcessingServerUrl } from '@/lib/processing-server';
import { joinFederationFrame } from './servedFederationFrame.js';
import { loadFromServerImpl } from './loadFromServerImpl.js';
import type { ServedModelSink } from './processedModelLoad.js';
import { INSTANCE_MIN_OCCURRENCES } from '@/utils/serverInstancing';

// Exact 3-4-5 right triangle rotation: atan2(4, 3) = 53.130102... deg.
const COS = 0.6;
const SIN = 0.8;
const SITE_T: readonly [number, number, number] = [1_600_000, 1_200_000, 400];
const SITE_TRANSFORM: number[] = [
  COS, SIN, 0, 0,
  -SIN, COS, 0, 0,
  0, 0, 1, 0,
  SITE_T[0], SITE_T[1], SITE_T[2], 1,
];
const SITE_ANGLE = Math.atan2(SIN, COS);

const STATS: ProcessingStats = {
  total_meshes: 12,
  total_vertices: 100,
  total_triangles: 40,
  parse_time_ms: 1,
  entity_scan_time_ms: 1,
  lookup_time_ms: 1,
  preprocess_time_ms: 1,
  geometry_time_ms: 1,
  total_time_ms: 5,
  from_cache: false,
};

function metadata(originShift: [number, number, number] = [...SITE_T], isGeo = true): ModelMetadata {
  return {
    schema_version: 'IFC4',
    entity_count: 50,
    geometry_entity_count: 12,
    coordinate_info: {
      origin_shift: originShift,
      is_geo_referenced: isGeo,
    },
  };
}

/** IFC Z-up local point -> IFC Z-up world point under SITE_TRANSFORM. */
function localZupToWorldZup(p: readonly [number, number, number]): [number, number, number] {
  return [
    COS * p[0] - SIN * p[1] + SITE_T[0],
    SIN * p[0] + COS * p[1] + SITE_T[1],
    p[2] + SITE_T[2],
  ];
}

/** IFC Z-up local direction -> IFC Z-up world direction under SITE_TRANSFORM. */
function localZupDirToWorldZup(v: readonly [number, number, number]): [number, number, number] {
  return [
    COS * v[0] - SIN * v[1],
    SIN * v[0] + COS * v[1],
    v[2],
  ];
}

function zupToYupTuple(p: readonly [number, number, number]): [number, number, number] {
  const v = ifcToViewerAxes({ x: p[0], y: p[1], z: p[2] });
  return [v.x, v.y, v.z];
}

function meshWorldVerticesZup(mesh: MeshData, info: CoordinateInfo): [number, number, number][] {
  const shift = totalYupOffset(info);
  const origin = mesh.origin ?? [0, 0, 0];
  const out: [number, number, number][] = [];
  for (let i = 0; i < mesh.positions.length; i += 3) {
    const yup = {
      x: mesh.positions[i] + origin[0] + shift.x,
      y: mesh.positions[i + 1] + origin[1] + shift.y,
      z: mesh.positions[i + 2] + origin[2] + shift.z,
    };
    const zup = viewerToIfcAxes(yup);
    out.push([zup.x, zup.y, zup.z]);
  }
  return out;
}

function meshNormalsZup(mesh: MeshData): [number, number, number][] {
  const out: [number, number, number][] = [];
  for (let i = 0; i < mesh.normals.length; i += 3) {
    const zup = viewerToIfcAxes({ x: mesh.normals[i], y: mesh.normals[i + 1], z: mesh.normals[i + 2] });
    out.push([zup.x, zup.y, zup.z]);
  }
  return out;
}

/** World IFC Z-up vertices drawn by GPU-instanced shards, via the renderer's own matrix prep. */
function shardWorldVerticesZup(shards: readonly ArrayBuffer[], info: CoordinateInfo): Map<number, [number, number, number][]> {
  const shift = totalYupOffset(info);
  const out = new Map<number, [number, number, number][]>();
  for (const bytes of shards) {
    for (const tmpl of prepareInstancedRender(decodeInstancedShard(bytes))) {
      const dv = new DataView(tmpl.instanceBuffer);
      const stride = tmpl.instanceBuffer.byteLength / tmpl.instanceCount;
      for (let i = 0; i < tmpl.instanceCount; i++) {
        const base = i * stride;
        const m = Array.from({ length: 12 }, (_, k) => dv.getFloat32(base + k * 4, true));
        const a = tmpl.canonicalAnchors.subarray(i * 3, i * 3 + 3);
        const verts: [number, number, number][] = [];
        for (let v = 0; v < tmpl.positions.length; v += 3) {
          const [x, y, z] = [tmpl.positions[v], tmpl.positions[v + 1], tmpl.positions[v + 2]];
          const yup = {
            x: m[0] * x + m[4] * y + m[8] * z + a[0] + shift.x,
            y: m[1] * x + m[5] * y + m[9] * z + a[1] + shift.y,
            z: m[2] * x + m[6] * y + m[10] * z + a[2] + shift.z,
          };
          const zup = viewerToIfcAxes(yup);
          verts.push([zup.x, zup.y, zup.z]);
        }
        out.set(tmpl.entityIds[i], verts);
      }
    }
  }
  return out;
}

function assertVec3Close(got: readonly [number, number, number], want: readonly [number, number, number], eps: number, label: string): void {
  for (let i = 0; i < 3; i++) {
    assert.ok(Math.abs(got[i] - want[i]) <= eps, `${label}[${i}]: got ${got[i]}, want ${want[i]} (diff ${Math.abs(got[i] - want[i])})`);
  }
}

/** Build a small site-local Parquet payload: flat meshes (with/without origin) + instanced & flat-fallback shared shapes. */
function buildSiteLocalParquetPayload(
  space: MeshCoordinateSpace | undefined,
  siteTransform: number[] | undefined,
): ParquetParseResponse {
  // Wall #10 (no origin): local Z-up triangle spanning x=0..20, y=0..4, z=0..3
  const wallLocalZ: [number, number, number][] = [[0, 0, 0], [20, 0, 0], [20, 4, 3]];
  const wallNormZ: [number, number, number] = [0, -1, 0];
  const wallPosYup = new Float32Array(wallLocalZ.flatMap(zupToYupTuple));
  const wallNormYup = new Float32Array([wallNormZ, wallNormZ, wallNormZ].flatMap(zupToYupTuple));

  // Slab #11 (with per-mesh origin [10, 5, 3] in local Z-up): local vertices [0,0,0], [4,0,0], [0,2,0]
  const slabOriginZ: [number, number, number] = [10, 5, 3];
  const slabVertsZ: [number, number, number][] = [[0, 0, 0], [4, 0, 0], [0, 2, 0]];
  const slabNormZ: [number, number, number] = [0, 0, 1];

  // Shared column template (local Z-up L-shape): [0,0,0], [1,0,0], [0,0.5,3]
  const colVertsZ: [number, number, number][] = [[0, 0, 0], [1, 0, 0], [0, 0.5, 3]];
  const colPosYup = new Float32Array(colVertsZ.flatMap(zupToYupTuple));
  const colNormYup = new Float32Array([0, 1, 0, 0, 1, 0, 0, 1, 0]);
  const colIdx = new Uint32Array([0, 1, 2]);

  // 90 deg yaw about +Z in IFC Z-up => in Y-up, +90 deg about +Y: (x, y, z) -> (z, y, -x) => [0,0,1, 0,1,0, -1,0,0]
  const OCC_YAW_90_YUP = [0, 0, 1, 0, 1, 0, -1, 0, 0];

  // >= INSTANCE_MIN_OCCURRENCES occurrences so ServedInstancing puts them into an IFNS shard.
  const instancedOccurrences: SharedShapeOccurrence[] = Array.from({ length: INSTANCE_MIN_OCCURRENCES }, (_, k) => ({
    express_id: 100 + k,
    ifc_type: 'IfcColumn',
    color: [0.7, 0.7, 0.7, 1],
    origin: zupToYupTuple([2 + k * 2, 3, 0]),
    ...(k === 1 ? { rotation: OCC_YAW_90_YUP } : {}),
  }));

  // 2 occurrences (< INSTANCE_MIN_OCCURRENCES) so ServedInstancing emits them as flat fallback meshes.
  const fallbackOccurrences: SharedShapeOccurrence[] = [
    { express_id: 200, ifc_type: 'IfcBeam', color: [0.6, 0.5, 0.4, 1], origin: zupToYupTuple([12, 8, 3]) },
    { express_id: 201, ifc_type: 'IfcBeam', color: [0.6, 0.5, 0.4, 1], origin: zupToYupTuple([14, 8, 3]), rotation: OCC_YAW_90_YUP },
  ];

  const sharedShapes: SharedShape[] = [
    {
      vertex_start: 0, index_start: 0, stream_wide: true,
      positions: colPosYup, normals: colNormYup, indices: colIdx,
      occurrences: instancedOccurrences,
    },
    {
      vertex_start: 100, index_start: 100, stream_wide: true,
      positions: colPosYup, normals: colNormYup, indices: colIdx,
      occurrences: fallbackOccurrences,
    },
  ];

  return {
    cache_key: 'test-site-rotation-parquet',
    meshes: [
      {
        express_id: 10, ifc_type: 'IfcWall',
        positions: wallPosYup, normals: wallNormYup, indices: new Uint32Array([0, 1, 2]),
        color: [0.8, 0.8, 0.8, 1],
      },
      {
        express_id: 11, ifc_type: 'IfcSlab',
        positions: new Float32Array(slabVertsZ.flatMap(zupToYupTuple)),
        normals: new Float32Array([slabNormZ, slabNormZ, slabNormZ].flatMap(zupToYupTuple)),
        indices: new Uint32Array([0, 1, 2]),
        color: [0.7, 0.7, 0.7, 1],
        origin: zupToYupTuple(slabOriginZ),
      },
    ],
    shared_shapes: sharedShapes,
    mesh_coordinate_space: space,
    site_transform: siteTransform,
    metadata: metadata(),
    stats: STATS,
    parquet_stats: { payload_size: 1024, decode_time_ms: 1 },
  };
}

describe('#16113 item 5: loadFromServerImpl preserves site_transform rotation on site_local responses', () => {
  const prevServerUrl = getProcessingServerUrl();

  afterEach(() => {
    setProcessingServerUrl(prevServerUrl);
    mock.restoreAll();
  });

  it('restores site rotation for one-shot Parquet flat meshes, origin meshes, instanced shards, fallback shapes and CoordinateInfo', async (t) => {
    t.mock.method(IfcServerClient.prototype, 'isParquetSupported', async () => true);
    t.mock.method(IfcServerClient.prototype, 'parseParquet', async () => buildSiteLocalParquetPayload('site_local', SITE_TRANSFORM));
    t.mock.method(IfcServerClient.prototype, 'fetchDataModel', async () => null);

    const sink: ServedModelSink = { geometry: null, properties: null, instancedShards: [] };
    const loaded = await loadFromServerImpl({
      file: { sha256: 'a'.repeat(64), bytes: 4096, serverUrl: 'https://server.example' },
      buffer: { byteLength: 4096 },
      isStale: () => false,
      signal: undefined,
      modelId: 'served-parquet',
      sink,
    });

    assert.equal(loaded, true);
    assert.ok(sink.geometry, 'sink should capture geometry');
    const info = sink.geometry.coordinateInfo;

    // 1. Flat mesh without origin (#10): vertices and normals rotated by SITE_TRANSFORM.
    const wall = sink.geometry.meshes.find((m) => m.expressId === 10);
    assert.ok(wall);
    const wallVerts = meshWorldVerticesZup(wall, info);
    assertVec3Close(wallVerts[0], localZupToWorldZup([0, 0, 0]), 1e-4, 'wall v0');
    assertVec3Close(wallVerts[1], localZupToWorldZup([20, 0, 0]), 1e-4, 'wall v1');
    assertVec3Close(wallVerts[2], localZupToWorldZup([20, 4, 3]), 1e-4, 'wall v2');
    assertVec3Close(meshNormalsZup(wall)[0], localZupDirToWorldZup([0, -1, 0]), 1e-5, 'wall normal');

    // 2. Flat mesh with per-mesh origin (#11): origin + local vertices rotated together.
    const slab = sink.geometry.meshes.find((m) => m.expressId === 11);
    assert.ok(slab);
    const slabVerts = meshWorldVerticesZup(slab, info);
    assertVec3Close(slabVerts[0], localZupToWorldZup([10, 5, 3]), 1e-4, 'slab v0');
    assertVec3Close(slabVerts[1], localZupToWorldZup([14, 5, 3]), 1e-4, 'slab v1');
    assertVec3Close(slabVerts[2], localZupToWorldZup([10, 7, 3]), 1e-4, 'slab v2');

    // 3. GPU-instanced shared-shape occurrences (#100 unrotated, #101 rotated +90 deg in site_local).
    assert.equal(sink.instancedShards.length, 1, 'repeated columns must stay GPU-instanced');
    const drawnInstanced = shardWorldVerticesZup(sink.instancedShards, info);
    const col0 = drawnInstanced.get(100)!;
    assert.ok(col0);
    assertVec3Close(col0[0], localZupToWorldZup([2, 3, 0]), 1e-3, 'instanced col 100 v0');
    assertVec3Close(col0[1], localZupToWorldZup([3, 3, 0]), 1e-3, 'instanced col 100 v1');
    assertVec3Close(col0[2], localZupToWorldZup([2, 3.5, 3]), 1e-3, 'instanced col 100 v2');

    // Occurrence #101 has local origin [4, 3, 0] and +90 deg yaw about Z: (x, y, z) -> (-y, x, z)
    // So template [1, 0, 0] -> [0, 1, 0] => local [4, 4, 0]; template [0, 0.5, 3] -> [-0.5, 0, 3] => local [3.5, 3, 3].
    const col1 = drawnInstanced.get(101)!;
    assert.ok(col1);
    assertVec3Close(col1[0], localZupToWorldZup([4, 3, 0]), 1e-3, 'instanced col 101 v0');
    assertVec3Close(col1[1], localZupToWorldZup([4, 4, 0]), 1e-3, 'instanced col 101 v1');
    assertVec3Close(col1[2], localZupToWorldZup([3.5, 3, 3]), 1e-3, 'instanced col 101 v2');

    // 4. Instanced-only world AABBs must match rotated world boxes (in Y-up).
    const aabb100 = sink.geometry.instancedGeometryAabbs?.get(100);
    assert.ok(aabb100, 'instancedGeometryAabbs must include instanced-only column #100');
    const expected100Yup = [[2, 3, 0], [3, 3, 0], [2, 3.5, 3]]
      .map((p) => zupToYupTuple(localZupToWorldZup(p as [number, number, number])));
    const wantMin: [number, number, number] = [
      Math.min(...expected100Yup.map((v) => v[0])),
      Math.min(...expected100Yup.map((v) => v[1])),
      Math.min(...expected100Yup.map((v) => v[2])),
    ];
    const wantMax: [number, number, number] = [
      Math.max(...expected100Yup.map((v) => v[0])),
      Math.max(...expected100Yup.map((v) => v[1])),
      Math.max(...expected100Yup.map((v) => v[2])),
    ];
    assertVec3Close(aabb100.min, wantMin, 1e-3, 'instanced aabb 100 min');
    assertVec3Close(aabb100.max, wantMax, 1e-3, 'instanced aabb 100 max');

    // 5. Flat-fallback shared-shape occurrences (#200 unrotated, #201 rotated 90 deg) must be rotated ONCE, not twice.
    const beam200 = sink.geometry.meshes.find((m) => m.expressId === 200);
    const beam201 = sink.geometry.meshes.find((m) => m.expressId === 201);
    assert.ok(beam200 && beam201);
    assertVec3Close(meshWorldVerticesZup(beam200, info)[1], localZupToWorldZup([13, 8, 3]), 1e-3, 'fallback beam 200 v1');
    assertVec3Close(meshWorldVerticesZup(beam201, info)[1], localZupToWorldZup([14, 9, 3]), 1e-3, 'fallback beam 201 v1');

    // 6. CoordinateInfo carries heading, siteOrigin, and rotated originalBounds.
    assert.ok(info.buildingRotation !== undefined && Math.abs(info.buildingRotation - SITE_ANGLE) < 1e-9, 'buildingRotation');
    assert.deepEqual(info.siteOrigin, { x: SITE_T[0], y: SITE_T[1], z: SITE_T[2] });
    // World point for wall v1 [20, 0, 0] is Z-up (1_600_012, 1_200_016, 400) => Y-up (1_600_012, 400, -1_200_016).
    // Without rotation, wall v1 would be Y-up (1_600_020, 400, -1_200_000), pushing originalBounds.max.x to 1_600_020!
    assert.ok(info.originalBounds.max.x < 1_600_015, `originalBounds.max.x should reflect rotated site, got ${info.originalBounds.max.x}`);
    assert.ok(info.originalBounds.min.z <= -1_200_016 + 1e-3, `originalBounds.min.z should reach rotated north extent, got ${info.originalBounds.min.z}`);
  });

  it('restores site rotation for one-shot JSON server responses when Parquet is unavailable', async (t) => {
    setProcessingServerUrl('https://server.example');
    t.mock.method(IfcServerClient.prototype, 'health', async () => ({ status: 'ok', version: '1.0', service: 'ifc-lite' }));
    t.mock.method(IfcServerClient.prototype, 'isParquetSupported', async () => false);
    t.mock.method(IfcServerClient.prototype, 'fetchDataModel', async () => null);

    const wallPos = [[0, 0, 0], [20, 0, 0], [20, 4, 3]].flatMap((p) => zupToYupTuple(p as [number, number, number]));
    const wallNorm = [[0, -1, 0], [0, -1, 0], [0, -1, 0]].flatMap((p) => zupToYupTuple(p as [number, number, number]));
    const jsonResp: ParseResponse = {
      cache_key: 'test-site-rotation-json',
      meshes: [{
        express_id: 10,
        ifc_type: 'IfcWall',
        positions: wallPos as unknown as Float32Array,
        normals: wallNorm as unknown as Float32Array,
        indices: [0, 1, 2] as unknown as Uint32Array,
        color: [0.8, 0.8, 0.8, 1],
        origin: zupToYupTuple([5, 0, 0]),
      }],
      mesh_coordinate_space: 'site_local',
      site_transform: SITE_TRANSFORM,
      metadata: metadata(),
      stats: STATS,
    };
    t.mock.method(IfcServerClient.prototype, 'parse', async () => jsonResp);

    const sink: ServedModelSink = { geometry: null, properties: null, instancedShards: [] };
    const file = new File(['ISO-10303-21;'], 'turned-site.ifc');
    const loaded = await loadFromServerImpl({
      file,
      buffer: { byteLength: file.size },
      isStale: () => false,
      signal: undefined,
      modelId: 'served-json',
      sink,
    });

    assert.equal(loaded, true);
    assert.ok(sink.geometry);
    const verts = meshWorldVerticesZup(sink.geometry.meshes[0], sink.geometry.coordinateInfo);
    assertVec3Close(verts[0], localZupToWorldZup([5, 0, 0]), 1e-4, 'json wall v0');
    assertVec3Close(verts[1], localZupToWorldZup([25, 0, 0]), 1e-4, 'json wall v1');
    assertVec3Close(verts[2], localZupToWorldZup([25, 4, 3]), 1e-4, 'json wall v2');
    assertVec3Close(meshNormalsZup(sink.geometry.meshes[0])[0], localZupDirToWorldZup([0, -1, 0]), 1e-5, 'json wall normal');
  });

  for (const space of ['raw_ifc', 'model_rtc', undefined] as const) {
    it(`does NOT double-rotate meshes when mesh_coordinate_space is ${String(space)} even if site_transform is present`, async (t) => {
      t.mock.method(IfcServerClient.prototype, 'isParquetSupported', async () => true);
      t.mock.method(IfcServerClient.prototype, 'parseParquet', async () => ({
        ...buildSiteLocalParquetPayload(space, SITE_TRANSFORM),
        metadata: metadata([0, 0, 0], false),
      }));
      t.mock.method(IfcServerClient.prototype, 'fetchDataModel', async () => null);

      const sink: ServedModelSink = { geometry: null, properties: null, instancedShards: [] };
      const loaded = await loadFromServerImpl({
        file: { sha256: 'b'.repeat(64), bytes: 4096, serverUrl: 'https://server.example' },
        buffer: { byteLength: 4096 },
        isStale: () => false,
        signal: undefined,
        modelId: `served-${String(space)}`,
        sink,
      });

      assert.equal(loaded, true);
      assert.ok(sink.geometry);
      const wall = sink.geometry.meshes.find((m) => m.expressId === 10)!;
      const verts = meshWorldVerticesZup(wall, sink.geometry.coordinateInfo);
      // Meshes stay unrotated because the server did not remove the site rotation.
      assertVec3Close(verts[1], [20, 0, 0], 1e-5, `${String(space)} wall v1 untouched`);
      // Heading metadata is still recorded from site_transform.
      assert.ok(Math.abs((sink.geometry.coordinateInfo.buildingRotation ?? 0) - SITE_ANGLE) < 1e-9);
    });
  }

  it('ignores malformed/non-finite site_transform without writing NaNs', async (t) => {
    const bad = [...SITE_TRANSFORM];
    bad[0] = Number.NaN;
    t.mock.method(IfcServerClient.prototype, 'isParquetSupported', async () => true);
    t.mock.method(IfcServerClient.prototype, 'parseParquet', async () => buildSiteLocalParquetPayload('site_local', bad));
    t.mock.method(IfcServerClient.prototype, 'fetchDataModel', async () => null);

    const sink: ServedModelSink = { geometry: null, properties: null, instancedShards: [] };
    await loadFromServerImpl({
      file: { sha256: 'c'.repeat(64), bytes: 4096, serverUrl: 'https://server.example' },
      buffer: { byteLength: 4096 },
      isStale: () => false,
      signal: undefined,
      modelId: 'served-bad-matrix',
      sink,
    });
    assert.ok(sink.geometry);
    const wall = sink.geometry.meshes.find((m) => m.expressId === 10)!;
    assert.ok(Array.from(wall.positions).every(Number.isFinite), 'all positions remain finite');
    assert.equal(sink.geometry.coordinateInfo.buildingRotation, undefined);
  });

  it('aligns a rotated site_local served slot with another model when joining a federation frame', async (t) => {
    t.mock.method(IfcServerClient.prototype, 'isParquetSupported', async () => true);
    t.mock.method(IfcServerClient.prototype, 'parseParquet', async () => buildSiteLocalParquetPayload('site_local', SITE_TRANSFORM));
    t.mock.method(IfcServerClient.prototype, 'fetchDataModel', async () => null);

    const sink: ServedModelSink = { geometry: null, properties: null, instancedShards: [] };
    await loadFromServerImpl({
      file: { sha256: 'd'.repeat(64), bytes: 4096, serverUrl: 'https://server.example' },
      buffer: { byteLength: 4096 },
      isStale: () => false,
      signal: undefined,
      modelId: 'served-fed',
      sink,
    });
    assert.ok(sink.geometry);

    // Existing federation frame shifted 100 m west and 50 m south of SITE_T.
    const fedAnchorZ = { x: SITE_T[0] - 100, y: SITE_T[1] - 50, z: SITE_T[2] - 10 };
    const zeroBox = { min: { x: 0, y: 0, z: 0 }, max: { x: 1, y: 1, z: 1 } };
    const fedFrame: CoordinateInfo = {
      originShift: { x: 0, y: 0, z: 0 },
      wasmRtcOffset: fedAnchorZ,
      originalBounds: zeroBox,
      shiftedBounds: zeroBox,
      hasLargeCoordinates: true,
    };

    const movedShards = joinFederationFrame(sink.geometry, sink.instancedShards, fedFrame, 'served-fed');
    const wall = sink.geometry.meshes.find((m) => m.expressId === 10)!;
    assertVec3Close(meshWorldVerticesZup(wall, sink.geometry.coordinateInfo)[1], localZupToWorldZup([20, 0, 0]), 1e-3, 'federated wall v1');
    const drawnInstanced = shardWorldVerticesZup(movedShards, sink.geometry.coordinateInfo);
    assertVec3Close(drawnInstanced.get(100)![1], localZupToWorldZup([3, 3, 0]), 1e-3, 'federated instanced col 100 v1');
  });
});
