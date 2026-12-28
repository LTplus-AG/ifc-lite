/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * #15191: daylight must not depend on the arrival order of meshes or triangles.
 *
 * `collectPhotorealScene` emits `scene.groups` in first-seen material order.
 * `bakeDaylight` averages integer 0-255 sample colours per solid cell so that
 * neither group order, triangle order inside a group, nor how triangles are
 * split across groups can change the baked light.
 */

import assert from 'node:assert/strict';
import { access, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import type { MeshData } from '@ifc-lite/geometry';
import type { IfcAPI } from '@ifc-lite/wasm';
import { collectPhotorealScene, type PhotorealSceneData } from '../../lib/photoreal/photoreal-scene.js';
import { bakeDaylight } from './daylight-volume.js';

interface LightCounts {
  total: number;
  r: number;
  g: number;
  b: number;
  a: number;
}

function countLit(light: Uint8Array): LightCounts {
  let total = 0, r = 0, g = 0, b = 0, a = 0;
  for (let i = 0; i < light.length; i += 4) {
    if (light[i] > 0) { r++; total++; }
    if (light[i + 1] > 0) { g++; total++; }
    if (light[i + 2] > 0) { b++; total++; }
    if (light[i + 3] > 0) { a++; total++; }
  }
  return { total, r, g, b, a };
}

function diffLights(a: Uint8Array, b: Uint8Array): { diffBytes: number; diffAlpha: number; maxByteDiff: number } {
  assert.equal(a.length, b.length);
  let diffBytes = 0, diffAlpha = 0, maxByteDiff = 0;
  for (let i = 0; i < a.length; i++) {
    const d = Math.abs(a[i] - b[i]);
    if (d > 0) {
      diffBytes++;
      if (i % 4 === 3) diffAlpha++;
      if (d > maxByteDiff) maxByteDiff = d;
    }
  }
  return { diffBytes, diffAlpha, maxByteDiff };
}

/** Open-topped box shell: floor + 4 walls, shifted slightly inward by `inset` to model a second layer in the same voxels. */
function shellMesh(expressId: number, inset: number, color: [number, number, number, number]): MeshData {
  const lo = inset, hi = 20 - inset, top = 8 - inset;
  const positions = Float32Array.of(
    lo, lo, lo,  hi, lo, lo,  hi, lo, hi,  lo, lo, hi,
    lo, top, lo, hi, top, lo, hi, top, hi, lo, top, hi,
  );
  const normals = new Float32Array(positions.length);
  for (let i = 1; i < normals.length; i += 3) normals[i] = 1;
  const indices = Uint32Array.of(
    0, 1, 2, 0, 2, 3, // floor
    0, 1, 5, 0, 5, 4, // -z wall
    1, 2, 6, 1, 6, 5, // +x wall
    2, 3, 7, 2, 7, 6, // +z wall
    3, 0, 4, 3, 4, 7, // -x wall
  );
  return { expressId, ifcType: 'IfcWall', positions, normals, indices, color };
}

function shuffleTriangles(indices: Uint32Array, seed: number): Uint32Array {
  const triCount = indices.length / 3;
  const order = Array.from({ length: triCount }, (_, i) => i);
  let state = seed >>> 0;
  for (let i = order.length - 1; i > 0; i--) {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    const j = state % (i + 1);
    const tmp = order[i]; order[i] = order[j]; order[j] = tmp;
  }
  const out = new Uint32Array(indices.length);
  for (let i = 0; i < triCount; i++) {
    const src = order[i] * 3;
    out[i * 3] = indices[src];
    out[i * 3 + 1] = indices[src + 1];
    out[i * 3 + 2] = indices[src + 2];
  }
  return out;
}

function bakeOrdered(meshes: readonly MeshData[]): Uint8Array {
  const scene = collectPhotorealScene({ iterateMeshData: () => meshes });
  const volume = bakeDaylight(scene);
  assert.ok(volume, 'expected bakeDaylight to return a volume');
  return volume.light;
}

test('#15191 bakeDaylight gives identical lit values regardless of mesh arrival order on overlapping cells', () => {
  // Two layers 0.02 m apart (far smaller than the ~0.22 m voxel size), matching
  // the near-white (#f9f9f9) vs medium-grey (#7f7f7f) layers in Office_A.
  const whiteLayer = shellMesh(1, 0, [0.98, 0.98, 0.98, 1]);
  const greyLayer = shellMesh(2, 0.02, [0.45, 0.45, 0.45, 1]);

  const orderA1 = bakeOrdered([whiteLayer, greyLayer]);
  const orderA2 = bakeOrdered([whiteLayer, greyLayer]);
  assert.equal(diffLights(orderA1, orderA2).diffBytes, 0, 'same order twice must be byte-for-byte identical');

  const orderB = bakeOrdered([greyLayer, whiteLayer]);
  const countsA = countLit(orderA1);
  const countsB = countLit(orderB);
  const diff = diffLights(orderA1, orderB);

  assert.equal(diff.diffAlpha, 0, 'sky (alpha) must not depend on colour order');
  assert.equal(countsA.a, countsB.a, 'lit alpha count must match across orders');
  assert.equal(countsA.total, countsB.total, 'total lit count must match across orders');
  assert.equal(diff.diffBytes, 0, 'every baked byte must match across mesh orders');
});

test('#15191 bakeDaylight is invariant to shuffling triangles inside groups and splitting a colour across groups', () => {
  const white = shellMesh(1, 0, [0.98, 0.98, 0.98, 1]);
  const grey = shellMesh(2, 0.02, [0.45, 0.45, 0.45, 1]);
  const warm = shellMesh(3, 0.04, [0.8, 0.5, 0.2, 1]);
  const baseScene = collectPhotorealScene({ iterateMeshData: () => [white, grey, warm] });
  const baseLight = bakeDaylight(baseScene)?.light;
  assert.ok(baseLight);

  // Shuffle triangles inside every group and reverse the groups.
  const shuffledGroups: PhotorealSceneData['groups'] = [...baseScene.groups].reverse().map((group, idx) => {
    assert.ok('positions' in group);
    return { ...group, indices: shuffleTriangles(group.indices, 101 + idx * 37) };
  });
  const shuffledLight = bakeDaylight({ ...baseScene, groups: shuffledGroups })?.light;
  assert.ok(shuffledLight);
  assert.equal(diffLights(baseLight, shuffledLight).diffBytes, 0, 'shuffled triangles and reversed groups must be byte-for-byte identical');

  // Split the white group's triangles into two separate groups interleaved around grey/warm.
  const [first, second, third] = baseScene.groups;
  assert.ok(first && second && third && 'positions' in first);
  const mid = Math.floor(first.indices.length / 6) * 3;
  const partA = { ...first, id: `${first.id}#a`, indices: first.indices.slice(0, mid), triangles: mid / 3 };
  const partB = { ...first, id: `${first.id}#b`, indices: first.indices.slice(mid), triangles: (first.indices.length - mid) / 3 };
  const splitLight = bakeDaylight({ ...baseScene, groups: [partA, second, partB, third] })?.light;
  assert.ok(splitLight);
  assert.equal(diffLights(baseLight, splitLight).diffBytes, 0, 'splitting a colour across groups must not change the sample mean');
});

test('#15191 mixed solid cells bounce the exact integer sample mean of their overlapping colours', () => {
  // 1:1 overlap of pure red (255,0,0) and pure blue (0,0,255) on the exact same
  // triangles -> integer sample mean (128, 0, 128). Wrong-but-stable rules
  // (brightest -> red, darkest -> blue, max-channel -> 255,0,255) all fail.
  const red = shellMesh(1, 0, [1, 0, 0, 1]);
  const blue = shellMesh(2, 0, [0, 0, 1, 1]);
  const expectedHalf = bakeOrdered([shellMesh(3, 0, [128 / 255, 0, 128 / 255, 1])]);
  const mixRB = bakeOrdered([red, blue]);
  const mixBR = bakeOrdered([blue, red]);

  const counts = countLit(mixRB);
  assert.ok(counts.r > 0 && counts.b > 0 && counts.g === 0, 'expected red and blue bounce with zero green');
  assert.equal(diffLights(mixRB, expectedHalf).diffBytes, 0, '[red, blue] must match exact (128,0,128) sample mean');
  assert.equal(diffLights(mixBR, expectedHalf).diffBytes, 0, '[blue, red] must match exact (128,0,128) sample mean');

  // 2:1 sample ratio: two red copies + one blue copy in one red group vs one blue
  // group -> sample mean (Math.round(510/3)=170, 0, Math.round(255/3)=85).
  // A per-group mean would ignore the 2:1 ratio and produce (128, 0, 128) instead.
  const red2 = shellMesh(4, 0, [1, 0, 0, 1]);
  const expectedTwoThirds = bakeOrdered([shellMesh(5, 0, [170 / 255, 0, 85 / 255, 1])]);
  const mix2to1A = bakeOrdered([red, red2, blue]);
  const mix2to1B = bakeOrdered([blue, red, red2]);
  assert.equal(diffLights(mix2to1A, expectedTwoThirds).diffBytes, 0, '2:1 red:blue must match exact (170,0,85) sample mean');
  assert.equal(diffLights(mix2to1B, expectedTwoThirds).diffBytes, 0, '2:1 blue:red must match exact (170,0,85) sample mean');
  assert.ok(diffLights(mix2to1A, expectedHalf).diffBytes > 0, '2:1 weighting must differ from unweighted 1:1 mean');
});

let wasmApi: IfcAPI | undefined;

async function loadFixtureMeshes(fileName: string): Promise<MeshData[] | null> {
  const wasmPath = process.env.IFC_LITE_WASM_PATH
    ?? fileURLToPath(new URL('../../../../../packages/wasm/pkg/ifc-lite_bg.wasm', import.meta.url));
  const fixturePath = process.env.IFC_LITE_MODELS_DIR
    ? join(process.env.IFC_LITE_MODELS_DIR, fileName)
    : fileURLToPath(new URL(`../../../../../tests/models/ara3d/${fileName}`, import.meta.url));
  try {
    await Promise.all([access(wasmPath), access(fixturePath)]);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw error;
  }
  if (!wasmApi) {
    const { default: init, IfcAPI } = await import('@ifc-lite/wasm');
    await init({ module_or_path: await readFile(wasmPath) });
    wasmApi = new IfcAPI();
  }
  const helperPath = new URL('../../../../../scripts/lib/mesh-via-prepass.mjs', import.meta.url).href;
  const { parseMeshesViaPrePass } = await import(helperPath) as {
    parseMeshesViaPrePass: (api: IfcAPI, content: string) => {
      length: number;
      get: (i: number) => MeshData | undefined;
    };
  };
  const content = await readFile(fixturePath, 'utf8');
  const collection = parseMeshesViaPrePass(wasmApi, content);
  const meshes: MeshData[] = [];
  for (let i = 0; i < collection.length; i++) {
    const m = collection.get(i);
    if (!m) continue;
    meshes.push({
      expressId: m.expressId,
      ifcType: m.ifcType,
      positions: m.positions,
      normals: m.normals,
      indices: m.indices,
      color: [m.color[0], m.color[1], m.color[2], m.color[3]],
      geometryClass: m.geometryClass,
      geometryItemId: m.geometryItemId,
      materialId: m.materialId,
      origin: m.origin,
    });
  }
  return meshes;
}

for (const fixture of ['Office_A_20110811.ifc', 'AC20-FZK-Haus.ifc'] as const) {
  test(`#15191 ${fixture}: daylight lit count must not depend on mesh arrival order`, async (t) => {
    const meshes = await loadFixtureMeshes(fixture);
    if (!meshes) {
      t.skip(`Run pnpm fixtures and pnpm build:wasm to test ${fixture}`);
      return;
    }

    const fwd1 = bakeOrdered(meshes);
    const fwd2 = bakeOrdered(meshes);
    assert.equal(diffLights(fwd1, fwd2).diffBytes, 0, 'same order twice must be byte-for-byte identical');

    const rev = bakeOrdered([...meshes].reverse());
    const countsFwd = countLit(fwd1);
    const countsRev = countLit(rev);
    const diff = diffLights(fwd1, rev);

    assert.equal(diff.diffAlpha, 0, 'sky (alpha) must not depend on mesh order');
    assert.equal(countsFwd.a, countsRev.a, 'lit alpha count must match across orders');
    assert.equal(countsFwd.total, countsRev.total, `${fixture} total lit count must match across mesh orders`);
    assert.equal(diff.diffBytes, 0, `${fixture} every baked byte must match across mesh orders`);
  });
}
