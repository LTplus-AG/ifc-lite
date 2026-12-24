/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** Cutting a building pad with several terrains loaded: each is cut, or reported with a reason (#14746). */

import '@/test/setup-dom.js';
import assert from 'node:assert/strict';
import { afterEach, mock, test } from 'node:test';
import { Renderer } from '@ifc-lite/renderer';
import type { MeshData } from '@ifc-lite/geometry';
import { useViewerStore } from '@/store';
import { fixtureModel } from '@/test/store-fixture';
import { appearanceInstanceScene } from '@/test/appearance-instance-scene';
import { setGlobalRendererRef } from '@/lib/renderer-ref';
import { modelIndices } from '@/lib/model-placement/model-indices';
import { cutAnchorFootprintFromTerrain } from './cut-terrain-footprint';

const initial = useViewerStore.getState();
afterEach(() => {
  setGlobalRendererRef(null);
  useViewerStore.setState(initial, true);
  mock.restoreAll();
});

/** 100 x 100 m of ground, and what is left of it around the 12 x 10 m model with 1 m margin. */
const WHOLE = 100 * 100;
const CUT = WHOLE - 14 * 12;

const ground = (expressId: number): MeshData => ({
  expressId,
  positions: new Float32Array([-50, 3, -50, 50, 3, -50, 50, 3, 50, -50, 3, 50]),
  normals: new Float32Array([0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1, 0]),
  indices: new Uint32Array([0, 1, 2, 0, 2, 3]),
  color: [0.8, 0.78, 0.72, 1],
});
/** Vertices merged from several objects: the clipper throws on them. */
const merged = (expressId: number): MeshData => ({ ...ground(expressId), entityIds: new Uint32Array(4) });

/** The same ground as a grid of 102,400 vertices, more than the finished terrain may have (#14742). */
const detailed = (expressId: number): MeshData => {
  const nodes = 320;
  const positions = Float32Array.from({ length: nodes * nodes * 3 }, (_, i) => {
    const vertex = Math.floor(i / 3);
    return [(vertex % nodes) * (100 / (nodes - 1)) - 50, 3, Math.floor(vertex / nodes) * (100 / (nodes - 1)) - 50][i % 3]!;
  });
  const indices: number[] = [];
  for (let i = 0; i < nodes * (nodes - 1); i += 1) if (i % nodes < nodes - 1) indices.push(i, i + nodes, i + nodes + 1, i, i + nodes + 1, i + 1);
  return { ...ground(expressId), positions, normals: positions.map((_, i) => (i % 3 === 1 ? 1 : 0)), indices: new Uint32Array(indices) };
};

/** Terrains under one model, in a real scene that refuses the first upload of each id in `refuse`. */
function open(terrains: MeshData[], refuse: number[] = [], onRefusal = () => {}) {
  const native = appearanceInstanceScene([]);
  const renderer = new Renderer(document.createElement('canvas'));
  const refusing = new Set(refuse);
  mock.method(renderer, 'isReady', () => true);
  mock.method(renderer, 'getScene', () => native.scene);
  mock.method(renderer, 'requestRender', () => {});
  mock.method(renderer, 'addMeshes', (added: MeshData[]) => {
    if (added.some((mesh) => refusing.delete(mesh.expressId))) {
      onRefusal();
      return { ok: false as const, reason: 'device-lost' as const };
    }
    native.scene.appendToBatches(added, native.device, native.pipeline, false);
    return { ok: true as const, value: undefined };
  });
  setGlobalRendererRef({ current: renderer });
  const box = { min: { x: -6, y: 0, z: -5 }, max: { x: 6, y: 8, z: 5 } };
  const model = (id: string, meshes: MeshData[]) => [id, {
    ...fixtureModel(id),
    geometryResult: { meshes, totalVertices: 0, totalTriangles: 0, coordinateInfo: { originShift: { x: 0, y: 0, z: 0 }, originalBounds: box, shiftedBounds: box, hasLargeCoordinates: false } },
  }] as const;
  const ids = terrains.map((_, i) => `terrain-${i + 1}`);
  useViewerStore.setState({
    models: new Map([model('ifc', []), ...terrains.map((mesh, i) => model(ids[i]!, [mesh]))]),
    siteContextModels: new Map(ids.map((id) => [id, { kind: 'terrain' as const, attribution: [], issues: [], complete: true, origin: [0, 0, 0] as [number, number, number] }])),
  });
  return {
    cut: () => cutAnchorFootprintFromTerrain('ifc', 1),
    /** Triangles the renderer has for a terrain, by its express id. */
    drawn: (expressId: number) => (native.scene.getMeshData(expressId)?.indices.length ?? 0) / 3,
    /** Another terrain under the id of a loaded one. */
    replace: (id: string, mesh: MeshData) => useViewerStore.getState().updateModel(id, { geometryResult: model(id, [mesh])[1].geometryResult }),
    moveModel: () => native.scene.setModelTranslation(modelIndices(useViewerStore.getState().models).get('ifc')!, [30, 0, 0]),
    /** Square metres of ground each terrain has, rounded. */
    ground: () => ids.map((id) => Math.round(useViewerStore.getState().models.get(id)!.geometryResult!.meshes.reduce((sum, { indices, positions }) => {
      for (let t = 0; t < indices.length; t += 3) {
        const [a, b, c] = [indices[t]! * 3, indices[t + 1]! * 3, indices[t + 2]! * 3];
        sum += Math.abs((positions[b]! - positions[a]!) * (positions[c + 2]! - positions[a + 2]!)
          - (positions[c]! - positions[a]!) * (positions[b + 2]! - positions[a + 2]!)) / 2;
      }
      return sum;
    }, 0))),
  };
}

test('a terrain whose upload is refused is reported, and the others are cut (#14746)', async () => {
  const scene = open([ground(1), ground(2), ground(3)], [2]);
  const { cut, refused } = await scene.cut();
  assert.deepEqual(scene.ground(), [CUT, WHOLE, CUT]);
  assert.deepEqual(cut, ['terrain-1', 'terrain-3']);
  assert.deepEqual(refused.map(({ modelId }) => modelId), ['terrain-2']);
  assert.match(refused[0]!.reason, /device-lost/);
});

test('an error in one terrain is reported, and the ones after it are still cut (#14746)', async () => {
  const scene = open([ground(1), merged(2), ground(3)]);
  const { cut, refused } = await scene.cut();
  assert.deepEqual(scene.ground(), [CUT, WHOLE, CUT]);
  assert.deepEqual(cut, ['terrain-1', 'terrain-3']);
  assert.deepEqual(refused.map(({ modelId }) => modelId), ['terrain-2']);
});

test('a terrain over the vertex limit is reported, and the others are cut (#14746)', async () => {
  const scene = open([ground(1), detailed(2), ground(3)]);
  const { cut, refused } = await scene.cut();
  assert.deepEqual(scene.ground(), [CUT, WHOLE, CUT]);
  assert.deepEqual(cut, ['terrain-1', 'terrain-3']);
  assert.deepEqual(refused.map(({ modelId }) => modelId), ['terrain-2']);
  assert.match(refused[0]!.reason, /output budget exceeded/);
});

test('when every terrain is refused, each is reported with its own reason (#14746)', async () => {
  const scene = open([ground(1), merged(2)], [1]);
  const { cut, refused } = await scene.cut();
  assert.deepEqual(scene.ground(), [WHOLE, WHOLE]);
  assert.deepEqual(cut, []);
  assert.deepEqual(refused.map(({ modelId }) => modelId), ['terrain-1', 'terrain-2']);
  assert.match(refused[0]!.reason, /device-lost/);
  assert.match(refused[1]!.reason, /merged/);
});

test('without a terrain there is nothing to cut and nothing to report (#14746)', async () => {
  assert.deepEqual(await open([]).cut(), { cut: [], refused: [], skipped: [] });
});

// ---- The user goes on working while the clipper answers ---------------------

const remove = (id: string) => useViewerStore.getState().removeModel(id);
const issuesOf = (id: string) => useViewerStore.getState().siteContextModels.get(id)?.issues.length ?? 0;
/** Settles as soon as a terrain has an issue. Race it with the cut, which may end without one. */
const refusalOf = (id: string) => new Promise<void>((resolve) => {
  const stop = useViewerStore.subscribe(() => { if (issuesOf(id)) { stop(); resolve(); } });
});
const groundOf = (id: string) => useViewerStore.getState().models.get(id)?.geometryResult?.meshes[0];

test('a terrain removed while another one is refused stays away, in the store and in the scene (#14746)', async () => {
  const scene = open([ground(1), ground(2), ground(3)], [1], () => remove('terrain-2'));
  const { cut, refused, skipped } = await scene.cut();
  assert.equal(scene.drawn(2), 0);
  assert.equal(useViewerStore.getState().models.has('terrain-2'), false);
  assert.deepEqual([cut, refused.map(({ modelId }) => modelId), skipped], [['terrain-3'], ['terrain-1'], ['terrain-2']]);
});

test('a terrain replaced while another one is refused is not overwritten (#14746)', async () => {
  const other = ground(2);
  const scene = open([ground(1), ground(2)], [1], () => scene.replace('terrain-2', other));
  const { cut, refused, skipped } = await scene.cut();
  assert.equal(groundOf('terrain-2'), other);
  assert.equal(scene.drawn(2), 0, 'nothing of the old one is uploaded');
  assert.deepEqual([cut, refused.map(({ modelId }) => modelId), skipped], [[], ['terrain-1'], ['terrain-2']]);
});

for (const [what, change] of [
  ['removed', () => remove('terrain-1')],
  ['no longer a terrain', () => useViewerStore.setState({ siteContextModels: new Map() })],
  ['aligned again', () => { const mesh = groundOf('terrain-1')!; mesh.positions = mesh.positions.map((value) => value + 7); }],
] as const) {
  test(`a terrain that is ${what} during its own cut is left alone (#14746)`, async () => {
    const scene = open([ground(1)]);
    const cutting = scene.cut();
    change();
    const left = useViewerStore.getState().models.get('terrain-1')?.geometryResult;
    const result = await cutting;
    assert.equal(scene.drawn(1), 0);
    assert.equal(useViewerStore.getState().models.get('terrain-1')?.geometryResult, left);
    assert.deepEqual(result, { cut: [], refused: [], skipped: ['terrain-1'] });
  });
}

for (const [what, change] of [
  ['removed', () => remove('ifc')],
  ['moved', (scene: ReturnType<typeof open>) => scene.moveModel()],
  ['given other geometry', (scene: ReturnType<typeof open>) => scene.replace('ifc', ground(9))],
] as const) {
  test(`when the building is ${what} during the cut, the cut ends quietly (#14746)`, async () => {
    const scene = open([ground(1), ground(2), ground(3)], [1]);
    const cutting = scene.cut();
    // The first terrain is refused, and the building changes while the second one is being cut.
    await Promise.race([refusalOf('terrain-1'), cutting]);
    assert.equal(issuesOf('terrain-1'), 1, 'the first terrain is refused before the cut is over');
    change(scene);
    const { cut, refused, skipped } = await cutting;
    assert.deepEqual(scene.ground(), [WHOLE, WHOLE, WHOLE]);
    assert.deepEqual([2, 3].map(scene.drawn), [0, 0]);
    assert.deepEqual([cut, refused, skipped.sort()], [[], [], ['terrain-1', 'terrain-2', 'terrain-3']]);
  });
}

test('a terrain is left alone when the renderer goes during the cut (#14746)', async () => {
  const scene = open([ground(1)]);
  const cutting = scene.cut();
  setGlobalRendererRef(null);
  const result = await cutting;
  assert.deepEqual(scene.ground(), [WHOLE]);
  assert.deepEqual(result, { cut: [], refused: [], skipped: ['terrain-1'] });
});
