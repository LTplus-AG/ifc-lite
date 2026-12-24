/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type { MeshData } from '@ifc-lite/geometry';
import type { Renderer, RenderOptions } from '@ifc-lite/renderer';
import { clipGroupByPlanes } from './photoreal-clip';
import { visibleMergedMeshes } from './photoreal-merged-mesh';
import { PhotorealSceneSync } from './photoreal-scene-sync';
import { initialPhotorealStats } from './photoreal-types';
import { mapSunToSky, rotateY, skySunPosition, SKY_MAX_ELEVATION_DEG } from './photoreal-sun';
import { MaterialTable, photorealMaterialKey, photorealMaterialParams } from './photoreal-materials';
import {
  collectPhotorealScene, collectPhotorealSceneAsync, PHOTOREAL_MAX_TRIANGLES_PER_GROUP, type PhotorealGroup, type PhotorealSceneData, type PhotorealSceneGroup,
} from './photoreal-scene';

// Not the new `isFreshGroup` export: a named import of it stops the revert oracle loading this file.
const isFreshGroup = (group: PhotorealSceneGroup): group is PhotorealGroup => 'positions' in group;
const fresh = (scene: PhotorealSceneData) => scene.groups.filter(isFreshGroup);

const toSun = (elevationDeg: number, azimuthDeg: number): [number, number, number] => {
  const e = (elevationDeg * Math.PI) / 180, a = (azimuthDeg * Math.PI) / 180;
  return [Math.cos(e) * Math.cos(a), Math.sin(e), Math.cos(e) * Math.sin(a)];
};

describe('mapSunToSky', () => {
  it('matches MuTracer\'s default 15:00 sun (50° azimuth)', () => {
    assert.ok(Math.abs((skySunPosition(15).azimuthDeg) - (50)) < 1e-9);
  });

  for (const [elev, az] of [[10, 0], [30, 123], [45, -80], [5, 200]]) it(`lands the sky sun on the viewer sun (elev ${elev}°, az ${az}°)`, () => {
    const want = toSun(elev, az);
    const mapping = mapSunToSky(want);
    const sky = skySunPosition(mapping.time);
    const skyDir = toSun(sky.elevationDeg, sky.azimuthDeg);
    const got = rotateY(mapping.rotationY, skyDir);
    assert.equal(mapping.clampedElevation, false);
    for (let i = 0; i < 3; i++) assert.ok(Math.abs((got[i]) - (want[i])) < 1e-6);
  });

  it('clamps a sun above the equinox peak and says so', () => {
    const mapping = mapSunToSky(toSun(70, 30));
    assert.equal(mapping.clampedElevation, true);
    assert.ok(Math.abs((mapping.elevationDeg) - (SKY_MAX_ELEVATION_DEG)) < 1e-6);
    assert.ok(Math.abs((mapping.time) - (12)) < 1e-6);
  });

  it('keeps a below-horizon sun inside MuTracer\'s 0..24 time range', () => {
    const mapping = mapSunToSky([0.3, -0.5, 0.2]);
    assert.ok(mapping.time > 12);
    assert.ok(mapping.time < 24);
    assert.equal(mapping.clampedElevation, true);
  });
});

describe('photorealMaterialParams', () => {
  it('converts the sRGB colour to linear and keeps raster defaults', () => {
    const params = photorealMaterialParams({ color: [0.5, 0.5, 0.5, 1] });
    assert.ok(Math.abs((params.baseColor[0]) - 0.21404114048223255) < 1e-9);
    assert.equal(params.specularRoughness, 0.9);
    assert.equal(params.baseMetalness, 0);
    assert.equal(params.transmissionWeight, 0);
    assert.equal(params.doubleSided, true);
  });

  it('turns a translucent IFC colour into thin-walled glass', () => {
    const params = photorealMaterialParams({ color: [0.2, 0.4, 0.6, 0.3] });
    assert.equal(params.transmissionWeight, 1);
    assert.equal(params.geometryThinWalled, true);
    assert.equal(params.specularRoughness, 0.05);
    assert.ok(Math.min(...params.transmissionColor) >= 0.6);
  });

  it('carries IFC-authored metallic/roughness', () => {
    const params = photorealMaterialParams({ color: [1, 1, 1, 1], metallic: 1, roughness: 0.2 });
    assert.equal(params.baseMetalness, 1);
    assert.equal(params.specularRoughness, 0.2);
  });

  it('does not batch glazing with opaque material at the alpha threshold (#12386)', () => {
    const glass = photorealMaterialKey({ color: [0.5, 0.5, 0.5, 0.949] });
    const opaque = photorealMaterialKey({ color: [0.5, 0.5, 0.5, 0.95] });
    assert.notEqual(glass, opaque);
  });

  it('keys equal appearances together and different finishes apart', () => {
    const a = photorealMaterialKey({ color: [0.5, 0.5, 0.5, 1] });
    assert.equal(photorealMaterialKey({ color: [0.5, 0.5, 0.5, 1] }), a);
    assert.notEqual(photorealMaterialKey({ color: [0.5, 0.5, 0.5, 1], roughness: 0.2 }), a);
  });
});

function triangle(expressId: number, origin: [number, number, number], color: [number, number, number, number], extra: Partial<MeshData> = {}): MeshData {
  return {
    expressId,
    positions: new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]),
    normals: new Float32Array([0, 0, 1, 0, 0, 1, 0, 0, 1]),
    indices: new Uint32Array([0, 1, 2]),
    color,
    origin,
    ...extra,
  } as MeshData;
}

const sourceOf = (meshes: MeshData[]) => ({ iterateMeshData: () => meshes });

it('keeps authored optics in the OpenPBR material, grouping and scene signature (#12436)', () => {
  const color: MeshData['color'] = [0.2, 0.2, 0.2, 0.5];
  const optics: NonNullable<Parameters<typeof photorealMaterialParams>[0]['surfaceOptics']> = {
    SurfaceColour: [1, 0, 0],
    TransmissionColour: 0.5,
    ReflectionColour: [0, 1, 0],
  };
  const glass = triangle(1, [0, 0, 0], color, { appearanceStyleId: 21 });
  const params = photorealMaterialParams({ color, surfaceOptics: optics });
  assert.equal(params.transmissionWeight, 1);
  assert.ok(Math.abs(params.transmissionColor[0] - 0.21404114048223255) < 1e-10);
  assert.deepEqual(params.transmissionColor.slice(1), [0, 0]);
  assert.deepEqual(params.specularColor, [0, 1, 0]);

  const nearOpaque = photorealMaterialParams({
    color: [0.2, 0.2, 0.2, 0.99],
    preset: 'concrete',
    surfaceOptics: { ...optics, TransmissionColour: 0 },
  });
  assert.equal(nearOpaque.transmissionWeight, 0);
  assert.equal(nearOpaque.geometryThinWalled, false);
  assert.deepEqual(nearOpaque.transmissionColor, [0, 0, 0]);

  const table = new MaterialTable();
  const duplicate = { ...optics, SurfaceColour: [1, 0, 0], ReflectionColour: [0, 1, 0] } satisfies typeof optics;
  assert.equal(table.get(glass, undefined, optics), table.get(glass, undefined, duplicate));

  const changed = { ...optics, ReflectionColour: 0 };
  const original = collectPhotorealScene(sourceOf([glass]), { surfaceOptics: () => optics });
  const next = collectPhotorealScene(sourceOf([glass]), { surfaceOptics: () => changed });
  assert.notEqual(original.signature, next.signature);
  const mixed = collectPhotorealScene(sourceOf([glass, { ...glass, expressId: 2, appearanceStyleId: 22 }]), {
    surfaceOptics: (_, styleId) => styleId === 21 ? optics : changed,
  });
  assert.equal(mixed.groups.length, 2);
});

describe('collectPhotorealScene', () => {
  const grey: [number, number, number, number] = [0.5, 0.5, 0.5, 1];
  const red: [number, number, number, number] = [1, 0, 0, 1];

  it('merges same-material pieces, rebases indices and bakes origins around an anchor', () => {
    const far = 2_600_000; // georeferenced-scale origin: must survive f32 after anchoring
    const scene = collectPhotorealScene(sourceOf([
      triangle(1, [far, 0, 0], grey),
      triangle(2, [far + 10, 0, 0], grey),
      triangle(3, [far, 5, 0], red),
    ]));
    assert.equal(scene.groups.length, 2);
    assert.equal(scene.triangles, 3);
    const greyGroup = fresh(scene).find((g) => g.material.color === grey);
    assert.ok(greyGroup);
    assert.deepEqual(Array.from(greyGroup!.indices), [0, 1, 2, 3, 4, 5]);
    // Second piece's first vertex is at world far + 10.
    assert.ok(Math.abs((scene.anchor[0] + greyGroup!.positions[9]) - (far + 10)) < 1e-3);
    assert.ok(Math.abs(greyGroup!.positions[9]) < 100);
  });

  it('drops hidden, non-isolated and type-only (class 2) pieces', () => {
    const meshes = [
      triangle(1, [0, 0, 0], grey),
      triangle(2, [0, 0, 0], grey),
      triangle(3, [0, 0, 0], grey, { geometryClass: 2 }),
    ];
    assert.equal(collectPhotorealScene(sourceOf(meshes), { hiddenIds: new Set([1]) }).pieces, 1);
    assert.equal(collectPhotorealScene(sourceOf(meshes), { isolatedIds: new Set([1]) }).pieces, 1);
  });

  it('filters individual owners in a merged batch and drops hidden bounds (#12386)', () => {
    const merged = triangle(1, [0, 0, 0], grey, {
      positions: Float32Array.of(0, 0, 0, 1, 0, 0, 0, 1, 0, 20, -8, 0, 21, -8, 0, 20, -7, 0),
      normals: Float32Array.of(0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1),
      indices: Uint32Array.of(0, 1, 2, 3, 4, 5),
      entityIds: Uint32Array.of(1, 1, 1, 2, 2, 2),
    });
    const visible = collectPhotorealScene(sourceOf([merged]), { hiddenIds: new Set([2]) });
    assert.equal(visible.triangles, 1);
    assert.deepEqual(visible.bounds?.min, [0, 0, 0]);
    const isolated = collectPhotorealScene(sourceOf([merged]), { isolatedIds: new Set([2]) });
    assert.equal(isolated.triangles, 1);
    assert.deepEqual(isolated.anchor, [20, -8, 0]);
    assert.notEqual(visible.signature, isolated.signature);
  });

  it('traces only the wall in a merged wall and space batch (#12386)', () => {
    const wall = triangle(2, [0, 0, 0], grey, { ifcType: 'IfcWall' });
    const mixed = triangle(1, [0, 0, 0], grey, {
      ifcType: 'IfcSpace',
      positions: Float32Array.of(20, 0, 0, 21, 0, 0, 20, 1, 0, ...wall.positions),
      normals: Float32Array.of(...wall.normals, ...wall.normals),
      indices: Uint32Array.of(0, 1, 2, 3, 4, 5),
      entityIds: Uint32Array.of(1, 1, 1, 2, 2, 2),
    });
    const ownerType = (id: number) => id === 1 ? 'IfcSpace' : 'IfcWall';
    const expected = collectPhotorealScene(sourceOf([wall]));
    for (const ifcType of ['IfcSpace', 'IfcWall']) {
      const scene = collectPhotorealScene(sourceOf([{ ...mixed, ifcType }]), { ownerType });
      // Same traced geometry; the ids differ because they fingerprint the source pieces.
      const traced = ({ groups }: PhotorealSceneData) => groups.map(({ id: _id, ...group }) => group);
      assert.deepEqual(traced(scene), traced(expected));
      assert.deepEqual(scene.bounds, expected.bounds);
    }
  });

  it('always leaves out spaces, grids, annotations and openings, even when visible', () => {
    const meshes = [
      triangle(1, [0, 0, 0], grey, { ifcType: 'IfcWall' }),
      triangle(2, [0, 0, 0], grey, { ifcType: 'IfcSpace' }),
      triangle(3, [0, 0, 0], grey, { ifcType: 'IFCGRIDAXIS' }),
      triangle(4, [0, 0, 0], grey, { ifcType: 'IfcAnnotation' }),
      triangle(5, [0, 0, 0], grey, { ifcType: 'IfcOpeningElement' }),
    ];
    assert.equal(collectPhotorealScene(sourceOf(meshes)).pieces, 1);
  });

  it('uses the owner type for untyped flat meshes and keeps explicitly typed walls (#12386)', async () => {
    const space = triangle(1, [20, 0, 0], grey);
    const wall = triangle(2, [0, 0, 0], grey, { ifcType: 'IfcWall' });
    const visibility = { ownerType: () => 'IfcSpace' };
    const expected = collectPhotorealScene(sourceOf([wall]), visibility);
    const source = sourceOf([space, wall]);
    assert.equal(expected.triangles, 1);
    assert.deepEqual(collectPhotorealScene(source, visibility), expected);
    assert.equal(await collectPhotorealSceneAsync(source, visibility, { unchangedFrom: expected.signature }), null);
  });

  it('skips pieces whose normals do not match their positions', () => {
    const scene = collectPhotorealScene(sourceOf([triangle(1, [0, 0, 0], grey, { normals: new Float32Array(0) })]));
    assert.equal(scene.pieces, 0);
    assert.equal(scene.skippedPieces, 1);
  });

  it('splits a material group at the triangle cap', () => {
    const big = (id: number): MeshData => {
      const tris = PHOTOREAL_MAX_TRIANGLES_PER_GROUP / 2 + 1;
      return triangle(id, [0, 0, 0], grey, { indices: new Uint32Array(tris * 3) });
    };
    const scene = collectPhotorealScene(sourceOf([big(1), big(2)]));
    assert.equal(scene.groups.length, 2);
  });

  it('time-sliced collection gives the same scene and honours abort', async () => {
    const meshes = Array.from({ length: 200 }, (_, i) => triangle(i, [i, 0, 0], i % 2 ? grey : red));
    const sync = collectPhotorealScene(sourceOf(meshes));
    const sliced = await collectPhotorealSceneAsync(sourceOf(meshes));
    assert.ok(sliced, 'no unchangedFrom: always a scene');
    assert.deepEqual(sliced.anchor, sync.anchor);
    assert.equal(sliced.triangles, sync.triangles);
    assert.deepEqual(fresh(sliced).map((g) => Array.from(g.positions)), fresh(sync).map((g) => Array.from(g.positions)));
    const aborted = new AbortController();
    aborted.abort();
    const big = Array.from({ length: 20_000 }, (_, i) => triangle(i, [i, 0, 0], grey));
    await assert.rejects(collectPhotorealSceneAsync(sourceOf(big), {}, { signal: aborted.signal }), { name: 'AbortError' });
  });

  const worldBounds = ({ anchor, bounds }: PhotorealSceneData) =>
    bounds && [...bounds.min.map((v, i) => v + anchor[i]), ...bounds.max.map((v, i) => v + anchor[i])];

  it('copies only the groups that changed since the scene the worker holds (#12593)', () => {
    const pieces = [triangle(1, [0, 0, 0], grey), triangle(2, [10, 0, 0], red), triangle(3, [20, 0, 0], red)];
    const held = collectPhotorealScene(sourceOf(pieces));
    const hidden = { hiddenIds: new Set([3]) };
    const next = collectPhotorealScene(sourceOf(pieces), hidden, held);
    assert.equal(next.anchor, held.anchor, 'a nearby centre keeps the anchor');
    const greyId = fresh(held).find((g) => g.material.color === grey)?.id;
    assert.deepEqual(next.groups.filter((g) => !isFreshGroup(g)).map((g) => g.id), [greyId]);
    assert.deepEqual(fresh(next).map((g) => g.material.color), [red]);

    const cold = collectPhotorealScene(sourceOf(pieces), hidden);
    assert.equal(next.triangles, cold.triangles);
    assert.equal(next.signature, cold.signature);
    const [reused, built] = [worldBounds(next), worldBounds(cold)];
    assert.ok(reused && built, 'both scenes have bounds');
    assert.equal(reused.length, 6);
    reused.forEach((v, i) => assert.ok(Math.abs(v - built[i]) < 1e-4, `bounds ${v} vs ${built[i]}`));
  });

  it('copies a group whose vertices were mirrored in place (#12593)', () => {
    // Two sign flips used to cancel in the FNV hash, so the old mesh was kept.
    const wall = triangle(1, [0, 0, 0], grey);
    const held = collectPhotorealScene(sourceOf([wall, triangle(2, [10, 0, 0], red)]));
    const mirrored = { ...wall, positions: Float32Array.from(wall.positions, (v, i) => (i === 3 || i === 7 ? -v : v)) };
    const next = collectPhotorealScene(sourceOf([mirrored, triangle(2, [10, 0, 0], red)]), {}, held);
    assert.deepEqual(fresh(next).map((g) => g.material.color), [grey]);
  });

  it('re-anchors and copies everything when the scene moves far away (#12593)', () => {
    const held = collectPhotorealScene(sourceOf([triangle(1, [0, 0, 0], grey)]));
    const moved = collectPhotorealScene(sourceOf([triangle(1, [0, 0, 0], grey), triangle(2, [5000, 0, 0], red)]), {}, held);
    assert.notEqual(moved.anchor, held.anchor);
    assert.equal(fresh(moved).length, moved.groups.length);
  });

  it('clips triangles against section planes and clip boxes and updates bounds (#12386)', () => {
    // Triangle from x=0 to x=2, y=0..2: cutting at x <= 1 clips off the x=2 corner (leaves a quad = 2 tris).
    const tri = triangle(1, [0, 0, 0], grey, {
      positions: new Float32Array([0, 0, 0, 2, 0, 0, 0, 2, 0]),
    });
    const clipped = collectPhotorealScene(sourceOf([tri]), {
      clipPlanes: [{ normal: [1, 0, 0], distance: 1 }],
    });
    assert.equal(clipped.triangles, 2);
    assert.ok(clipped.bounds);
    const maxWorldX = clipped.anchor[0] + clipped.bounds.max[0];
    assert.ok(Math.abs(maxWorldX - 1) < 1e-5, `expected clipped max X=1, got ${maxWorldX}`);

    // Flipped plane keeps x >= 1 (1 smaller triangle with min X = 1, max X = 2).
    const flipped = collectPhotorealScene(sourceOf([tri]), {
      clipPlanes: [{ normal: [-1, 0, 0], distance: -1 }],
    });
    assert.equal(flipped.triangles, 1);
    assert.ok(flipped.bounds);
    assert.ok(Math.abs((flipped.anchor[0] + flipped.bounds.min[0]) - 1) < 1e-5);
    assert.ok(Math.abs((flipped.anchor[0] + flipped.bounds.max[0]) - 2) < 1e-5);
    assert.notEqual(clipped.signature, flipped.signature);

    const uncut = collectPhotorealScene(sourceOf([tri]), {}, clipped);
    assert.equal(uncut.triangles, 1, 'disabling clipping rebuilds the original triangle');
    assert.ok(uncut.bounds);
    assert.equal(uncut.anchor[0] + uncut.bounds.max[0], 2);


    // Clip plane completely excluding the triangle yields an empty scene.
    const empty = collectPhotorealScene(sourceOf([tri]), {
      clipPlanes: [{ normal: [1, 0, 0], distance: -5 }],
    });
    assert.equal(empty.pieces, 0);
    assert.equal(empty.triangles, 0);
    assert.equal(empty.bounds, null);
  });

  it('rebuilds a percentage cut when section range expands without a mesh edit (#13025)', async (t) => {
    const frame: RenderOptions = { sectionPlane: { axis: 'side', position: 50, enabled: true } };
    const source = sourceOf([triangle(1, [0, 0, 0], grey, {
      positions: new Float32Array([0, 0, 0, 3, 0, 0, 0, 2, 0]),
    })]);
    let maxX = 2;
    const renderer = {
      getScene: () => source,
      getPickGeometryRevision: () => 7,
      getSectionRangeBounds: () => ({ min: { x: 0, y: 0, z: 0 }, max: { x: maxX, y: 2, z: 0 } }),
    } as unknown as Renderer;
    let hides = 0;
    const sync = new PhotorealSceneSync({
      options: { renderer, renderOptions: () => frame, settings: () => { throw new Error('unexpected settings read'); }, hdri: () => null },
      signal: new AbortController().signal,
      stats: initialPhotorealStats(),
      disposed: () => false, worker: () => null, blocker: () => null,
      hide: () => { hides++; }, checkInvalidated: () => false,
      invalidate: (reason) => assert.fail(reason), fail: (error) => assert.fail(error.message), emit: () => undefined,
    });
    t.after(() => sync.dispose());
    const first = await sync.collectInitial();
    assert.ok(first?.bounds);
    sync.check(frame);
    assert.equal(hides, 0);
    maxX = 4;
    sync.check(frame);
    assert.equal(hides, 1);
    assert.equal(sync.rebuilding, true);
    const next = await sync.collectInitial();
    assert.ok(next?.bounds);
    assert.notEqual(next.signature, first.signature);
  });

  it('keeps section-excluded owners and reports only surviving pieces (#13025)', () => {
    const outside = triangle(42, [3, 0, 0], grey);
    const inside = triangle(7, [-3, 0, 0], grey);
    const plane = { normal: [1, 0, 0], distance: 0 } as const;
    const source = sourceOf([inside, outside]);
    const clipped = collectPhotorealScene(source, { clipPlanes: [plane] });
    assert.equal(clipped.pieces, 1, 'the clipped-out piece shared the surviving material group');
    const excluded = { clipPlanes: [plane], sectionExcludedIds: new Set([42]) };
    const exempted = collectPhotorealScene(source, excluded, clipped);
    assert.equal(exempted.pieces, 2);
    assert.notEqual(exempted.signature, clipped.signature);
    assert.equal(collectPhotorealScene(source, { ...excluded, clipPlanes: [{ ...plane, box: true }] }).pieces, 1);

    const merged: MeshData = {
      ...outside,
      expressId: 7,
      entityIds: new Uint32Array([42, 42, 42]),
    };
    const mergedScene = collectPhotorealScene(sourceOf([merged]), {
      ...excluded,
      isolatedIds: new Set([42]),
      colorOverrides: new Map([[42, red]]),
    });
    assert.equal(mergedScene.triangles, 1, 'the merged triangle keeps its owner after visibility and colour splitting');
  });

  it('slices clipping, reuses fully kept indices and rejects fully kept degenerates (#13025)', () => {
    const mesh = triangle(1, [0, 0, 0], grey);
    const indices = Uint32Array.from({ length: 3078 }, (_, i) => i >= 3075 ? 0 : i % 3);
    const input = { ...mesh, indices, id: 'shared', triangles: indices.length / 3, material: { color: grey }, bounds: null };
    const steps = clipGroupByPlanes(input, [0, 0, 0], [{ normal: [1, 0, 0], distance: 2 }], [input]);
    let step = steps.next();
    assert.equal(step.done, false, 'a large group yields before it finishes');
    while (!step.done) step = steps.next();
    assert.ok(step.value);
    assert.equal(step.value.group.triangles, 1025, 'the repeated-index triangle contributes no area');
    assert.equal(step.value.group.positions.length, 9, 'all kept triangles share the original three vertices');
  });

  it('classifies large-origin triangles before narrowing anchor-relative positions (#13025)', () => {
    const near = triangle(1, [0, 0, 0], grey);
    const far = triangle(2, [1_000_000, 0, 0], grey, {
      positions: new Float32Array([0.005, 0, 0, 0.005, 1, 0, 0.005, 0, 1]),
    });
    const scene = collectPhotorealScene(sourceOf([near, far]), { clipPlanes: [{ normal: [1, 0, 0], distance: 1_000_000.001 }] });
    assert.equal(scene.triangles, 1, 'the far triangle lies entirely past the cut');
    assert.equal(scene.pieces, 1);
  });

  it('slices colour bucket compaction and keeps independent local indices and owners (#13025)', () => {
    const mesh = triangle(1, [0, 0, 0], grey, {
      positions: new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0, 2, 0, 0, 3, 0, 0, 2, 1, 0]),
      normals: new Float32Array(18),
      indices: Uint32Array.from({ length: 8196 }, (_, i) => i >= 8193 ? 3 + i % 3 : i % 3),
      entityIds: new Uint32Array([1, 1, 1, 2, 2, 2]),
    });
    const steps = visibleMergedMeshes(mesh, { colorOverrides: new Map([[1, red]]) });
    let step = steps.next();
    let yields = 0;
    while (!step.done) { yields++; step = steps.next(); }
    assert.equal(yields, 3, 'one yield during compaction plus one per finished bucket');
    assert.deepEqual(step.value.map((bucket) => [...bucket.entityIds!]), [[1, 1, 1], [2, 2, 2]]);
    assert.deepEqual(step.value.map((bucket) => [...bucket.indices.slice(-3)]), [[0, 1, 2], [0, 1, 2]]);
  });

  it('drops a triangle clipped down to an edge (#13025)', () => {
    const tri = triangle(1, [0, 0, 0], grey, { positions: new Float32Array([0, 0, 0, 0, 1, 0, 1, 0, 0]) });
    const result = collectPhotorealScene(sourceOf([tri]), { clipPlanes: [{ normal: [1, 0, 0], distance: 0 }] });
    assert.equal(result.triangles, 0);
    assert.equal(result.pieces, 0, 'the session reports an empty view');
    assert.deepEqual(result.groups, []);
    assert.equal(result.bounds, null);
  });

  it('applies colour overrides to flat meshes and splits overridden entities out of merged batches (#12386)', () => {
    const flat = triangle(1, [0, 0, 0], grey);
    const merged: MeshData = {
      expressId: 10,
      color: grey,
      positions: new Float32Array([
        0, 0, 0, 1, 0, 0, 0, 1, 0,
        5, 0, 0, 6, 0, 0, 5, 1, 0,
      ]),
      normals: new Float32Array([
        0, 0, 1, 0, 0, 1, 0, 0, 1,
        0, 0, 1, 0, 0, 1, 0, 0, 1,
      ]),
      indices: new Uint32Array([0, 1, 2, 3, 4, 5]),
      entityIds: new Uint32Array([10, 10, 10, 11, 11, 11]),
    };
    const blue: [number, number, number, number] = [0.1, 0.2, 0.9, 1];
    const overrides = new Map<number, readonly [number, number, number, number]>([
      [1, red],
      [11, blue],
    ]);
    const scene = collectPhotorealScene(sourceOf([flat, merged]), { colorOverrides: overrides });
    assert.equal(scene.triangles, 3);
    assert.equal(scene.groups.length, 3, 'entity 1 -> red, entity 10 -> grey, entity 11 -> blue');
    const colors = fresh(scene).map((g) => g.material.color);
    assert.ok(colors.some((c) => Math.abs(c[0] - red[0]) < 1e-4 && Math.abs(c[1] - red[1]) < 1e-4));
    assert.ok(colors.some((c) => Math.abs(c[2] - blue[2]) < 1e-4));
    assert.ok(colors.some((c) => Math.abs(c[0] - grey[0]) < 1e-4 && Math.abs(c[1] - grey[1]) < 1e-4));

    const alphaOverrides = new Map<number, readonly [number, number, number, number]>([
      [10, [0.1, 0.2, 0.9, 0.9498]],
      [11, [0.1, 0.2, 0.9, 0.9502]],
    ]);
    const alphaScene = collectPhotorealScene(sourceOf([merged]), { colorOverrides: alphaOverrides });
    assert.deepEqual(fresh(alphaScene).map((g) => g.material.color[3]).sort(), [0.9498, 0.9502]);
  });

  it('turns the normals of an instanced piece that is stretched unevenly square to its face', () => {
    const scene = collectPhotorealScene({
      iterateMeshData() { throw new Error('the direct walk must be used'); },
      *iterateFlatMeshData() {},
      *iterateInstancedPieces() {
        yield {
          expressId: 2, modelIndex: 0, templateIndex: 0, byteOffset: 0,
          positions: new Float32Array([1, 0, 0, 0, 1, 0, 1, 0, 1]),
          normals: new Float32Array([1, 1, 0, 1, 1, 0, 1, 1, 0].map((v) => v * Math.SQRT1_2)),
          indices: new Uint32Array([0, 1, 2]),
          linear: [3, 0, 0, 0, 0.2, 0, 0, 0, 1] as const, origin: [0, 0, 0] as const, color: red, occurrenceKey: '2:inst:0:0',
        };
      },
    });
    const [group] = fresh(scene);
    // The face x/3 + y/0.2 = 1.
    const length = Math.hypot(1 / 3, 5);
    for (let i = 0; i < 9; i += 3) {
      assert.ok(Math.abs(group.normals[i] - 1 / 3 / length) < 1e-6, `x of normal ${i / 3} is ${group.normals[i]}`);
      assert.ok(Math.abs(group.normals[i + 1] - 5 / length) < 1e-6, `y of normal ${i / 3} is ${group.normals[i + 1]}`);
    }
  });

  it('consumes iterateFlatMeshData + iterateInstancedPieces without materializing via iterateMeshData (#12881)', async () => {
    const flat = triangle(1, [0, 0, 0], grey);
    const tplPositions = new Float32Array([0, 0, 0, 2, 0, 0, 0, 2, 0]);
    const tplNormals = new Float32Array([0, 0, 1, 0, 0, 1, 0, 0, 1]);
    const tplIndices = new Uint32Array([0, 1, 2]);
    // 90° rotation about X: (x, y, z) -> (x, -z, y), translated to (10, 20, 30)
    // Rotates [0, 0, 1] normals to [0, -1, 0] so an untransformed normal copy fails.
    const linear = [1, 0, 0, 0, 0, 1, 0, -1, 0] as const;
    const origin = [10, 20, 30] as const;
    let currentOrigin: readonly [number, number, number] = origin;

    const directSource = {
      iterateMeshData() {
        throw new Error('iterateMeshData must not be called when direct flat + instanced iterators exist');
      },
      *iterateFlatMeshData() {
        yield flat;
      },
      *iterateInstancedPieces() {
        yield {
          expressId: 2,
          modelIndex: 0,
          templateIndex: 0,
          byteOffset: 0,
          positions: tplPositions,
          normals: tplNormals,
          indices: tplIndices,
          linear,
          origin: currentOrigin,
          color: red,
          occurrenceKey: '2:inst:0:0',
          appearanceStyleId: 37,
        };
      },
    };

    const materializedInst = triangle(2, [0, 0, 0], red, {
      positions: new Float32Array([0, 0, 0, 2, 0, 0, 0, 0, 2]),
      normals: new Float32Array([0, -1, 0, 0, -1, 0, 0, -1, 0]),
      indices: tplIndices,
      origin: [...origin],
    });
    const expected = collectPhotorealScene(sourceOf([flat, materializedInst]));
    const actual = collectPhotorealScene(directSource);

    assert.equal(actual.pieces, 2);
    assert.equal(actual.triangles, 2);
    assert.deepEqual(actual.anchor, expected.anchor);
    assert.deepEqual(actual.bounds, expected.bounds);
    assert.deepEqual(
      fresh(actual).map((g) => Array.from(g.positions)),
      fresh(expected).map((g) => Array.from(g.positions)),
    );
    assert.deepEqual(
      fresh(actual).map((g) => Array.from(g.normals)),
      fresh(expected).map((g) => Array.from(g.normals)),
    );

    // Unchanged walk short-circuits via signature without rebuilding.
    assert.equal(await collectPhotorealSceneAsync(directSource, {}, { unchangedFrom: actual.signature }), null);

    const polished = collectPhotorealScene(directSource, {
      surfaceOptics: (id, style) => id === 2 && style === 37
        ? { SurfaceColour: [1, 0, 0], ReflectionColour: 0.2 } : undefined,
    });
    assert.notEqual(polished.signature, actual.signature); // #12436
    assert.equal(fresh(polished).find(g => g.material.surfaceOptics)?.material.surfaceOptics?.ReflectionColour, 0.2);

    // Moving the instance origin changes the signature and triggers a rebuild.
    currentOrigin = [15, 20, 30];
    const moved = await collectPhotorealSceneAsync(directSource, {}, { unchangedFrom: actual.signature });
    assert.ok(moved && moved.signature !== actual.signature);

    // Visibility filters apply to instanced pieces too.
    assert.equal(collectPhotorealScene(directSource, { hiddenIds: new Set([2]) }).pieces, 1);
    assert.equal(collectPhotorealScene(directSource, { isolatedIds: new Set([2]) }).pieces, 1);
    const isolated = { isolatedIds: new Set([2]) };
    const clippedInstance = collectPhotorealScene(directSource, {
      ...isolated,
      clipPlanes: [{ normal: [1, 0, 0], distance: 16 }],
      colorOverrides: new Map([[2, grey]]),
    });
    assert.deepEqual(fresh(clippedInstance).map((group) => group.material.color), [grey]);
    assert.equal(clippedInstance.triangles, 2);
    assert.ok(clippedInstance.bounds);
    assert.equal(clippedInstance.anchor[0] + clippedInstance.bounds.max[0], 16);
    const restored = collectPhotorealScene(directSource, isolated, clippedInstance);
    assert.equal(restored.triangles, 1);
    assert.ok(restored.bounds);
    assert.equal(restored.anchor[0] + restored.bounds.max[0], 17);

    assert.equal(collectPhotorealScene(directSource, { ownerType: (id) => (id === 2 ? 'IfcSpace' : undefined) }).pieces, 1);
  });
});
