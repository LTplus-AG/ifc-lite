/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * #14862 and #14895 together: the repeated shapes of an aligned or turned model that are lifted or moved stand at one
 * place, in the scene, in the stored copy, after a graphics restart and when a part arrives late. The alignment here turns
 * the model and doubles heights, so a move that is counted in the wrong axes, twice or not at all shows.
 */

import '@/test/setup-dom.js';
import 'fake-indexeddb/auto';
import assert from 'node:assert/strict';
import { afterEach, it, type TestContext } from 'node:test';
import { act } from 'react';
import type { MeshData } from '@ifc-lite/geometry';
import type { Renderer } from '@ifc-lite/renderer';
import { liveDrawingGeometry } from '@/lib/drawing/drawing-geometry-context';
import { useViewerStore, type FederatedModel } from '@/store';
import { enqueueInstancedShards, hasPendingInstancedShards, instancedShardSupplyToken } from '@/store/instancedShardQueue';
import { modelIndices } from '@/lib/model-placement/model-indices';
import { syncInstanceFrames } from '@/lib/geo/instance-alignment';
import { moveElementMesh } from '@/lib/model-placement/move-element';
import { settleQueuedMoves } from '@/lib/model-placement/settle-moves';
import { emptyPlacementState } from '@/lib/model-placement/state';
import { setGlobalRendererRef } from '@/lib/renderer-ref';
import { syncModelRotationsToRenderer } from '@/components/viewer/useModelRotationSync';
import { noteSceneGeometry } from '@/lib/released-mesh-provenance';
import { buildShardBytes } from '@/test/instanced-shard-fixture';
import { INSTANCED, at, cleanUp, load, move, queueExploded, storeOf, triangle, type Loaded } from '@/test/moved-shapes-fixture';
import { withInstancedMeshes, withReleasedExportGeometry } from '@/utils/instancedExport';
import { ReadbackRaycastFeeder, type ReadbackRaycastHost } from './readback-raycast-feeder';

type Point = [number, number, number];
const turned = (x: number, y: number, z: number): Point => [z + 10, 2 * y, -x];
const elsewhere = (x: number, y: number, z: number): Point => [x + 5, y, z - 3];
const START: Point = [1, 2, 3];
const plus = (a: readonly number[], b: readonly number[]) => a.map((v, i) => v + b[i]);

afterEach(cleanUp);
/** `load` with a repeated shape at `START`, and a parsed file, which a 2D drawing asks for the type. */
async function loadAt(t: TestContext, lift: number, map?: typeof turned, start = START): Promise<Loaded> {
  const loaded = await load(t, lift, start, false, map), { model } = loaded;
  Object.assign(model, { ifcDataStore: await storeOf(INSTANCED) });
  await act(async () => useViewerStore.setState({ models: new Map([[model.id, model]]) }));
  return loaded;
}
const indexOf = ({ model }: Loaded) => modelIndices(useViewerStore.getState().models).get(model.id)!;
const drawn = (scene: Loaded['scene'], id = INSTANCED) => scene.getInstancedMeshDataPieces(id)!.map(at);
const only = (meshes: readonly MeshData[], id: number) => meshes.filter((mesh) => mesh.expressId === id).map(at);

/** Where an export, a 2D drawing and, once the shapes are released, a click find the parts of `id`. */
async function found(loaded: Loaded, id = INSTANCED, modelId = loaded.model.id) {
  const models = useViewerStore.getState().models, { geometryResult, idOffset, maxExpressId } = models.get(modelId)!;
  const exported = await withReleasedExportGeometry((context) =>
    only(withInstancedMeshes(geometryResult!, { modelId, idOffset: idOffset ?? 0, maxExpressId: maxExpressId! }, context).meshes, id), [modelId]);
  const meshes = [...models.values()].flatMap((model) => model.geometryResult!.meshes), drawing: number[][] = [];
  const pass = (await liveDrawingGeometry(meshes, () => true)).source((mesh) => mesh.expressId === id, { instanced: true }).pass('geometry');
  for await (const group of pass) drawing.push(...only(group, id));
  return { exported, drawing };
}
async function clicked(loaded: Loaded, id = INSTANCED, modelId = loaded.model.id): Promise<number[][]> {
  let fed: readonly MeshData[] = [];
  const { scene } = loaded, { min } = scene.getInstancedEntityBounds(id)!;
  const host = { pick: async () => ({ expressId: id, worldXYZ: min }), getScene: () => scene,
    setReadbackRaycastMeshes: (meshes: readonly MeshData[] | null) => { fed = meshes ?? []; } } as unknown as ReadbackRaycastHost;
  const feeder = new ReadbackRaycastFeeder(host, () => loaded.tap, () => modelId);
  assert.equal(await feeder.prepare(0, 0), 'fed', String(feeder.lastError));
  return only(fed, id);
}

/** The shape stands at `place` for every reader: from memory, from the stored copy, and in the scene built from that after a device loss. */
async function staysAt(loaded: Loaded, place: number[], parts = 1): Promise<void> {
  const all = Array(parts).fill(place), everywhere = { exported: all, drawing: all };
  assert.deepEqual(drawn(loaded.scene), all, 'in the scene');
  assert.deepEqual(await found(loaded), everywhere, 'before the release');
  await loaded.release();
  assert.deepEqual(await found(loaded), everywhere, 'after the release');
  assert.deepEqual(await clicked(loaded), all, 'a click after the release');
  noteSceneGeometry(loaded.model.geometryResult!.meshes); // what the viewport last drew: a rebuild asks for it
  assert.deepEqual(drawn(await loaded.loseDevice(() => {})), all, 'after a graphics restart');
}
const drained = () => act(async () => { for (let i = 0; i < 200 && hasPendingInstancedShards(); i++) await new Promise((resolve) => setTimeout(resolve, 10)); });

it('a storey lift and a move by hand count once in an aligned model', async (t) => {
  const loaded = await loadAt(t, 0, turned), [start] = drawn(loaded.scene);
  await act(async () => queueExploded(7, loaded));
  await move([[INSTANCED, [1, 2, 3]]]);
  await staysAt(loaded, plus(start, [1, 9, 3]));
});

it('a part of an aligned model that arrives while Exploded is on is lifted once', async (t) => {
  const start = drawn((await loadAt(t, 0, turned)).scene)[0];
  await cleanUp();
  await staysAt(await loadAt(t, 7, turned), plus(start, [0, 7, 0]));
});

it('a later part of a moved shape joins it in an aligned model', async (t) => {
  const loaded = await loadAt(t, 0, turned), { model } = loaded, [start] = drawn(loaded.scene);
  await act(async () => queueExploded(7, loaded));
  await move([[INSTANCED, [1, 2, 3]]]);
  enqueueInstancedShards(model.id, [buildShardBytes(INSTANCED, START)], instancedShardSupplyToken(model.id));
  await drained();
  await staysAt(loaded, plus(start, [1, 9, 3]), 2);
});

it('a move is where the shape is when its model is aligned again', async (t) => {
  const loaded = await loadAt(t, 0, turned), { model, scene } = loaded;
  await move([[INSTANCED, [1, 2, 3]]]);
  const frame = { map: elsewhere };
  await act(async () => useViewerStore.setState({ models: new Map([[model.id, { ...model, instanceAlignment: { frame, oversized: new Set() } } as FederatedModel]]) }));
  scene.setModelInstanceFrame(indexOf(loaded), frame);
  // In the model's own axes, Y up, the shape starts at [1, 3, -2], and `turned` taken back makes the move [-3, 1, 1].
  await staysAt(loaded, elsewhere(-2, 4, -1));
});

it('a move in a turned model is read back along the axes it was made in', async (t) => {
  const loaded = await loadAt(t, 0), { scene } = loaded;
  scene.setModelRotation(indexOf(loaded), Math.PI / 2, [0, 0, 0]);
  await move([[INSTANCED, [1, 0, 0]]]);
  await loaded.release();
  // Stored shapes stand in the unturned model, Z up: a quarter turn brought its -y axis to the drawn x axis.
  for await (const { instances } of loaded.tap.backing(loaded.model.id)!.reader.instancedShards()) {
    assert.deepEqual(instances[0].offset!.map((v) => Math.round(v * 1e6) / 1e6 + 0), [0, -1, 0]);
  }
});

it('a waiting move that is settled before an alignment reaches the stored copy once', async (t) => {
  const loaded = await loadAt(t, 0, turned), { model, scene } = loaded, [start] = drawn(scene);
  await act(async () => {
    queueExploded(7, loaded);
    useViewerStore.getState().setPendingMeshTranslations(new Map([[INSTANCED, [1, 2, 3]]]), { modelId: model.id, move: [-3, 1, 1] }, 'own');
    settleQueuedMoves(model.id);
    assert.deepEqual(drawn(scene), [plus(start, [1, 2, 3])], 'the lift still waits');
  });
  await staysAt(loaded, plus(start, [1, 9, 3]));
});

it('a model that is stored a second time keeps its alignment', async (t) => {
  const loaded = await loadAt(t, 0, turned), { model, tap } = loaded, [start] = drawn(loaded.scene);
  await move([[INSTANCED, [1, 2, 3]]]);
  await tap.seal();
  const first = tap.backing(model.id)!;
  // A part that arrives after the copy was closed starts a second one, which holds the first one's parts too.
  enqueueInstancedShards(model.id, [buildShardBytes(INSTANCED, START)], instancedShardSupplyToken(model.id));
  assert.ok(first.isLive && !first.isCurrent, 'setup: both copies are there');
  await drained();
  await staysAt(loaded, plus(start, [1, 2, 3]), 2);
  assert.notEqual(tap.backing(model.id)!.modelId, first.modelId, 'setup: read from the second copy');
});

it('two models with different alignments are each read back in their own', async (t) => {
  const loaded = await loadAt(t, 0, turned), { model, scene } = loaded, OTHER = 100 + INSTANCED;
  const other = { ...model, id: `${model.id}-b`, idOffset: 100, geometryResult: { ...model.geometryResult!, meshes: [triangle(101)] },
    instanceAlignment: { frame: { map: elsewhere }, oversized: new Set<number>() } } as FederatedModel;
  scene.addMeshData(other.geometryResult!.meshes[0]);
  await act(async () => useViewerStore.setState({ models: new Map([[model.id, model], [other.id, other]]) }));
  enqueueInstancedShards(other.id, [buildShardBytes(INSTANCED, START)], instancedShardSupplyToken(other.id));
  await drained();
  await move([[INSTANCED, [1, 2, 3]], [OTHER, [1, 2, 3]]]);
  // Both start at [1, 3, -2] in their own model, Y up.
  const places = [plus(turned(1, 3, -2), [1, 2, 3]), plus(elsewhere(1, 3, -2), [1, 2, 3])];
  const all = async () => [await found(loaded), await found(loaded, OTHER, other.id)];
  const each = places.map((place) => ({ exported: [place], drawing: [place] }));
  assert.deepEqual([drawn(scene), drawn(scene, OTHER)], places.map((place) => [place]), 'in the scene');
  assert.deepEqual(await all(), each, 'before the release');
  await loaded.release();
  assert.deepEqual(await all(), each, 'after the release');
  assert.deepEqual([await clicked(loaded), await clicked(loaded, OTHER, other.id)], places.map((place) => [place]), 'a click after the release');
});

it('a storey lift stays as high as it is shown when the alignment changes under it, and leaves nothing behind', async (t) => {
  const loaded = await loadAt(t, 0, turned), { model, scene } = loaded, place = elsewhere(1, 3, -2);
  await act(async () => queueExploded(8, loaded));
  const aligned = { ...model, instanceAlignment: { frame: { map: elsewhere }, oversized: new Set() } } as FederatedModel;
  await act(async () => { useViewerStore.setState({ models: new Map([[model.id, aligned]]) }); });
  syncInstanceFrames({ getScene: () => scene, setModelInstanceFrame: (index, frame) => scene.setModelInstanceFrame(index, frame) },
    useViewerStore.getState().models, modelIndices(useViewerStore.getState().models));
  assert.deepEqual(drawn(scene), [plus(place, [0, 8, 0])], 'while Exploded is on');
  await act(async () => queueExploded(0, loaded));
  await staysAt(loaded, place);
});

it('a move of an element that is partly released follows a turn made before it is drawn', async (t) => {
  const loaded = await loadAt(t, 0), { model, scene } = loaded, empty = { ...triangle(INSTANCED), positions: new Float32Array(0) };
  model.geometryResult!.meshes.push(empty);
  const quarter = { angle: Math.PI / 2, pivot: [0, 0, 0] as [number, number, number] };
  const renderer = { ...loaded.renderer, setModelInstanceFrame: () => false,
    setModelRotation: scene.setModelRotation.bind(scene) } as unknown as Renderer;
  setGlobalRendererRef({ current: renderer });
  await act(async () => {
    useViewerStore.setState({ modelPlacement: emptyPlacementState() });
    moveElementMesh(useViewerStore.getState(), model.id, INSTANCED, [1, 0, 0], 'own');
    useViewerStore.getState().setModelRotation([model.id], quarter);
    syncModelRotationsToRenderer(renderer, useViewerStore.getState(), modelIndices(useViewerStore.getState().models));
  });
  // [1, 3, -2] with the move is [2, 3, -2] in the model's axes, and a quarter turn takes x to -z.
  assert.deepEqual(drawn(scene), [[-2, 3, -2]]);
});

it('two far parts of a moved element are read back where the file has them, also where the map bends', async (t) => {
  // Bends far more than a map projection, so that the difference shows. The live scene shifts both parts alike.
  const bend = (x: number, y: number, z: number): Point => [x + 1e-6 * x * x, y, z];
  const loaded = await loadAt(t, 0, bend, [0, 0, 0]), { model, scene } = loaded;
  enqueueInstancedShards(model.id, [buildShardBytes(INSTANCED, [1000, 0, 0])], instancedShardSupplyToken(model.id));
  await drained();
  await move([[INSTANCED, [10, 0, 0]]]);
  assert.deepEqual(drawn(scene), [[10, 0, 0], [1011, 0, 0]], 'in the scene');
  await loaded.release();
  const places = [[10, 0, 0], [1011.02, 0, 0]]; // the file has them at 10 and 1010
  assert.deepEqual(await found(loaded), { exported: places, drawing: places }, 'after the release');
});

it('an ordinary and a repeated shape that are settled together both keep the move once the model is released', async (t) => {
  const loaded = await loadAt(t, 0), { model, scene } = loaded, [start] = drawn(scene);
  model.geometryResult!.meshes.push(triangle(INSTANCED));
  const both = async () => (await found(loaded)).exported.sort();
  await act(async () => {
    moveElementMesh(useViewerStore.getState(), model.id, INSTANCED, [1, 2, 3], 'own');
    settleQueuedMoves(model.id);
  });
  const places = [[1, 2, 3], plus(start, [1, 2, 3])].sort(); // the ordinary one starts at the origin
  assert.deepEqual(await both(), places, 'before the release');
  await assert.doesNotReject(loaded.release(), 'the stored copy still holds the repeated shape');
  assert.deepEqual(await both(), places, 'after the release');
});

it('a shape of an aligned model that is turned and then moved stands in one place before and after the release', async (t) => {
  const loaded = await loadAt(t, 0, turned), { scene } = loaded, [x, y, z] = turned(1, 3, -2);
  scene.setModelRotation(indexOf(loaded), Math.PI / 2, [0, 0, 0]);
  await move([[INSTANCED, [1, 0, 0]]]);
  const place = [z + 1, y, -x]; // the alignment, then a quarter turn, then the move as it shows
  assert.deepEqual(drawn(scene), [place], 'in the scene');
  await loaded.release();
  assert.deepEqual(await found(loaded), { exported: [place], drawing: [place] }, 'after the release');
});
