/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Federation alignment must carry the per-entity world AABB (#1891) into the
 * anchor's frame along with the vertices it describes.
 *
 * `MeshData.geometryAabb` is what makes compare say "Moved · 2.500 m" instead
 * of a bare `Moved`. It is an ABSOLUTE world box while `positions` are
 * viewer-local, so the two are related by a per-model offset — leave the box
 * behind when the vertices are re-baked into the anchor's frame and every
 * reported distance is off by the alignment, which reads as a plausible
 * number rather than as a failure.
 */

import { describe, it, mock } from 'node:test';
import assert from 'node:assert';

import { IfcParser, type MapConversion, type ProjectedCRS } from '@ifc-lite/parser';
import type { CoordinateInfo, EntityWorldAabb, GeometryResult, MeshData, PointCloudAsset } from '@ifc-lite/geometry';
import { alignGeometryToReference, extractModelSpatialPlacement, findReferenceSpatialModel, type ModelSpatialPlacement } from './federationAlign.js';
import { fixtureModel } from '@/test/store-fixture.js';
import { useViewerStore, type FederatedModel } from '@/store';
import { bringToLevel, heldLift } from '@/lib/held-lift';
import { releaseCpuMeshBuffers } from '@/lib/geometry-cpu-release';
import { isReleasedMesh, meshGeometryCounts } from '@/lib/released-mesh-provenance';
import { capturePreAlignment, restorePreAlignment } from './federationPreAlignment.js';
import { spatialReferenceFromIfc } from '../../lib/geo/ifc-spatial-reference.js';

function mapConversion(over: Partial<MapConversion>): MapConversion {
  return {
    id: 1,
    sourceCRS: 2,
    targetCRS: 3,
    eastings: 0,
    northings: 0,
    orthogonalHeight: 0,
    xAxisAbscissa: 1,
    xAxisOrdinate: 0,
    scale: 1,
    ...over,
  };
}

function projectedCrs(name: string, verticalDatum: string | null = 'EPSG:5729'): ProjectedCRS {
  return { id: 4, name, ...(verticalDatum ? { verticalDatum } : {}), mapUnitScale: 1 } as ProjectedCRS;
}

function georef(
  conversion: Partial<MapConversion>,
  crsName = 'EPSG:2056',
  coordinateInfo?: CoordinateInfo,
  verticalDatum: string | null = 'EPSG:5729',
  mapUnitScale = 1,
): ModelSpatialPlacement {
  return {
    spatialReference: spatialReferenceFromIfc({
      mapConversion: mapConversion(conversion),
      projectedCRS: { ...projectedCrs(crsName, verticalDatum), mapUnitScale },
      lengthUnitScale: 1,
      coordinateInfo,
    }),
    ...(coordinateInfo ? { coordinateInfo } : {}),
  };
}

function coordinateInfo(over?: Partial<CoordinateInfo>): CoordinateInfo {
  return {
    originShift: { x: 0, y: 0, z: 0 },
    originalBounds: { min: { x: 0, y: 0, z: 0 }, max: { x: 0, y: 0, z: 0 } },
    shiftedBounds: { min: { x: 0, y: 0, z: 0 }, max: { x: 0, y: 0, z: 0 } },
    hasLargeCoordinates: false,
    ...over,
  };
}

/**
 * One entity whose mesh is the axis-aligned box `[min, max]` itself, so its
 * world AABB is exactly the bounds of its own vertices. That identity is what
 * lets a test assert box-follows-mesh without re-deriving the alignment maths
 * a second time (a second derivation would drift with the first).
 */
function boxMesh(
  expressId: number,
  min: [number, number, number],
  max: [number, number, number],
  offset: [number, number, number] = [0, 0, 0],
): MeshData {
  const corners: number[] = [];
  for (const x of [min[0], max[0]]) {
    for (const y of [min[1], max[1]]) {
      for (const z of [min[2], max[2]]) {
        corners.push(x - offset[0], y - offset[1], z - offset[2]);
      }
    }
  }
  return {
    expressId,
    positions: new Float32Array(corners),
    normals: new Float32Array(corners.length),
    indices: new Uint32Array([0, 1, 2]),
    color: [1, 1, 1, 1],
    geometryHash: 7n,
    geometryAabb: { min: [...min], max: [...max] },
  } as MeshData;
}

function geometry(meshes: MeshData[], info?: CoordinateInfo): GeometryResult {
  return {
    meshes,
    totalTriangles: 1,
    totalVertices: meshes.reduce((n, m) => n + m.positions.length / 3, 0),
    coordinateInfo: info ?? coordinateInfo(),
  };
}

/** Bounds of `positions + origin + totalOffset` — the frame `geometryAabb`
 *  claims to be in (absolute world, offsets folded back in). */
function worldBoundsOfPositions(
  meshes: readonly MeshData[],
  totalOffset: [number, number, number],
): EntityWorldAabb {
  const min: [number, number, number] = [Infinity, Infinity, Infinity];
  const max: [number, number, number] = [-Infinity, -Infinity, -Infinity];
  for (const mesh of meshes) {
    const o = mesh.origin ?? [0, 0, 0];
    for (let i = 0; i < mesh.positions.length; i += 3) {
      for (let axis = 0; axis < 3; axis += 1) {
        const v = mesh.positions[i + axis] + o[axis] + totalOffset[axis];
        if (v < min[axis]) min[axis] = v;
        if (v > max[axis]) max[axis] = v;
      }
    }
  }
  return { min, max };
}

function assertBoxClose(
  actual: EntityWorldAabb | undefined,
  expected: EntityWorldAabb,
  eps = 1e-3,
  label = '',
): void {
  assert.ok(actual, `${label} expected a box, got ${String(actual)}`);
  for (let axis = 0; axis < 3; axis += 1) {
    assert.ok(
      Math.abs(actual.min[axis] - expected.min[axis]) < eps,
      `${label} min[${axis}]: expected ${expected.min[axis]}, got ${actual.min[axis]}`,
    );
    assert.ok(
      Math.abs(actual.max[axis] - expected.max[axis]) < eps,
      `${label} max[${axis}]: expected ${expected.max[axis]}, got ${actual.max[axis]}`,
    );
  }
}

describe('alignGeometryToReference — the world AABB rides with the vertices (#1891)', () => {
  it('translates the box by the same amount it translates the mesh (same CRS)', async () => {
    const mesh = boxMesh(11, [0, 0, 0], [1, 2, 3]);
    const geom = geometry([mesh]);
    // +2500 m of easting between the two MapConversions, no rotation: the
    // documented acceptance case (a 2.5 m wall move) scaled up to a
    // federation-sized offset.
    const status = await alignGeometryToReference(
      geom,
      georef({ eastings: 2500 }),
      georef({ eastings: 0 }),
    );
    assert.equal(status, 'same-crs');

    assert.ok(Math.abs((mesh.origin?.[0] ?? 0) + mesh.positions[0] - 2500) < 1e-3,
      'vertex must have moved +2500 in X without folding the translation into f32 positions');
    assert.ok(Math.abs(mesh.origin?.[0] ?? 0) > 1_000,
      'a large alignment translation must remain in the mesh local origin');
    assertBoxClose(mesh.geometryAabb, { min: [2500, 0, 0], max: [2501, 2, 3] }, 1e-3, 'translated');
  });

  it('transforms local-origin world coordinates without cancelling centimetre residuals (#5048)', async () => {
    const mesh = boxMesh(32, [2_600_000.01, 0.02, 0.03], [2_600_000.01, 0.02, 0.03], [2_600_000, 0, 0]);
    mesh.origin = [2_600_000, 0, 0];
    const status = await alignGeometryToReference(
      geometry([mesh]), georef({ eastings: 10 }), georef({}),
    );
    assert.equal(status, 'same-crs');
    assert.ok(Math.abs((mesh.origin?.[0] ?? 0) + mesh.positions[0] - 2_600_010.01) < 1e-4);
    assert.ok(Math.abs(mesh.positions[0] - 0.01) < 1e-4, 'centimetre residual stays local f32');
  });

  it('maps unequal source axis factors into the reference frame (#4615)', async () => {
    const mesh = boxMesh(12, [1, 2, 3], [1, 2, 3]);
    mesh.normals = new Float32Array([Math.SQRT1_2, Math.SQRT1_2, 0]);
    const status = await alignGeometryToReference(
      geometry([mesh]),
      georef({ factorX: 2, factorY: 3, factorZ: 4 }),
      georef({ factorX: 1, factorY: 1, factorZ: 1 }),
    );
    assert.equal(status, 'same-crs');
    assert.deepStrictEqual(Array.from(mesh.positions.slice(0, 3)), [2, 8, 9]);
    assert.ok(mesh.normals);
    assert.ok(Math.abs(mesh.normals[0] - 0.8944272) < 1e-6);
    assert.ok(Math.abs(mesh.normals[1] - 0.4472136) < 1e-6);
  });

  it('aligns a model lifted in Exploded as if it stood at its loaded height (#14935)', async () => {
    const align = async (mesh: MeshData) => {
      await alignGeometryToReference(geometry([mesh]), georef({ factorZ: 4 }), georef({ factorZ: 1 }));
      return Array.from(mesh.positions);
    };
    const lifted = boxMesh(12, [1, 2, 3], [2, 3, 4]);
    bringToLevel([lifted], new Map([[12, 5]]));
    assert.equal(lifted.positions[1], 7, 'setup: lifted by 5');
    assert.deepEqual(await align(lifted), await align(boxMesh(12, [1, 2, 3], [2, 3, 4])));
    assert.equal(heldLift(lifted), 0);
  });

  it('a refused alignment leaves a model lifted in Exploded at its height (#14935)', async () => {
    const lifted = boxMesh(12, [1, 2, 3], [2, 3, 4]), broken = boxMesh(13, [NaN, 0, 0], [1, 1, 1]);
    bringToLevel([lifted], new Map([[12, 5]]));
    const warn = mock.method(console, 'warn', () => {});
    const status = await alignGeometryToReference(geometry([lifted, broken]), georef({ factorZ: 4 }), georef({ factorZ: 1 })).finally(() => warn.mock.restore());
    assert.deepEqual([status, lifted.positions[1], heldLift(lifted)], ['failed', 7, 5]);
  });

  it('leaves a released mesh known as released, with the counts it had, also when it is undone (#14908)', async () => {
    const released = boxMesh(12, [1, 2, 3], [2, 3, 4]), model = geometry([released, boxMesh(13, [1, 2, 3], [2, 3, 4])]);
    releaseCpuMeshBuffers([released]);
    const known = () => [isReleasedMesh(released), meshGeometryCounts(released)], before = known();
    assert.deepEqual(before, [true, { triangles: 1, vertices: 8 }], 'setup');
    const snapshot = capturePreAlignment(model);
    assert.equal(await alignGeometryToReference(model, georef({ eastings: 10 }), georef({})), 'same-crs');
    assert.deepEqual(known(), before, 'aligned');
    restorePreAlignment(model, snapshot);
    assert.deepEqual(known(), before, 'undone');
  });

  it('re-measures a meshed entity from its aligned vertices, not from its old box', async () => {
    // Re-boxing a ROTATED box inflates it — on Building-Architecture.ifc
    // aligned to Infra-Bridge.ifc (60° apart) by 0.87 m, against a 1 mm
    // reshapeTolerance, which would read as `reshaped` against an unaligned
    // side that kept its tight box. An entity that has meshes is therefore
    // re-MEASURED. A deliberately oversized input box makes the two strategies
    // give different answers: corner-transforming would keep the 10 m box.
    const mesh = boxMesh(19, [0, 0, 0], [1, 1, 1]);
    mesh.geometryAabb = { min: [-10, -10, -10], max: [10, 10, 10] };
    const geom = geometry([mesh]);

    const status = await alignGeometryToReference(
      geom,
      georef({ eastings: 2500, xAxisAbscissa: Math.cos(Math.PI / 6), xAxisOrdinate: Math.sin(Math.PI / 6) }),
      georef({ eastings: 0 }),
    );
    assert.equal(status, 'same-crs');

    assertBoxClose(mesh.geometryAabb, worldBoundsOfPositions([mesh], [0, 0, 0]), 1e-5, 'measured');
    const span = (b: EntityWorldAabb, axis: number) => b.max[axis] - b.min[axis];
    assert.ok(span(mesh.geometryAabb!, 1) < 2, `Y span was ${span(mesh.geometryAabb!, 1)}, expected ~1`);
  });

  it('re-derives an instanced-only box from all eight corners under rotation', async () => {
    // The instanced channel has no vertices here, so it keeps the corner
    // transform. Pinning it against a MESH built from the same box's corners
    // is what makes a min/max-only shortcut visible: for a corner cloud the
    // measured box and the eight-corner box are the same answer.
    const probe = boxMesh(20, [0, 0, 0], [4, 1, 2]);
    const geom = geometry([probe]);
    geom.instancedGeometryAabbs = new Map<number, EntityWorldAabb>([
      [99, { min: [0, 0, 0], max: [4, 1, 2] }],
    ]);

    await alignGeometryToReference(
      geom,
      georef({ xAxisAbscissa: Math.cos(Math.PI / 6), xAxisOrdinate: Math.sin(Math.PI / 6) }),
      georef({ xAxisAbscissa: 1, xAxisOrdinate: 0 }),
    );

    assertBoxClose(geom.instancedGeometryAabbs?.get(99), probe.geometryAabb!, 1e-3, 'instanced rotated');
  });

  it('re-derives the box from all eight corners under a rotating alignment', async () => {
    // 30° between the two grid norths — deliberately NOT a right angle. A
    // quarter turn maps a box onto a box, so `min`/`max` alone would survive
    // it; at 30° the true AABB is strictly larger than the box spanned by two
    // opposite corners, and mapping only those two loses most of the Z extent.
    // Same hazard `math/frame.rs` documents for the Z-up→Y-up swap.
    const theta = Math.PI / 6;
    const mesh = boxMesh(12, [0, 0, 0], [4, 1, 2]);
    const geom = geometry([mesh]);

    const status = await alignGeometryToReference(
      geom,
      georef({ xAxisAbscissa: Math.cos(theta), xAxisOrdinate: Math.sin(theta) }),
      georef({ xAxisAbscissa: 1, xAxisOrdinate: 0 }),
    );
    assert.equal(status, 'same-crs');

    const expected = worldBoundsOfPositions([mesh], [0, 0, 0]);
    assertBoxClose(mesh.geometryAabb, expected, 1e-3, 'rotated');
    for (let axis = 0; axis < 3; axis += 1) {
      assert.ok(
        mesh.geometryAabb!.min[axis] <= mesh.geometryAabb!.max[axis],
        `min must stay <= max on axis ${axis}`,
      );
    }
    // A rotated 4 x 2 footprint bounds to (4cosθ + 2sinθ) x (4sinθ + 2cosθ).
    // Both spans GROW; the two-corner shortcut shrinks Z to 0.27.
    const span = (b: EntityWorldAabb, axis: number) => b.max[axis] - b.min[axis];
    assert.ok(
      Math.abs(span(mesh.geometryAabb!, 0) - (4 * Math.cos(theta) + 2 * Math.sin(theta))) < 1e-3,
      `X span was ${span(mesh.geometryAabb!, 0)}`,
    );
    assert.ok(
      Math.abs(span(mesh.geometryAabb!, 2) - (4 * Math.sin(theta) + 2 * Math.cos(theta))) < 1e-3,
      `Z span was ${span(mesh.geometryAabb!, 2)}`,
    );
  });

  it('lands the box in the anchor frame when the two models have different RTC offsets', async () => {
    // Source vertices are RTC-relative to (1000, 0, 500) in IFC Z-up; the
    // reference model chose a different RTC. The box is absolute, so it must
    // come out absolute in the ANCHOR's frame, not the source's.
    const sourceInfo = coordinateInfo({ wasmRtcOffset: { x: 1000, y: 500, z: 0 } });
    const refInfo = coordinateInfo({ wasmRtcOffset: { x: 200, y: 100, z: 0 } });
    // rtc Y-up = (x, z, -y) → source (1000, 0, -500), reference (200, 0, -100).
    const mesh = boxMesh(13, [1000, 0, -500], [1004, 1, -498], [1000, 0, -500]);
    const geom = geometry([mesh], sourceInfo);

    const status = await alignGeometryToReference(
      geom,
      georef({ eastings: 2500 }, 'EPSG:2056', sourceInfo),
      georef({ eastings: 0 }, 'EPSG:2056', refInfo),
    );
    assert.equal(status, 'same-crs');

    const expected = worldBoundsOfPositions([mesh], [200, 0, -100]);
    assertBoxClose(mesh.geometryAabb, expected, 1e-3, 'rtc');
    // And it really moved: +2500 easting on top of the RTC rebase.
    assert.ok(Math.abs(mesh.geometryAabb!.min[0] - 3500) < 1e-3, `got ${mesh.geometryAabb!.min[0]}`);
  });

  it('preserves exact source RTC provenance only for an identity alignment', async () => {
    const frame = { x: 10, y: 20, z: 30, needsShift: true } as const;
    const info = coordinateInfo({ wasmRtcFrame: frame });
    const geom = geometry([boxMesh(25, [0, 0, 0], [1, 1, 1])], info);

    const status = await alignGeometryToReference(
      geom,
      georef({ eastings: 0 }, 'EPSG:2056', info),
      georef({ eastings: 0 }, 'EPSG:2056', info),
    );

    assert.equal(status, 'identity');
    assert.deepEqual(geom.coordinateInfo.wasmRtcFrame, frame);
  });

  it('clears exact source RTC provenance after an affine re-bake', async () => {
    const sourceInfo = coordinateInfo({
      wasmRtcFrame: { x: 10, y: 20, z: 30, needsShift: true },
    });
    const referenceInfo = coordinateInfo({
      wasmRtcFrame: { x: 40, y: 50, z: 60, needsShift: true },
    });
    const geom = geometry([boxMesh(26, [0, 0, 0], [1, 1, 1])], sourceInfo);

    const status = await alignGeometryToReference(
      geom,
      georef({ eastings: 100 }, 'EPSG:2056', sourceInfo),
      georef({ eastings: 0 }, 'EPSG:2056', referenceInfo),
    );

    assert.equal(status, 'same-crs');
    assert.equal(geom.coordinateInfo.wasmRtcFrame, undefined);
  });

  it('lands an instanced-only box in the anchor frame across differing RTC offsets', async () => {
    // The corner path is the only one that has to do the frame arithmetic
    // itself — a meshed entity gets its offset for free from the vertices the
    // alignment already rewrote. So the instanced channel is where "strip the
    // source offset, re-apply the reference offset" has to be pinned. The
    // probe mesh spans the identical absolute box and reaches the same answer
    // by the independent measured route.
    const sourceInfo = coordinateInfo({ wasmRtcOffset: { x: 1000, y: 500, z: 0 } });
    const refInfo = coordinateInfo({ wasmRtcOffset: { x: 200, y: 100, z: 0 } });
    // rtc Y-up = (x, z, -y) → source offset (1000, 0, -500), reference (200, 0, -100).
    const probe = boxMesh(21, [1000, 0, -500], [1004, 1, -498], [1000, 0, -500]);
    const geom = geometry([probe], sourceInfo);
    geom.instancedGeometryAabbs = new Map<number, EntityWorldAabb>([
      [99, { min: [1000, 0, -500], max: [1004, 1, -498] }],
    ]);

    await alignGeometryToReference(
      geom,
      georef(
        { eastings: 2500, xAxisAbscissa: Math.cos(Math.PI / 6), xAxisOrdinate: Math.sin(Math.PI / 6) },
        'EPSG:2056',
        sourceInfo,
      ),
      georef({ eastings: 0 }, 'EPSG:2056', refInfo),
    );

    const expected = worldBoundsOfPositions([probe], [200, 0, -100]);
    assertBoxClose(geom.instancedGeometryAabbs?.get(99), expected, 1e-3, 'instanced rtc');
    // Not a no-op fixture: the box really did leave its source frame.
    assert.ok(
      Math.abs(geom.instancedGeometryAabbs!.get(99)!.min[0] - 1000) > 100,
      `instanced box X min stayed at ${geom.instancedGeometryAabbs!.get(99)!.min[0]}`,
    );
  });

  it('carries every submesh of one entity, including a shared box object', async () => {
    // Submeshes of one entity share ONE box object off the wasm pass. Mutating
    // it in place would transform it once per submesh.
    const shared: EntityWorldAabb = { min: [0, 0, 0], max: [1, 1, 1] };
    const a = boxMesh(14, [0, 0, 0], [1, 1, 1]);
    const b = boxMesh(14, [0, 0, 0], [1, 1, 1]);
    a.geometryAabb = shared;
    b.geometryAabb = shared;
    const geom = geometry([a, b]);

    await alignGeometryToReference(geom, georef({ eastings: 2500 }), georef({ eastings: 0 }));

    assertBoxClose(a.geometryAabb, { min: [2500, 0, 0], max: [2501, 1, 1] }, 1e-3, 'submesh a');
    assertBoxClose(b.geometryAabb, { min: [2500, 0, 0], max: [2501, 1, 1] }, 1e-3, 'submesh b');
  });

  it('aligns the instanced-only box channel too', async () => {
    const geom = geometry([boxMesh(15, [0, 0, 0], [1, 1, 1])]);
    geom.instancedGeometryAabbs = new Map<number, EntityWorldAabb>([
      [99, { min: [0, 0, 0], max: [2, 2, 2] }],
    ]);

    await alignGeometryToReference(geom, georef({ eastings: 2500 }), georef({ eastings: 0 }));

    assertBoxClose(
      geom.instancedGeometryAabbs?.get(99),
      { min: [2500, 0, 0], max: [2502, 2, 2] },
      1e-3,
      'instanced',
    );
  });

  it('does not conjure an instanced-only channel that the model never had', async () => {
    // Absent and empty are distinct states downstream: `buildFingerprints`
    // branches on the channel's presence. Alignment re-frames what is there
    // and never invents a channel, which is also what keeps
    // `realignFederation`'s snapshot honest — a model that had no instanced
    // boxes when its snapshot was taken cannot acquire some later and end up
    // with boxes the restore never reaches.
    const absent = geometry([boxMesh(22, [0, 0, 0], [1, 1, 1])]);
    await alignGeometryToReference(absent, georef({ eastings: 2500 }), georef({ eastings: 0 }));
    assert.equal(absent.instancedGeometryAabbs, undefined, 'an absent channel must stay absent');

    const empty = geometry([boxMesh(23, [0, 0, 0], [1, 1, 1])]);
    empty.instancedGeometryAabbs = new Map<number, EntityWorldAabb>();
    await alignGeometryToReference(empty, georef({ eastings: 2500 }), georef({ eastings: 0 }));
    assert.equal(empty.instancedGeometryAabbs?.size, 0, 'an empty channel must stay empty');
  });

  it('leaves an entity that produced no box without one', async () => {
    const mesh = boxMesh(16, [0, 0, 0], [1, 1, 1]);
    delete mesh.geometryAabb;
    const geom = geometry([mesh]);

    await alignGeometryToReference(geom, georef({ eastings: 2500 }), georef({ eastings: 0 }));

    assert.equal(mesh.geometryAabb, undefined);
  });

  it('leaves the caller\'s pre-alignment box untouched, so re-align can restore it', async () => {
    // `realignFederation` snapshots the pre-alignment boxes by REFERENCE and
    // restores them before re-aligning against a new anchor (as it does for
    // positions and normals). That is only sound while alignment replaces box
    // objects instead of mutating them — this pins both halves.
    const mesh = boxMesh(18, [0, 0, 0], [1, 2, 3]);
    const geom = geometry([mesh]);
    const positionSnapshot = new Float32Array(mesh.positions);
    const originSnapshot = mesh.origin ? [...mesh.origin] as [number, number, number] : undefined;
    const boxSnapshot = mesh.geometryAabb;
    assert.ok(boxSnapshot);

    await alignGeometryToReference(geom, georef({ eastings: 2500 }), georef({ eastings: 0 }));
    assert.deepEqual(boxSnapshot.min, [0, 0, 0], 'snapshot must not be mutated in place');
    assert.deepEqual(boxSnapshot.max, [1, 2, 3], 'snapshot must not be mutated in place');

    // Restore exactly as realignFederation does, then re-align to a different
    // anchor. A compounding transform would land the box at 2500 + 700.
    mesh.positions = new Float32Array(positionSnapshot);
    if (originSnapshot) mesh.origin = [...originSnapshot];
    else delete mesh.origin;
    mesh.geometryAabb = boxSnapshot;
    geom.coordinateInfo = coordinateInfo();
    await alignGeometryToReference(geom, georef({ eastings: 700 }), georef({ eastings: 0 }));

    assertBoxClose(mesh.geometryAabb, { min: [700, 0, 0], max: [701, 2, 3] }, 1e-3, 're-aligned');
    assertBoxClose(mesh.geometryAabb, worldBoundsOfPositions([mesh], [0, 0, 0]), 1e-3, 're-aligned');
  });

  it('keeps every vertex in its source frame when any cross-CRS reprojection fails (#5048)', async () => {
    // proj4 answers `Infinity` — it does not throw — for a point outside the
    // target projection's domain, and it answers per POINT. An outlying vertex
    // therefore stays in the SOURCE frame while its neighbours move, leaving
    // the mesh spanning two coordinate frames. Measuring it would box only the
    // half that moved; corner-transforming it would assert a position for
    // geometry that is not there. Neither is honest, so the box goes and the
    // engine falls back to its documented bare `moved`.
    const corners: number[] = [];
    for (const x of [0, 1]) for (const y of [0, 1]) for (const z of [0, 1]) corners.push(x, y, z);
    const mesh = {
      expressId: 24,
      positions: new Float32Array([...corners, 3e8, 0, 0]),
      normals: new Float32Array(corners.length + 3),
      indices: new Uint32Array([0, 1, 2]),
      color: [1, 1, 1, 1],
      geometryHash: 7n,
      geometryAabb: { min: [0, 0, 0], max: [3e8, 1, 1] },
    } as unknown as MeshData;
    const geom = geometry([mesh]);

    const status = await alignGeometryToReference(
      geom,
      georef({ eastings: 500_000, northings: 5_000_000 }, 'EPSG:32632'),
      georef({ eastings: 300_000, northings: 5_000_000 }, 'EPSG:32633'),
    );
    assert.equal(status, 'failed');
    assert.equal(mesh.positions[24], 3e8, 'fixture must actually include an unprojectable vertex');
    assert.equal(mesh.positions[0], 0, 'a partial result must not publish a second frame');
    assert.deepEqual(mesh.geometryAabb, { min: [0, 0, 0], max: [3e8, 1, 1] });
  });

  it('rolls back every same-CRS mesh when a later mesh has an invalid vertex (#5048)', async () => {
    const first = boxMesh(30, [1, 2, 3], [2, 3, 4]);
    const second = boxMesh(31, [5, 6, 7], [6, 7, 8]);
    second.positions[0] = Number.NaN;
    const geom = geometry([first, second]);
    const firstBefore = new Float32Array(first.positions);
    const secondBefore = new Float32Array(second.positions);
    const frameBefore = structuredClone(geom.coordinateInfo);

    assert.equal(await alignGeometryToReference(geom, georef({ eastings: 2500 }), georef({})), 'failed');
    assert.deepEqual(first.positions, firstBefore, 'first staged mesh must not be partially published');
    assert.equal(Number.isNaN(second.positions[0]), true, 'invalid source value remains NaN');
    assert.deepEqual(second.positions.slice(1), secondBefore.slice(1), 'invalid source mesh remains exactly as loaded');
    assert.deepEqual(geom.coordinateInfo, frameBefore, 'dependent frame metadata rolls back too');
  });

  it('carries the box across a cross-CRS reprojection', async () => {
    const mesh = boxMesh(17, [0, 0, 0], [1, 1, 1]);
    const geom = geometry([mesh]);

    const status = await alignGeometryToReference(
      geom,
      georef({ eastings: 500_000, northings: 5_000_000 }, 'EPSG:32632'),
      georef({ eastings: 300_000, northings: 5_000_000 }, 'EPSG:32633'),
    );
    assert.equal(status, 'reprojected');

    // A UTM zone hop lands the geometry ~270 km from the origin, where one f32
    // ULP is ~0.03 m. `positions` are f32 and the box is f64, so the box is the
    // MORE precise of the two and the comparison tolerance has to admit the
    // rounding in the positions. The defect this pins is 270 km wide.
    const expected = worldBoundsOfPositions([mesh], [0, 0, 0]);
    assertBoxClose(mesh.geometryAabb, expected, 0.05, 'reprojected');
  });

  it('turns the normals with the faces when the models\' axes differ across coordinate systems (#14914)', async () => {
    const mesh = boxMesh(36, [0, 0, 0], [10, 10, 10]);
    mesh.normals = Float32Array.from({ length: mesh.positions.length }, (_, i) => (i % 3 === 0 ? 1 : 0)); // the face towards +x
    const before = mesh.normals;
    const source = georef({ eastings: 500_000, northings: 5_000_000, xAxisAbscissa: 0, xAxisOrdinate: 1 }, 'EPSG:32632');
    assert.equal(await alignGeometryToReference(geometry([mesh]), source, georef({ eastings: 300_000, northings: 5_000_000 }, 'EPSG:32633')), 'reprojected');
    const p = mesh.positions, edge = (corner: number) => [0, 1, 2].map((a) => p[corner * 3 + a] - p[a]);
    const y = edge(2), z = edge(1); // boxMesh: corner 1 is +z, corner 2 is +y
    const face = [y[1] * z[2] - y[2] * z[1], y[2] * z[0] - y[0] * z[2], y[0] * z[1] - y[1] * z[0]];
    const length = Math.hypot(...face);
    assert.ok(Math.abs(face[0] / length) < 0.2, 'the alignment turns the model by about a right angle');
    for (let i = 0; i < mesh.normals.length; i++) assert.ok(Math.abs(mesh.normals[i] - face[i % 3] / length) < 1e-4, `normal ${Array.from(mesh.normals.slice(0, 3))}, face ${face.map((c) => c / length)}`);
    assert.deepEqual(Array.from(before.slice(0, 3)), [1, 0, 0], 'the pre-alignment array is left for a re-align to restore');
  });

  it('admits a validated cross-CRS frame for a mesh-free spatial source (#5048)', async () => {
    const geom = geometry([]);
    const source = georef({ eastings: 500_000, northings: 5_000_000 }, 'EPSG:32632');
    const reference = georef({ eastings: 300_000, northings: 5_000_000 }, 'EPSG:32633');
    const status = await alignGeometryToReference(geom, source, reference, { allowEmptyGeometry: true });

    assert.equal(status, 'reprojected');
    assert.deepStrictEqual(geom.coordinateInfo.originShift, reference.coordinateInfo?.originShift ?? { x: 0, y: 0, z: 0 });
  });

  it('converts proj4 native US-survey-foot ordinates at the neutral metre boundary (#5048)', async () => {
    const metreReference = georef(
      { eastings: 500_000, northings: 3_760_000 },
      'EPSG:32611',
    );
    const footReference = georef(
      { eastings: 6_561_666.667, northings: 1_640_416.667 },
      'EPSG:2229',
      undefined,
      'EPSG:5729',
      1200 / 3937,
    );
    const mesh = boxMesh(33, [0, 0, 0], [1, 1, 1]);
    const geom = geometry([mesh]);

    const status = await alignGeometryToReference(geom, footReference, metreReference);
    assert.equal(status, 'reprojected');
    const world = worldBoundsOfPositions([mesh], [0, 0, 0]);
    assert.ok(Number.isFinite(world.min[0]) && Number.isFinite(world.min[2]));
    assert.ok(
      Math.abs(world.min[0]) < 2_000_000 && Math.abs(world.min[2]) < 2_000_000,
      `native-foot input must not leak into the metre frame: ${JSON.stringify(world)}`,
    );
    assertBoxClose(mesh.geometryAabb, world, 0.05, 'feet-to-metres');
  });

  it('clears exact source RTC provenance after a CRS re-bake', async () => {
    const sourceInfo = coordinateInfo({
      wasmRtcFrame: { x: 10, y: 20, z: 30, needsShift: true },
    });
    const referenceInfo = coordinateInfo({
      wasmRtcFrame: { x: 40, y: 50, z: 60, needsShift: true },
    });
    const geom = geometry([boxMesh(27, [0, 0, 0], [1, 1, 1])], sourceInfo);

    const status = await alignGeometryToReference(
      geom,
      georef({ eastings: 500_000, northings: 5_000_000 }, 'EPSG:32632', sourceInfo),
      georef({ eastings: 300_000, northings: 5_000_000 }, 'EPSG:32633', referenceInfo),
    );

    assert.equal(status, 'reprojected');
    assert.equal(geom.coordinateInfo.wasmRtcFrame, undefined);
  });

  it('refuses unknown or mismatched vertical frames without baking a partial placement (#5048)', async () => {
    const original = new Float32Array([1, 2, 3]);
    const unknown = geometry([{
      ...boxMesh(28, [1, 2, 3], [1, 2, 3]), positions: new Float32Array(original),
    }]);
    assert.equal(
      await alignGeometryToReference(unknown, georef({}, 'EPSG:2056', undefined, null), georef({})),
      'failed',
    );
    assert.deepEqual(unknown.meshes[0].positions, original, 'unknown vertical datum must not move geometry');

    const mismatch = geometry([{
      ...boxMesh(29, [1, 2, 3], [1, 2, 3]), positions: new Float32Array(original),
    }]);
    assert.equal(
      await alignGeometryToReference(mismatch, georef({}, 'EPSG:32632', undefined, 'EPSG:5703'), georef({}, 'EPSG:32633')),
      'failed',
    );
    assert.deepEqual(mismatch.meshes[0].positions, original, 'mismatched cross-CRS vertical datum must not move geometry');
  });
});

describe('alignGeometryToReference with a map-absolute source (#2526)', () => {
  // Vectorworks-style source: geometry authored at the ABSOLUTE projected
  // coordinates (rebased into wasmRtcOffset by the wasm RTC pre-pass) while
  // its IfcMapConversion repeats the same anchor with a 90-degree rotation.
  // Aligning such a model into a compliant reference must read the geometry's
  // absolute coordinates through a NEUTRALISED conversion — applying the
  // authored rotation on top would fling the model by the double transform.
  const mapAbsSourceInfo = coordinateInfo({
    originalBounds: { min: { x: -1, y: -1, z: -1 }, max: { x: 1, y: 1, z: 1 } },
    shiftedBounds: { min: { x: -1, y: -1, z: -1 }, max: { x: 1, y: 1, z: 1 } },
    wasmRtcOffset: { x: 312000, y: 5996150, z: 10 },
  });
  const mapAbsConversion: Partial<MapConversion> = {
    eastings: 312000,
    northings: 5996150,
    orthogonalHeight: 0,
    xAxisAbscissa: 0,
    xAxisOrdinate: 1,
  };
  // Compliant reference in the same CRS, identity rotation, no viewer shift.
  const referenceGeoref = () => georef(
    { eastings: 312050, northings: 5996100, orthogonalHeight: 0 },
    'EPSG:25833',
    coordinateInfo(),
  );

  it('places the source at its absolute map position in the reference frame', async () => {
    const mesh = boxMesh(1, [-1, -1, -1], [1, 1, 1]);
    const geom = geometry([mesh], mapAbsSourceInfo);
    const status = await alignGeometryToReference(
      geom,
      georef(mapAbsConversion, 'EPSG:25833', mapAbsSourceInfo),
      referenceGeoref(),
    );
    assert.equal(status, 'same-crs');
    // Absolute vertex (E, N, H) = local + rtc; reference inverse (identity
    // rotation) gives viewer = (E - 312050, H, -(N - 5996100)):
    //   x' = x + 312000 - 312050 = x - 50
    //   y' = y + 10
    //   z' = z + (5996100 - 5996150) = z - 50
    assertBoxClose(
      geom.coordinateInfo?.originalBounds
        ? {
            min: [
              geom.coordinateInfo.originalBounds.min.x,
              geom.coordinateInfo.originalBounds.min.y,
              geom.coordinateInfo.originalBounds.min.z,
            ],
            max: [
              geom.coordinateInfo.originalBounds.max.x,
              geom.coordinateInfo.originalBounds.max.y,
              geom.coordinateInfo.originalBounds.max.z,
            ],
          }
        : undefined,
      { min: [-51, 9, -51], max: [-49, 11, -49] },
      1e-3,
      'map-absolute source',
    );
  });

  it('control: a compliant source (no RTC rebase) still aligns with its authored rotation', async () => {
    const compliantInfo = coordinateInfo({
      originalBounds: { min: { x: -1, y: -1, z: -1 }, max: { x: 1, y: 1, z: 1 } },
      shiftedBounds: { min: { x: -1, y: -1, z: -1 }, max: { x: 1, y: 1, z: 1 } },
    });
    const mesh = boxMesh(1, [-1, -1, -1], [1, 1, 1]);
    const geom = geometry([mesh], compliantInfo);
    const status = await alignGeometryToReference(
      geom,
      georef(mapAbsConversion, 'EPSG:25833', compliantInfo),
      referenceGeoref(),
    );
    assert.equal(status, 'same-crs');
    // Authored 90-degree source rotation: E = 312000 + vz, N = 5996150 + vx;
    // reference inverse: x' = vz - 50, y' = vy, z' = -(50 + vx).
    assertBoxClose(
      geom.coordinateInfo?.originalBounds
        ? {
            min: [
              geom.coordinateInfo.originalBounds.min.x,
              geom.coordinateInfo.originalBounds.min.y,
              geom.coordinateInfo.originalBounds.min.z,
            ],
            max: [
              geom.coordinateInfo.originalBounds.max.x,
              geom.coordinateInfo.originalBounds.max.y,
              geom.coordinateInfo.originalBounds.max.z,
            ],
          }
        : undefined,
      { min: [-51, -1, -51], max: [-49, 1, -49] },
      1e-3,
      'compliant source',
    );
  });
});

describe('alignGeometryToReference — inline point clouds ride with the meshes (#10029)', () => {
  function cloud(world: [number, number, number][], origin?: [number, number, number]): PointCloudAsset {
    const o = origin ?? [0, 0, 0];
    const positions = new Float32Array(world.flatMap((p) => p.map((v, axis) => v - o[axis])));
    return { expressId: 90, ...(origin ? { origin } : {}), chunk: { pointCount: world.length, positions,
      bbox: { min: [positions[0], positions[1], positions[2]], max: [positions[0], positions[1], positions[2]] } } };
  }
  /** World position of point `i`: f64 origin plus the f32 residual. */
  const worldAt = (o: { origin?: number[]; positions: Float32Array }, i: number) =>
    [0, 1, 2].map((a) => (o.origin?.[a] ?? 0) + o.positions[3 * i + a]);
  const cloudAt = (c: PointCloudAsset, i: number) => worldAt({ origin: c.origin, positions: c.chunk.positions }, i);
  // The reprojected path (#10093) moves inline clouds through the same per-point map as the meshes.
  const utm32 = () => georef({ eastings: 500_000, northings: 5_000_000 }, 'EPSG:32632');
  const utm33 = () => georef({ eastings: 300_000, northings: 5_000_000 }, 'EPSG:32633');

  it('moves a cloud point and the mesh vertex at the same world point together, keeping millimetres (same CRS)', async () => {
    const mesh = boxMesh(33, [2_600_000.01, 0.02, 0.03], [2_600_000.01, 0.02, 0.03], [2_600_000, 0, 0]);
    mesh.origin = [2_600_000, 0, 0];
    const points = cloud([[2_600_000.01, 0.02, 0.03], [2_600_000.11, 0.02, 0.03]], [2_600_000, 0, 0]);
    const geom = { ...geometry([mesh]), pointClouds: [points] };
    const before = points.chunk;
    assert.equal(await alignGeometryToReference(geom, georef({ eastings: 10 }), georef({})), 'same-crs');
    const cloudX = (i: number) => points.origin![0] + points.chunk.positions[3 * i];
    assert.ok(Math.abs(cloudX(0) - 2_600_010.01) < 1e-4, `cloud point at ${cloudX(0)}`);
    assert.ok(Math.abs(cloudX(1) - cloudX(0) - 0.1) < 1e-4);
    assert.ok(Math.abs(cloudX(0) - ((mesh.origin?.[0] ?? 0) + mesh.positions[0])) < 1e-4, 'cloud and mesh coincide');
    assert.notEqual(points.chunk, before, 'a new chunk, so the old one is an intact rollback snapshot');
    assert.equal(before.positions[0], Math.fround(0.01));
  });

  it('aligns a geometry holding only an inline cloud and gives it real bounds', async () => {
    const points = cloud([[1, 2, 3]]);
    const geom = { ...geometry([]), pointClouds: [points] };
    assert.equal(await alignGeometryToReference(geom, georef({ eastings: 2500 }), georef({})), 'same-crs');
    assert.ok(Math.abs(points.origin![0] + points.chunk.positions[0] - 2501) < 1e-3);
    assert.ok(Math.abs(geom.coordinateInfo.originalBounds.min.x - 2501) < 1e-3);
  });

  it('keeps a missing (NaN) cloud point missing and still aligns the model', async () => {
    const mesh = boxMesh(34, [0, 0, 0], [1, 1, 1]);
    const points = cloud([[NaN, 0, 0], [1, 2, 3]]);
    const geom = { ...geometry([mesh]), pointClouds: [points] };
    assert.equal(await alignGeometryToReference(geom, georef({ eastings: 2500 }), georef({})), 'same-crs');
    const p = points.chunk.positions;
    assert.ok(Number.isNaN(p[0]) && Number.isNaN(p[1]) && Number.isNaN(p[2]), 'the missing point is not invented');
    assert.ok(Math.abs(points.origin![0] + p[3] - 2501) < 1e-3);
    assert.deepEqual(points.chunk.bbox, { min: [p[3], p[4], p[5]], max: [p[3], p[4], p[5]] });
  });

  it('moves every cloud point with the mesh vertex at the same world point (cross CRS)', async () => {
    // A 10 m box and a cloud sharing a non-zero f64 origin at the box centre, so
    // no test point sits on it. The zone hop rotates the grid, so a cloud that only
    // shifted rigidly, or lost its origin before reprojection, misses by tens of centimetres.
    const origin: [number, number, number] = [105, 205, 5];
    const mesh = boxMesh(35, [100, 200, 0], [110, 210, 10], origin);
    mesh.origin = [...origin];
    const points = cloud([[100, 200, 0], [110, 210, 10], [130, 200, 0]], origin);
    const geom = { ...geometry([mesh]), pointClouds: [points] };
    const before = points.chunk;
    const sourcePositions = new Float32Array(before.positions);
    assert.equal(await alignGeometryToReference(geom, utm32(), utm33()), 'reprojected');
    assert.ok(Math.abs(worldAt(mesh, 0)[0] - 100) > 1000, 'the zone hop moved the model');
    for (const [i, corner] of [[0, 0], [1, 7]]) { // boxMesh corner 0 is the min, 7 the max
      const c = cloudAt(points, i), m = worldAt(mesh, corner);
      for (let a = 0; a < 3; a++) assert.ok(Math.abs(c[a] - m[a]) < 1e-3, `point ${i} axis ${a}: cloud ${c[a]}, mesh ${m[a]}`);
    }
    // Point 2 lies beyond the mesh, so only the cloud can put it inside the model bounds.
    assert.ok(Math.abs(geom.coordinateInfo.originalBounds.max.x - cloudAt(points, 2)[0]) < 1e-3, 'the cloud sets the model bounds');
    for (let a = 0; a < 3; a++) assert.ok(Math.abs(points.origin![a] - mesh.origin![a]) < 1e-3, `origin axis ${a} is the mapped source origin`);
    const { bbox, positions } = points.chunk; // residual frame, like positions
    const axis = (a: number) => [0, 1, 2].map((i) => positions[3 * i + a]);
    assert.deepEqual(bbox, { min: [0, 1, 2].map((a) => Math.min(...axis(a))), max: [0, 1, 2].map((a) => Math.max(...axis(a))) });
    assert.notEqual(points.chunk, before, 'a new chunk, so the old one is an intact rollback snapshot');
    assert.deepEqual(before.positions, sourcePositions, 'the old chunk keeps its source positions');
  });

  for (const fails of [false, true]) {
    it(`a switch to Exploded while the reprojection is prepared, which then ${fails ? 'fails: the model keeps its lift' : 'succeeds: aligned without the lift'} (#14935)`, async () => {
      const box = () => boxMesh(37, [100, 200, 0], [110, 210, 10]);
      const mesh = box(), plain = box(), bad = { pointClouds: [cloud([[3e8, 0, 0]])] };
      const run = alignGeometryToReference({ ...geometry([mesh]), ...(fails ? bad : {}) }, utm32(), utm33());
      bringToLevel([mesh], new Map([[37, 5]])); // what the switch does while the run waits
      const warn = mock.method(console, 'warn', () => {});
      const status = await run.finally(() => warn.mock.restore());
      assert.equal(status, fails ? 'failed' : 'reprojected');
      if (fails) bringToLevel([plain], new Map([[37, 5]]));
      else await alignGeometryToReference(geometry([plain]), utm32(), utm33());
      assert.deepEqual([worldAt(mesh, 0), heldLift(mesh)], [worldAt(plain, 0), fails ? 5 : 0]);
    });
  }

  it('refuses the alignment and publishes nothing when a cloud point cannot be reprojected', async () => {
    const origin: [number, number, number] = [105, 205, 5];
    const mesh = boxMesh(36, [0, 0, 0], [1, 1, 1]);
    // proj4 answers Infinity, not an error, for a point outside the target zone's domain.
    const points = cloud([[100, 200, 0], [3e8, 0, 0]], origin);
    const geom = { ...geometry([mesh]), pointClouds: [points] };
    const meshBefore = new Float32Array(mesh.positions);
    const chunkBefore = points.chunk;
    const cloudBefore = new Float32Array(chunkBefore.positions);
    const frameBefore = structuredClone(geom.coordinateInfo);
    const boxBefore = structuredClone(mesh.geometryAabb);
    const warn = mock.method(console, 'warn', () => {});
    try {
      assert.equal(await alignGeometryToReference(geom, utm32(), utm33()), 'failed');
      assert.ok(warn.mock.calls.some((c) => String(c.arguments[0]).includes('inline point cloud')), 'the cloud point is what refused');
    } finally {
      warn.mock.restore();
    }
    assert.deepEqual(mesh.positions, meshBefore);
    assert.equal(mesh.origin, undefined);
    assert.deepEqual(mesh.geometryAabb, boxBefore);
    assert.equal(points.chunk, chunkBefore);
    assert.deepEqual(points.chunk.positions, cloudBefore);
    assert.deepEqual(points.origin, [105, 205, 5]);
    assert.deepEqual(geom.coordinateInfo, frameBefore, 'the model frame and bounds are not moved');
  });
});

describe('findReferenceSpatialModel — WKT-only IFC4X3 models without a usable horizontal CRS', () => {
  async function parseIfc4x3(crsName: string, wkt?: string) {
    const step = [
      'ISO-10303-21;', 'HEADER;', "FILE_DESCRIPTION((''),'2;1');",
      "FILE_NAME('wkt.ifc','2026',(''),(''),'','','');", "FILE_SCHEMA(('IFC4X3_ADD2'));", 'ENDSEC;', 'DATA;',
      '#1=IFCCARTESIANPOINT((0.,0.,0.));',
      '#2=IFCAXIS2PLACEMENT3D(#1,$,$);',
      "#3=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-05,#2,$);",
      '#4=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);',
      `#5=IFCPROJECTEDCRS('${crsName}',$,$,$,$,$,#4);`,
      '#6=IFCMAPCONVERSION(#3,#5,2600000.,1200000.,500.,1.,0.,1.);',
      ...(wkt ? [`#7=IFCWELLKNOWNTEXT('${wkt}',#5);`] : []),
      "#8=IFCPROJECT('0YvctVUKr0kugbFTf53O9L',$,'P',$,$,$,$,(#3),$);",
      'ENDSEC;', 'END-ISO-10303-21;',
    ].join('\n');
    const bytes = new TextEncoder().encode(step);
    return new IfcParser().parseColumnar(bytes.buffer, { disableWorkerScan: true });
  }

  for (const [label, wkt] of [
    ['bounded WKT', 'PROJCRS["UTM32",BASEGEOGCRS["WGS84",DATUM["WGS84",ELLIPSOID["WGS84",6378137,298.257223563]],CS[ellipsoidal,2],AXIS["lat",north],AXIS["lon",east],ANGLEUNIT["degree",0.0174532925199433]],CONVERSION["UTM32",METHOD["Transverse Mercator"],PARAMETER["Latitude of natural origin",0],PARAMETER["Longitude of natural origin",9],PARAMETER["Scale factor at natural origin",0.9996],PARAMETER["False easting",500000],PARAMETER["False northing",0]],CS[Cartesian,2],AXIS["E",east],AXIS["N",north],LENGTHUNIT["metre",1],USAGE[SCOPE["Engineering"],BBOX[46.0,6.0,48.0,11.0]]]'],
    ['refused WKT authority 2000', 'PROJCRS["Grid",BASEGEOGCRS["Base",ID["EPSG",4326]],ID["EPSG",2000]]'],
  ] as const) {
    it(`does not let an empty-name ${label} model displace a valid EPSG:2056 federation anchor`, async () => {
      const wktStore = await parseIfc4x3('', wkt);
      const swissStore = await parseIfc4x3('EPSG:2056');
      const wktPlacement = extractModelSpatialPlacement(wktStore, coordinateInfo());
      assert.equal(wktPlacement?.spatialReference.horizontal, undefined);
      assert.equal(wktPlacement?.spatialReference.sourceMetadata?.wkt, wkt);

      const wktModel: FederatedModel = {
        ...fixtureModel('wkt-only'),
        loadedAt: 1,
        ifcDataStore: wktStore,
        geometryResult: geometry([boxMesh(1, [0, 0, 0], [1, 1, 1])]),
      };
      const swissModel: FederatedModel = {
        ...fixtureModel('swiss'),
        loadedAt: 2,
        ifcDataStore: swissStore,
        geometryResult: geometry([boxMesh(2, [0, 0, 0], [1, 1, 1])]),
      };
      const state = {
        ...useViewerStore.getState(),
        models: new Map([[wktModel.id, wktModel], [swissModel.id, swissModel]]),
        anchorModelIdOverride: null,
        georefMutations: new Map(),
      };
      const selected = findReferenceSpatialModel(state);
      assert.equal(selected?.modelId, 'swiss');
      assert.equal(selected?.placement.spatialReference.horizontal?.id, 'EPSG:2056');

      const pinned = findReferenceSpatialModel({ ...state, anchorModelIdOverride: 'wkt-only' });
      assert.equal(pinned?.modelId, 'swiss');
    });
  }
});
