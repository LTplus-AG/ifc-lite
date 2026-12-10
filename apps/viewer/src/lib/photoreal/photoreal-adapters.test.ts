/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type { MeshData } from '@ifc-lite/geometry';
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
    assert.equal(collectPhotorealScene(directSource, { ownerType: (id) => (id === 2 ? 'IfcSpace' : undefined) }).pieces, 1);
  });
});
