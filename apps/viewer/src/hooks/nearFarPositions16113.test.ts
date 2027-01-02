/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Shared near/far writer & position query regression test (#16113).
 *
 * Runs every viewer position query and export writer on the SAME small
 * building under three placements:
 *   1. Origin:          (0, 0, 0),                 0 deg
 *   2. Far:             (1_600_000, 1_200_000, 400), 0 deg  (local RTC frame)
 *   3. Far + Turned:    (1_600_000, 1_200_000, 400), 53.13 deg (via server `site_local`)
 *
 * For every query and writer, the world position of the moved / turned building
 * must equal `R_site * p_origin + t_site` within sub-millimetre tolerance.
 */

import '@/test/setup-dom.js';
import { afterEach, describe, it, mock, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import JSZip from 'jszip';
import { createBimContext } from '@ifc-lite/sdk';
import { writeBCF, type BCFProject, type BCFViewpoint } from '@ifc-lite/bcf';
import {
  decodeInstancedShard,
  type CoordinateInfo,
  type EntityWorldAabb,
  type GeometryResult,
  type MeshData,
} from '@ifc-lite/geometry';
import {
  ifcToViewerAxes,
  renderFrameCoordinateSpace,
  renderFrameYupToWorldMatrix,
  totalYupOffset,
  viewerToIfcAxes,
} from '@ifc-lite/geometry/world-frame';
import {
  IfcServerClient,
  type ParquetParseResponse,
  type ProcessingStats,
  type SharedShapeOccurrence,
} from '@ifc-lite/server-client';
import type { ValidationReport } from '@ifc-lite/ids';
import { prepareInstancedRender } from '../../../../packages/renderer/src/instanced-render.js';
import { LocalBackend } from '@/sdk/local-backend';
import { useViewerStore } from '@/store';
import { fixtureModel, fixtureModels } from '@/test/store-fixture.js';
import { setGlobalRendererRef } from '@/hooks/useBCF';
import { bcfWorldOffset, projectViewpointsToWorld, topicToRenderFrame } from '@/hooks/bcf/viewpoint-world-frame';
import { runIdsBcfExport } from '@/hooks/ids/idsBcfExport';
import { exportGlbFromGeometry, type GlbProcessor } from '@/lib/export/glb';
import { loadFromServerImpl } from '@/hooks/ingest/loadFromServerImpl';
import type { ServedModelSink } from '@/hooks/ingest/processedModelLoad';
import { INSTANCE_MIN_OCCURRENCES } from '@/utils/serverInstancing';

type Vec3Tuple = [number, number, number];

// Exact 3-4-5 right triangle rotation: atan2(4, 3) = 53.130102... deg.
const COS = 0.6;
const SIN = 0.8;
const FAR_T: Vec3Tuple = [1_600_000, 1_200_000, 400];
const ROTATED_SITE_TRANSFORM: number[] = [
  COS, SIN, 0, 0,
  -SIN, COS, 0, 0,
  0, 0, 1, 0,
  FAR_T[0], FAR_T[1], FAR_T[2], 1,
];

const WALL_ID = 10;
const INSTANCED_COL_ID = 100;
const WALL_GUID = '2O2Fr$t4X7Zf8NOew3FL10';
const COL_GUID = '3P3Gs$u5Y8Ag9OPfx4G100';

// Local building geometry in IFC Z-up metres:
// - Wall #10: axis-aligned box [0..20] x [0..0.4] x [0..3]
// - 8 repeated columns #100..#107: box [0..0.5] x [0..0.5] x [0..3] placed along y = 6
const WALL_CORNERS_Z: Vec3Tuple[] = [
  [0, 0, 0], [20, 0, 0], [20, 0.4, 0], [0, 0.4, 0],
  [0, 0, 3], [20, 0, 3], [20, 0.4, 3], [0, 0.4, 3],
];
const COL_LOCAL_CORNERS_Z: Vec3Tuple[] = [
  [0, 0, 0], [0.5, 0, 0], [0.5, 0.5, 0], [0, 0.5, 0],
  [0, 0, 3], [0.5, 0, 3], [0.5, 0.5, 3], [0, 0.5, 3],
];
const COL_ORIGINS_Z: Vec3Tuple[] = Array.from({ length: INSTANCE_MIN_OCCURRENCES }, (_, k) => [2 + k * 2, 6, 0]);

const BOX_INDICES = new Uint32Array([
  0, 1, 2, 0, 2, 3, 4, 6, 5, 4, 7, 6,
  0, 4, 5, 0, 5, 1, 2, 6, 7, 2, 7, 3,
]);

const SERVER_STATS: ProcessingStats = {
  total_meshes: 9, total_vertices: 72, total_triangles: 72,
  parse_time_ms: 1, entity_scan_time_ms: 1, lookup_time_ms: 1,
  preprocess_time_ms: 1, geometry_time_ms: 1, total_time_ms: 5, from_cache: false,
};

interface PlacementCase {
  name: string;
  translate: Vec3Tuple;
  cos: number;
  sin: number;
  viaServer: boolean;
}

const CASES: readonly PlacementCase[] = [
  { name: 'origin (0, 0, 0)', translate: [0, 0, 0], cos: 1, sin: 0, viaServer: false },
  { name: 'far (1_600_000, 1_200_000, 400)', translate: FAR_T, cos: 1, sin: 0, viaServer: false },
  { name: 'far + 53.13 deg turned site via server', translate: FAR_T, cos: COS, sin: SIN, viaServer: true },
];

function applyPlacementZ(p: Vec3Tuple, c: PlacementCase): Vec3Tuple {
  return [
    c.cos * p[0] - c.sin * p[1] + c.translate[0],
    c.sin * p[0] + c.cos * p[1] + c.translate[1],
    p[2] + c.translate[2],
  ];
}

function zupToYup(p: Vec3Tuple): Vec3Tuple {
  const v = ifcToViewerAxes({ x: p[0], y: p[1], z: p[2] });
  return [v.x, v.y, v.z];
}

function boundsOf(points: readonly Vec3Tuple[]): { min: Vec3Tuple; max: Vec3Tuple } {
  const min: Vec3Tuple = [Infinity, Infinity, Infinity];
  const max: Vec3Tuple = [-Infinity, -Infinity, -Infinity];
  for (const p of points) {
    for (let i = 0; i < 3; i++) {
      if (p[i] < min[i]) min[i] = p[i];
      if (p[i] > max[i]) max[i] = p[i];
    }
  }
  return { min, max };
}

function applyColMajorMat4(m: ArrayLike<number>, p: Vec3Tuple): Vec3Tuple {
  return [
    m[0] * p[0] + m[4] * p[1] + m[8] * p[2] + m[12],
    m[1] * p[0] + m[5] * p[1] + m[9] * p[2] + m[13],
    m[2] * p[0] + m[6] * p[1] + m[10] * p[2] + m[14],
  ];
}

function assertVec3Close(got: readonly number[], want: readonly number[], eps: number, label: string): void {
  for (let i = 0; i < 3; i++) {
    assert.ok(Math.abs(got[i] - want[i]) <= eps, `${label}[${i}]: got ${got[i]}, want ${want[i]} (diff ${Math.abs(got[i] - want[i])})`);
  }
}

function buildLocalGeometry(c: PlacementCase): { geometry: GeometryResult; shards: ArrayBuffer[] } {
  // Local WASM path shifts far models by wasmRtcOffset (Z-up) + optional originShift (Y-up).
  const isFar = c.translate[0] !== 0 || c.translate[1] !== 0 || c.translate[2] !== 0;
  const rtcZ: Vec3Tuple = isFar ? [c.translate[0] - 10, c.translate[1] + 30, c.translate[2] - 20] : [0, 0, 0];
  const originShiftYup = isFar ? { x: 10, y: 20, z: 30 } : { x: 0, y: 0, z: 0 };
  const totalShiftYup = totalYupOffset({ originShift: originShiftYup, wasmRtcOffset: isFar ? { x: rtcZ[0], y: rtcZ[1], z: rtcZ[2] } : undefined });

  const toRenderYup = (worldZ: Vec3Tuple): Vec3Tuple => {
    const yup = zupToYup(worldZ);
    return [yup[0] - totalShiftYup.x, yup[1] - totalShiftYup.y, yup[2] - totalShiftYup.z];
  };

  const wallWorldZ = WALL_CORNERS_Z.map((p) => applyPlacementZ(p, c));
  const wallRenderYup = wallWorldZ.map(toRenderYup);
  const wallMesh: MeshData = {
    expressId: WALL_ID,
    ifcType: 'IfcWall',
    positions: new Float32Array(wallRenderYup.flat()),
    normals: new Float32Array(wallRenderYup.length * 3),
    indices: BOX_INDICES,
    color: [0.8, 0.8, 0.8, 1],
  };

  const instancedAabbs = new Map<number, EntityWorldAabb>();
  const allWorldYup: Vec3Tuple[] = wallWorldZ.map(zupToYup);
  for (let k = 0; k < COL_ORIGINS_Z.length; k++) {
    const colWorldYup = COL_LOCAL_CORNERS_Z
      .map((v): Vec3Tuple => [v[0] + COL_ORIGINS_Z[k][0], v[1] + COL_ORIGINS_Z[k][1], v[2] + COL_ORIGINS_Z[k][2]])
      .map((p) => zupToYup(applyPlacementZ(p, c)));
    allWorldYup.push(...colWorldYup);
    instancedAabbs.set(INSTANCED_COL_ID + k, boundsOf(colWorldYup));
  }

  const origBox = boundsOf(allWorldYup);
  const shiftedBox = {
    min: { x: origBox.min[0] - totalShiftYup.x, y: origBox.min[1] - totalShiftYup.y, z: origBox.min[2] - totalShiftYup.z },
    max: { x: origBox.max[0] - totalShiftYup.x, y: origBox.max[1] - totalShiftYup.y, z: origBox.max[2] - totalShiftYup.z },
  };
  const coordinateInfo: CoordinateInfo = {
    originShift: originShiftYup,
    ...(isFar ? { wasmRtcOffset: { x: rtcZ[0], y: rtcZ[1], z: rtcZ[2] } } : {}),
    originalBounds: {
      min: { x: origBox.min[0], y: origBox.min[1], z: origBox.min[2] },
      max: { x: origBox.max[0], y: origBox.max[1], z: origBox.max[2] },
    },
    shiftedBounds: shiftedBox,
    hasLargeCoordinates: isFar,
  };

  return {
    geometry: {
      meshes: [wallMesh],
      totalVertices: WALL_CORNERS_Z.length,
      totalTriangles: BOX_INDICES.length / 3,
      coordinateInfo,
      instancedGeometryAabbs: instancedAabbs,
    },
    shards: [],
  };
}

async function buildServerGeometry(t: TestContext): Promise<{ geometry: GeometryResult; shards: ArrayBuffer[] }> {
  // Server emits site_local vertices (site translation subtracted & site rotation removed), Y-up.
  const wallPosYup = new Float32Array(WALL_CORNERS_Z.flatMap(zupToYup));
  const colPosYup = new Float32Array(COL_LOCAL_CORNERS_Z.flatMap(zupToYup));
  const occurrences: SharedShapeOccurrence[] = COL_ORIGINS_Z.map((originZ, k) => ({
    express_id: INSTANCED_COL_ID + k,
    ifc_type: 'IfcColumn',
    color: [0.7, 0.7, 0.7, 1],
    origin: zupToYup(originZ),
  }));

  const payload: ParquetParseResponse = {
    cache_key: 'near-far-16113-turned-site',
    meshes: [{
      express_id: WALL_ID,
      ifc_type: 'IfcWall',
      positions: wallPosYup,
      normals: new Float32Array(wallPosYup.length),
      indices: BOX_INDICES,
      color: [0.8, 0.8, 0.8, 1],
    }],
    shared_shapes: [{
      vertex_start: 0,
      index_start: 0,
      stream_wide: true,
      positions: colPosYup,
      normals: new Float32Array(colPosYup.length),
      indices: BOX_INDICES,
      occurrences,
    }],
    mesh_coordinate_space: 'site_local',
    site_transform: ROTATED_SITE_TRANSFORM,
    metadata: {
      schema_version: 'IFC4',
      entity_count: 20,
      geometry_entity_count: 9,
      coordinate_info: { origin_shift: [...FAR_T], is_geo_referenced: true },
    },
    stats: SERVER_STATS,
    parquet_stats: { payload_size: 2048, decode_time_ms: 1 },
  };

  t.mock.method(IfcServerClient.prototype, 'isParquetSupported', async () => true);
  t.mock.method(IfcServerClient.prototype, 'parseParquet', async () => payload);
  t.mock.method(IfcServerClient.prototype, 'fetchDataModel', async () => null);

  const sink: ServedModelSink = { geometry: null, properties: null, instancedShards: [] };
  const ok = await loadFromServerImpl({
    file: { sha256: 'e'.repeat(64), bytes: 4096, serverUrl: 'https://server.example' },
    buffer: { byteLength: 4096 },
    isStale: () => false,
    signal: undefined,
    modelId: 'server-turned',
    sink,
  });
  assert.equal(ok, true);
  assert.ok(sink.geometry);
  return { geometry: sink.geometry, shards: sink.instancedShards };
}

function idsReportFor(modelId: string, expressId: number, globalId: string, entityType: string): ValidationReport {
  return {
    source: { kind: 'rules', ruleSet: { name: 'Position check' } },
    timestamp: new Date('2026-10-21T00:00:00Z'),
    modelInfo: [],
    summary: {
      totalSpecifications: 1, passedSpecifications: 0, failedSpecifications: 1,
      totalEntitiesChecked: 1, totalEntitiesPassed: 0, totalEntitiesFailed: 1, overallPassRate: 0,
    },
    specificationResults: [{
      specification: { id: 'pos', name: 'Position' },
      status: 'fail', applicableCount: 1, passedCount: 0, failedCount: 1, passRate: 0,
      entityResults: [{
        modelId, expressId, globalId, entityType, passed: false,
        requirementResults: [{
          requirement: { id: 'r1', label: 'Req', optionality: 'required' },
          status: 'fail', facetType: 'property', checkedDescription: 'check',
        }],
      }],
    }],
  };
}

describe('#16113 shared near/far writer and position query regression suite', () => {
  const initialStore = useViewerStore.getState();

  afterEach(() => {
    setGlobalRendererRef({ current: null });
    useViewerStore.setState(initialStore, true);
    mock.restoreAll();
  });

  it('keeps 3D display, bim.model.bounds, IDS->BCF camera, BCF viewpoints, GLB and Parquet writers aligned across origin, far, and far+53.13 deg', async (t) => {
    for (const c of CASES) {
      const { geometry, shards } = c.viaServer ? await buildServerGeometry(t) : buildLocalGeometry(c);
      const info = geometry.coordinateInfo;
      const shiftYup = totalYupOffset(info);

      // Ground truth world IFC Z-up corners for wall #10 and instanced column #100.
      const expectedWallWorldZ = WALL_CORNERS_Z.map((p) => applyPlacementZ(p, c));
      const expectedWallBoxZ = boundsOf(expectedWallWorldZ);
      const expectedCol0WorldZ = COL_LOCAL_CORNERS_Z
        .map((v): Vec3Tuple => [v[0] + COL_ORIGINS_Z[0][0], v[1] + COL_ORIGINS_Z[0][1], v[2] + COL_ORIGINS_Z[0][2]])
        .map((p) => applyPlacementZ(p, c));
      const expectedCol0BoxZ = boundsOf(expectedCol0WorldZ);

      // 1. 3D display: flat mesh vertices + (when served) GPU-instanced shard vertices.
      const wallMesh = geometry.meshes.find((m) => m.expressId === WALL_ID)!;
      const wallOrigin = wallMesh.origin ?? [0, 0, 0];
      for (let v = 0; v < WALL_CORNERS_Z.length; v++) {
        const zup = viewerToIfcAxes({
          x: wallMesh.positions[v * 3] + wallOrigin[0] + shiftYup.x,
          y: wallMesh.positions[v * 3 + 1] + wallOrigin[1] + shiftYup.y,
          z: wallMesh.positions[v * 3 + 2] + wallOrigin[2] + shiftYup.z,
        });
        assertVec3Close([zup.x, zup.y, zup.z], expectedWallWorldZ[v], 1e-3, `${c.name}: 3D wall vertex ${v}`);
      }
      if (shards.length > 0) {
        const decoded = prepareInstancedRender(decodeInstancedShard(shards[0]))[0];
        const dv = new DataView(decoded.instanceBuffer);
        const m = Array.from({ length: 12 }, (_, k) => dv.getFloat32(k * 4, true));
        const a = decoded.canonicalAnchors.subarray(0, 3);
        const colVertsZ: Vec3Tuple[] = [];
        for (let v = 0; v < decoded.positions.length; v += 3) {
          const [x, y, z] = [decoded.positions[v], decoded.positions[v + 1], decoded.positions[v + 2]];
          const zup = viewerToIfcAxes({
            x: m[0] * x + m[4] * y + m[8] * z + a[0] + shiftYup.x,
            y: m[1] * x + m[5] * y + m[9] * z + a[1] + shiftYup.y,
            z: m[2] * x + m[6] * y + m[10] * z + a[2] + shiftYup.z,
          });
          colVertsZ.push([zup.x, zup.y, zup.z]);
        }
        const colBoxZ = boundsOf(colVertsZ);
        assertVec3Close(colBoxZ.min, expectedCol0BoxZ.min, 1e-3, `${c.name}: 3D instanced col min`);
        assertVec3Close(colBoxZ.max, expectedCol0BoxZ.max, 1e-3, `${c.name}: 3D instanced col max`);
      }

      // 2. Model store + bim.model.bounds() for both flat wall and instanced-only column.
      const modelId = `model-${c.name}`;
      const model = fixtureModel(modelId, {
        entities: [
          { expressId: WALL_ID, type: 'IfcWall', globalId: WALL_GUID },
          ...COL_ORIGINS_Z.map((_, k) => ({
            expressId: INSTANCED_COL_ID + k,
            type: 'IfcColumn',
            globalId: k === 0 ? COL_GUID : `3P3Gs$u5Y8Ag9OPfx4G10${k}`,
          })),
        ],
      });
      model.loadedAt = 1;
      model.geometryResult = geometry;
      useViewerStore.setState(fixtureModels(model));

      const bim = createBimContext({ backend: new LocalBackend(useViewerStore) });
      const wallBounds = await bim.model.bounds({ modelId, expressId: WALL_ID });
      const colBounds = await bim.model.bounds({ modelId, expressId: INSTANCED_COL_ID });
      assert.ok(wallBounds && colBounds);
      assertVec3Close(wallBounds.min, expectedWallBoxZ.min, 1e-3, `${c.name}: bim.model.bounds wall min`);
      assertVec3Close(wallBounds.max, expectedWallBoxZ.max, 1e-3, `${c.name}: bim.model.bounds wall max`);
      assertVec3Close(colBounds.min, expectedCol0BoxZ.min, 1e-3, `${c.name}: bim.model.bounds col min`);
      assertVec3Close(colBounds.max, expectedCol0BoxZ.max, 1e-3, `${c.name}: bim.model.bounds col max`);

      // 3. IDS -> BCF export camera (no 3D view / stored bounds) for both flat wall and instanced column.
      setGlobalRendererRef({ current: null });
      const checkCameraTargetsBox = async (expressId: number, guid: string, type: string, boxZ: { min: Vec3Tuple; max: Vec3Tuple }) => {
        let project: BCFProject | undefined;
        let zipBlob: Blob | undefined;
        await runIdsBcfExport({
          report: idsReportFor(modelId, expressId, guid, type),
          models: new Map([[modelId, model]]),
          legacyGeometryResult: null,
          toViewerGlobalId: (_m, id) => id,
          settings: {
            topicGrouping: 'per-entity', includePassingEntities: false,
            includeCamera: true, includeSnapshots: false, loadIntoBcfPanel: true,
          },
          bcfAuthor: 'test@example.com',
          setBcfExportProgress: () => {},
          setBcfPanelVisible: () => {},
          setBcfProject: (p) => { project = p; },
          emit: (b) => { zipBlob = b; },
        });
        assert.ok(project && zipBlob);
        const zip = await JSZip.loadAsync(await (await writeBCF(project)).arrayBuffer());
        const topic = [...project.topics.values()][0];
        assert.ok(zip.file(`${topic.guid}/markup.bcf`));
        const cam = topic.viewpoints[0].perspectiveCamera!;
        const center: Vec3Tuple = [
          (boxZ.min[0] + boxZ.max[0]) / 2,
          (boxZ.min[1] + boxZ.max[1]) / 2,
          (boxZ.min[2] + boxZ.max[2]) / 2,
        ];
        const toCenter: Vec3Tuple = [
          center[0] - cam.cameraViewPoint.x,
          center[1] - cam.cameraViewPoint.y,
          center[2] - cam.cameraViewPoint.z,
        ];
        const dist = Math.hypot(toCenter[0], toCenter[1], toCenter[2]);
        assert.ok(dist > 0.1 && dist < 200, `${c.name}: IDS BCF camera distance for #${expressId} should be local to element, got ${dist}`);
        const unitToCenter = toCenter.map((v) => v / dist);
        const dirLen = Math.hypot(cam.cameraDirection.x, cam.cameraDirection.y, cam.cameraDirection.z);
        const unitDir = [cam.cameraDirection.x / dirLen, cam.cameraDirection.y / dirLen, cam.cameraDirection.z / dirLen];
        assertVec3Close(unitDir, unitToCenter, 1e-4, `${c.name}: IDS BCF camera aims at #${expressId} center`);
      };
      await checkCameraTargetsBox(WALL_ID, WALL_GUID, 'IfcWall', expectedWallBoxZ);
      await checkCameraTargetsBox(INSTANCED_COL_ID, COL_GUID, 'IfcColumn', expectedCol0BoxZ);

      // 4. BCF viewpoint world-frame projection & round-trip.
      const offset = bcfWorldOffset(new Map([[modelId, model]]), geometry);
      const wallMidYup = [
        (wallMesh.positions[0] + wallMesh.positions[3]) / 2 + wallOrigin[0],
        (wallMesh.positions[1] + wallMesh.positions[4]) / 2 + wallOrigin[1],
        (wallMesh.positions[2] + wallMesh.positions[5]) / 2 + wallOrigin[2],
      ];
      const wallMidRenderZ = viewerToIfcAxes({ x: wallMidYup[0], y: wallMidYup[1], z: wallMidYup[2] });
      const vp: BCFViewpoint = {
        guid: 'vp-1',
        perspectiveCamera: {
          cameraViewPoint: { x: wallMidRenderZ.x, y: wallMidRenderZ.y, z: wallMidRenderZ.z },
          cameraDirection: { x: 1, y: 0, z: 0 },
          cameraUpVector: { x: 0, y: 0, z: 1 },
          fieldOfView: 60,
        },
      };
      const bcfProj: BCFProject = {
        version: '2.1',
        topics: new Map([['t-1', {
          guid: 't-1', title: 'T', creationDate: '2026-10-21T00:00:00Z', creationAuthor: 'a',
          comments: [], viewpoints: [vp],
        }]]),
      };
      projectViewpointsToWorld(bcfProj, offset);
      const worldPt = bcfProj.topics.get('t-1')!.viewpoints[0].perspectiveCamera!.cameraViewPoint;
      const expectedMidZ = applyPlacementZ([10, 0, 0], c);
      assertVec3Close([worldPt.x, worldPt.y, worldPt.z], expectedMidZ, 1e-3, `${c.name}: BCF viewpoint world position`);
      const back = topicToRenderFrame(bcfProj.topics.get('t-1')!, offset, info.shiftedBounds)
        .viewpoints[0].perspectiveCamera!.cameraViewPoint;
      assertVec3Close([back.x, back.y, back.z], [wallMidRenderZ.x, wallMidRenderZ.y, wallMidRenderZ.z], 1e-3, `${c.name}: BCF viewpoint round-trip`);

      // 5. GLB mesh writer (`exportGlbFromGeometry`): worldMatrix * viewerToIfcAxes(mesh vertex) == world Z-up.
      let glbWorldMatrix: ArrayLike<number> | undefined;
      let glbMeshes: MeshData[] = [];
      const stubProcessor = (): GlbProcessor => ({
        init: async () => {},
        dispose: () => {},
        exportGlbFromMeshes: (meshes, _meta, _lit, _emissive, worldMatrix) => {
          glbMeshes = meshes;
          glbWorldMatrix = worldMatrix;
          return new Uint8Array([0x67, 0x6c, 0x54, 0x46]);
        },
      });
      await exportGlbFromGeometry(geometry, {}, stubProcessor);
      const glbWall = glbMeshes.find((m) => m.expressId === WALL_ID)!;
      const glbOrigin = glbWall.origin ?? [0, 0, 0];
      const glbV1Zup = viewerToIfcAxes({
        x: glbWall.positions[3] + glbOrigin[0],
        y: glbWall.positions[4] + glbOrigin[1],
        z: glbWall.positions[5] + glbOrigin[2],
      });
      const glbWorldV1 = glbWorldMatrix
        ? applyColMajorMat4(glbWorldMatrix, [glbV1Zup.x, glbV1Zup.y, glbV1Zup.z])
        : [glbV1Zup.x, glbV1Zup.y, glbV1Zup.z];
      assertVec3Close(glbWorldV1, expectedWallWorldZ[1], 1e-3, `${c.name}: GLB exported wall v1`);

      // 6. BOS Parquet metadata writer frame (`renderFrameYupToWorldMatrix` + `renderFrameCoordinateSpace`):
      //    worldTransform * [render_x, render_y, render_z, 1] == world Z-up.
      const bosWorldM = renderFrameYupToWorldMatrix(info);
      const bosSpace = renderFrameCoordinateSpace(info);
      assert.equal(bosSpace, c.translate[0] === 0 ? 'raw_ifc' : 'model_rtc', `${c.name}: BOS coordinate space`);
      const bosV1 = applyColMajorMat4(bosWorldM, [
        wallMesh.positions[3] + wallOrigin[0],
        wallMesh.positions[4] + wallOrigin[1],
        wallMesh.positions[5] + wallOrigin[2],
      ]);
      assertVec3Close(bosV1, expectedWallWorldZ[1], 1e-3, `${c.name}: BOS Parquet worldTransform * wall v1`);

      // 7. Model originalBounds (Y-up) matches the exact world Y-up extent of the placed building.
      const allExpectedWorldYup = [
        ...expectedWallWorldZ.map(zupToYup),
        ...COL_ORIGINS_Z.flatMap((orig) =>
          COL_LOCAL_CORNERS_Z.map((v) => zupToYup(applyPlacementZ([v[0] + orig[0], v[1] + orig[1], v[2] + orig[2]], c)))
        ),
      ];
      const expectedOrigYup = boundsOf(allExpectedWorldYup);
      assertVec3Close(
        [info.originalBounds.min.x, info.originalBounds.min.y, info.originalBounds.min.z],
        expectedOrigYup.min,
        1e-3,
        `${c.name}: coordinateInfo.originalBounds.min`,
      );
      assertVec3Close(
        [info.originalBounds.max.x, info.originalBounds.max.y, info.originalBounds.max.z],
        expectedOrigYup.max,
        1e-3,
        `${c.name}: coordinateInfo.originalBounds.max`,
      );
    }
  });
});
