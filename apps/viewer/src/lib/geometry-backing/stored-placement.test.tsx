/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * #14895: which height stored shapes are read at after a switch of Exploded, that one read never mixes two states, and
 * that the scene and the stored copy agree about instances. Everything but the graphics device is the real one.
 */

import '@/test/setup-dom.js';
import 'fake-indexeddb/auto';
import assert from 'node:assert/strict';
import { afterEach, it } from 'node:test';
import v8 from 'node:v8';
import vm from 'node:vm';
import { act } from 'react';
import type { MeshData } from '@ifc-lite/geometry';
import { liveDrawingGeometry } from '@/lib/drawing/drawing-geometry-context';
import { buildClashCatalog } from '@/lib/clash/clash-catalog';
import { gatherReleasedElements } from '@/lib/clash/clash-released-shapes';
import { atOneStoreyHeight } from '@/lib/clash/one-storey-height';
import { bringToLevel, heldLift } from '@/lib/held-lift';
import { noteSceneGeometry } from '@/lib/released-mesh-provenance';
import { useViewerStore, type FederatedModel } from '@/store';
import { enqueueInstancedShards, hasPendingInstancedShards, instancedShardSupplyToken } from '@/store/instancedShardQueue';
import { buildShardBytes } from '@/test/instanced-shard-fixture';
import { FLAT, INSTANCED, at, cleanUp, exported, load, move, queueExploded, storeOf, triangle, unmount } from '@/test/moved-shapes-fixture';
import { ReadbackRaycastFeeder, type ReadbackRaycastHost } from './readback-raycast-feeder';
import { BackingDirectory, ChunkBuilder, meshFrameBounds } from './backing-directory';
import { prepareReleasedExport } from './export-readback';
import { placeArrivingShard, subscribeShapeMoves } from './moved-shapes';
import { releasedGeometryMetadata } from './released-geometry-metadata';
import { placedReleasedBatches } from './released-scene-replay-run';
import { MOVED_ATTEMPTS, ShapesMovedError } from './shapes-moved';
import { leaseStoreMeshes } from './store-mesh-readback';
import { currentLevel } from './stored-placement';

afterEach(cleanUp);
type Loaded = Awaited<ReturnType<typeof load>>;
/** Let the viewport work until `done`. */
async function until(done: () => boolean, inAct = true): Promise<void> {
  const wait = async () => { for (let i = 0; i < 200 && !done(); i++) await new Promise((resolve) => setTimeout(resolve, 10)); };
  await (inAct ? act(wait) : wait());
}
const explode = (y: number, loaded: Loaded) => act(async () => queueExploded(y, loaded));
const tap = (loaded: Loaded) => loaded.tap.backing(loaded.model.id)!;
const lowest = (positions: ArrayLike<number>) => Math.min(...Array.from(positions).filter((_, i) => i % 3 === 1));

/** The height a click on the ordinary mesh finds it at. The pointer meets it where it is drawn, at `drawn`. */
async function clicked(loaded: Loaded, drawn: number): Promise<number | string> {
  let fed: readonly MeshData[] | null = null;
  const box = { min: { x: 0, y: drawn, z: 0 }, max: { x: 1, y: drawn + 1, z: 0 } };
  const scene = { isGeometryDataReleased: () => true, getEntityBoundingBox: () => box, getInstancedEntityIds: () => [], getInstancedEntityBounds: () => null,
    placeAppearanceSource: (mesh: MeshData) => mesh, getModelRotation: () => null };
  const host = { pick: async () => ({ expressId: 60, modelIndex: 0, worldXYZ: { x: 0, y: drawn, z: 0 } }), getScene: () => scene,
    setReadbackRaycastMeshes: (meshes: readonly MeshData[] | null) => { fed = meshes; } } as unknown as ReadbackRaycastHost;
  const outcome = await new ReadbackRaycastFeeder(host, () => loaded.tap, () => loaded.model.id).prepare(0, 0);
  const found = (fed as readonly MeshData[] | null)?.find(({ expressId }) => expressId === FLAT);
  return found ? at(found)[1] : outcome;
}

/** The height of the ordinary mesh in a drawing. */
async function drawn(loaded: Loaded): Promise<number> {
  const geometry = await liveDrawingGeometry(loaded.model.geometryResult!.meshes, () => true);
  for await (const meshes of geometry.source(() => true, { instanced: false }).pass('geometry')) for (const mesh of meshes) if (mesh.expressId === FLAT) return at(mesh)[1];
  throw new Error('not drawn');
}

async function clashed(ref: number): Promise<number> {
  const { elements } = await gatherReleasedElements();
  return lowest(elements.find((element) => element.ref === ref)!.positions);
}

/** Upload the released meshes again, as a reload does. */
async function redraw(loaded: Loaded, y: number): Promise<number[]> {
  const heights: number[] = [];
  for await (const batch of placedReleasedBatches(loaded.model.geometryResult!.meshes, new Map(y ? [[FLAT, y], [60, y]] : []))) heights.push(...batch.map((mesh) => at(mesh)[1]));
  return heights;
}

/** `load`, with a second mesh far enough away to be in another chunk and hit by the pointer in `clicked`. */
async function loadWalls(t: Parameters<typeof load>[0]): Promise<Loaded> {
  const loaded = await load(t), hit = triangle(60);
  Object.assign(loaded.model, { ifcDataStore: await storeOf(FLAT), maxExpressId: 99 });
  hit.entityIds = new Uint32Array([60, 60, 61]); // holds no lift, so only the other one can move
  await act(async () => useViewerStore.setState({ models: new Map([[loaded.model.id, loaded.model]]) }));
  loaded.model.geometryResult!.meshes.push(hit);
  loaded.scene.addMeshData(hit);
  await act(async () => useViewerStore.setState((s) => ({ models: new Map(s.models) })));
  return loaded;
}

it('#14895 after a switch, exports, clashes and drawings read released shapes at the current height, and a click where they are drawn', async (t) => {
  const loaded = await loadWalls(t);
  await explode(7, loaded);
  await loaded.release();
  const heights = async (onScreen: number) => ({ exported: (await exported(loaded))[FLAT][1], drawing: await drawn(loaded), clash: await clashed(FLAT),
    box: releasedGeometryMetadata()!.bounds(loaded.model.id, FLAT)!.min[1], click: await clicked(loaded, onScreen) });
  const all = (y: number) => ({ exported: y, drawing: y, clash: y, box: y });
  assert.deepEqual(await heights(7), { ...all(7), click: 7 });
  await explode(0, loaded);
  assert.deepEqual(await heights(7), { ...all(0), click: 7 }, 'switched, not drawn again yet');
  assert.deepEqual(await redraw(loaded, 0), [0, 0]);
  assert.deepEqual(await heights(0), { ...all(0), click: 0 }, 'drawn again');
  await explode(3, loaded);
  assert.deepEqual(await heights(0), { ...all(3), click: 0 }, 'and released in Stacked');
});

it('#14895 a clash run during a waiting switch reads released and resident shapes at the new height', async (t) => {
  const loaded = await loadWalls(t);
  await loaded.release();
  await unmount();
  queueExploded(7, loaded);
  assert.equal(await clashed(FLAT), 7);
  const { refs, aabbs } = await buildClashCatalog();
  assert.equal(aabbs[refs.indexOf(FLAT) * 6 + 1], 7, 'and a run in the worker');
});

it('#14895 #14939 a switch while the graphics device is lost brings a released mesh and an unmoved repeated shape to one height', async (t) => {
  const loaded = await load(t), before = (await exported(loaded))[INSTANCED][1];
  await loaded.release();
  noteSceneGeometry(loaded.model.geometryResult!.meshes);
  const scene = await loaded.loseDevice(() => queueExploded(7, loaded));
  assert.equal(useViewerStore.getState().pendingMeshTranslations, null, 'setup: the move has arrived');
  assert.deepEqual(loaded.redrawn, [[FLAT, [0, 7, 0]]]);
  assert.equal(at(scene.getInstancedMeshDataPieces(INSTANCED)![0])[1] - before, 7);
  assert.deepEqual((await exported(loaded))[INSTANCED][1] - before, 7, 'and read back');
  assert.equal((await exported(loaded))[FLAT][1], 7);
});

it('#14895 a mesh in memory goes back to the height its waiting move starts from after a device loss, a released one to the new height', async (t) => {
  const loaded = await load(t), { model } = loaded, resident = triangle(FLAT);
  await loaded.release();
  model.geometryResult!.meshes.push(resident);
  await act(async () => useViewerStore.setState((s) => ({ models: new Map(s.models) })));
  await loaded.tap.seal();
  noteSceneGeometry(model.geometryResult!.meshes);
  await loaded.loseDevice(() => queueExploded(7, loaded));
  assert.deepEqual(loaded.redrawn, [[FLAT, [0, 0, 0]], [FLAT, [0, 7, 0]]]);
});

it('#14895 a cut finds released shapes at the height they were switched to', async (t) => {
  const loaded = await loadWalls(t), meshes = loaded.model.geometryResult!.meshes.slice(0, 1);
  await loaded.release();
  await explode(7, loaded);
  assert.deepEqual(await cut(loaded, meshes, 7.5), [7]);
});

/** The heights of the `wanted` meshes that a level cut at `y` finds. */
async function cut(loaded: Loaded, wanted: readonly MeshData[], y: number): Promise<number[]> {
  const lease = await leaseStoreMeshes(loaded.tap, [{ modelId: loaded.model.id, meshes: loaded.model.geometryResult!.meshes }], wanted, { slab: { normal: [0, 1, 0], min: y, max: y } });
  lease.release();
  return lease.meshes.map((mesh) => at(mesh)[1]);
}

for (const [stored, now] of [[0, 7], [7, 0]]) {
  it(`#14895 an element with a mesh of its own and one it shares with others is found after a switch from ${stored} to ${now}`, async (t) => {
    const loaded = await load(t), shared = triangle(FLAT), { meshes } = loaded.model.geometryResult!;
    Object.assign(loaded.model, { ifcDataStore: await storeOf(FLAT) });
    shared.entityIds = new Uint32Array([FLAT, FLAT, 61]); // stays where it is, as the scene cannot lift one element of it
    await act(async () => useViewerStore.setState({ models: new Map([[loaded.model.id, loaded.model]]) }));
    meshes.push(shared);
    loaded.scene.addMeshData(shared);
    await act(async () => useViewerStore.setState((s) => ({ models: new Map(s.models) })));
    await explode(stored, loaded);
    await loaded.release();
    assert.ok(tap(loaded).directory.chunksOf(FLAT).length === 2, 'setup: in two chunks');
    await explode(now, loaded);
    assert.deepEqual(await cut(loaded, meshes.slice(0, 1), now + 0.5), [now]);
    const { min, max } = releasedGeometryMetadata()!.bounds(loaded.model.id, FLAT)!;
    assert.deepEqual([min[1], max[1]], [0, now + 1], 'the box is exact');
  });
}

it('#14895 the boxes cover the meshes of an element that were stored at different lifts', () => {
  const directory = new BackingDirectory(), [low, high] = [triangle(FLAT), triangle(FLAT)];
  bringToLevel([high], new Map([[FLAT, 7]]));
  [low, high].forEach((mesh, index) => {
    const built = new ChunkBuilder(), bounds = meshFrameBounds(mesh);
    directory.noteMesh(mesh, index, bounds);
    built.add(mesh, 84, bounds);
    directory.sealChunk(index, built);
  });
  for (const y of [7, 0, 3]) {
    const level = new Map([[FLAT, y]]);
    assert.deepEqual(directory.chunksIntersecting([0, y + 0.4, 0], [1, y + 0.6, 0], level), [0, 1], `both at ${y}`);
    assert.deepEqual(directory.entityBounds(FLAT, level), { min: [0, y, 0], max: [1, y + 1, 0] });
  }
  assert.deepEqual(directory.entityBounds(FLAT), { min: [0, 0, 0], max: [1, 8, 0] }, 'as stored');
});

it('#14895 the lifts last asked for do not keep closed models', async () => {
  v8.setFlagsFromString('--expose-gc');
  const gc = vm.runInNewContext('gc') as () => void;
  const models = (() => {
    const store = {} as NonNullable<FederatedModel['ifcDataStore']>, open = new Map([['A', { id: 'A', ifcDataStore: store } as FederatedModel]]);
    useViewerStore.setState({ models: open, appliedEntityLevelOffsets: new Map([['A', { store, offsets: new Map([[FLAT, 7]]), geometryRefs: new Map() }]]) });
    assert.equal(currentLevel().get(FLAT), 7);
    assert.equal(currentLevel(), currentLevel());
    useViewerStore.setState({ models: new Map(), appliedEntityLevelOffsets: new Map() });
    return [new WeakRef<object>(open), new WeakRef<object>(store)];
  })();
  for (let i = 0; i < 10 && models.some((ref) => ref.deref()); i++) { await new Promise((resolve) => setTimeout(resolve, 0)); gc(); }
  assert.deepEqual(models.map((ref) => ref.deref()), [undefined, undefined]);
});

it('#14895 an arriving part looks up its own elements only, not every lifted one', (t) => {
  const none = () => {};
  t.after(subscribeShapeMoves({ rewritten: none, instancesMoved: none, instancesLifted: none, instancesRemoved: none, movesOf: () => new Map([[8, [0, 5, 0]]]) }));
  const level = new Map([[8, 7], [9, 7]]);
  for (const walk of ['entries', 'keys', 'values', 'forEach', Symbol.iterator] as const) Object.defineProperty(level, walk, { value: () => assert.fail('went through all lifts') });
  const instance = (entityId: number) => ({ entityId, transform: new Float32Array(16) });
  const placed = placeArrivingShard('A', { templates: [], instances: [instance(8), instance(9)] } as unknown as Parameters<typeof placeArrivingShard>[1], level);
  assert.deepEqual(placed.instances.map(({ transform, offset }) => [transform[11], offset]), [[0, [0, -0, 5]], [0, [0, 0, 7]]]);
});

it('#14895 a read that fails while it copies shapes to their height lets go of them', async (t) => {
  const loaded = await load(t);
  await loaded.release();
  await explode(7, loaded);
  const { reader } = tap(loaded), real = globalThis.Float32Array;
  (await reader.leaseEntity(FLAT, { height: 'drawn' })).release(); // decoded, and still at the stored height
  globalThis.Float32Array = class extends real { constructor(...args: never[]) { super(...args as []); throw new RangeError('Array buffer allocation failed'); } } as never;
  try { await assert.rejects(reader.leaseEntity(FLAT), /allocation failed/); } finally { globalThis.Float32Array = real; }
  reader.clear();
  assert.equal(reader.retainedBytes, 0);
});

it('#14895 a read of repeated shapes that is overtaken by a move ends, and an export starts again', async (t) => {
  const loaded = await load(t), second = INSTANCED + 1;
  enqueueInstancedShards(loaded.model.id, [buildShardBytes(second)], instancedShardSupplyToken(loaded.model.id));
  await until(() => !hasPendingInstancedShards());
  await loaded.release();
  assert.equal(tap(loaded).directory.shards.length, 2, 'setup: two parts');
  const both = (): Promise<void> => move([[INSTANCED, [0, 1, 0]], [second, [0, 1, 0]]]);
  const shards = tap(loaded).reader.instancedShards();
  await shards.next();
  await both();
  await assert.rejects(shards.next(), ShapesMovedError);

  const { reader } = tap(loaded), real = reader.instancedShards.bind(reader);
  let reads = 0, moves = 1;
  reader.instancedShards = async function* (options) {
    reads++;
    for await (const shard of real(options)) { yield shard; if (moves-- > 0) await both(); }
  };
  const found = await exported(loaded);
  assert.equal(found[second][1], found[INSTANCED][1], 'both from one state');
  assert.equal(found[INSTANCED][1], 2);
  assert.equal(reads, 2);
  reads = 0; moves = Infinity;
  await assert.rejects(exported(loaded), /moved during every attempt/);
  assert.equal(reads, MOVED_ATTEMPTS);
});

it('#14895 an export starts again when Exploded is switched on during one model and off during the next', async (t) => {
  const loaded = await load(t), { model, scene } = loaded, other = { ...model, id: `${model.id}-b`, idOffset: 100,
    geometryResult: { ...model.geometryResult!, meshes: [triangle(101)] } };
  scene.addMeshData(other.geometryResult.meshes[0]);
  await act(async () => useViewerStore.setState({ models: new Map([[model.id, model], [other.id, other]]) }));
  await loaded.release();
  const level = (y: number) => act(() => useViewerStore.setState({ appliedEntityLevelOffsets: new Map(y === 0 ? []
    : [[model.id, { store: model.ifcDataStore!, offsets: new Map([[FLAT, y], [101, y]]), geometryRefs: new Map() }]]) }));
  const steps = [7, 0];
  for (const { id } of [model, other]) {
    const { reader } = loaded.tap.backing(id)!, real = reader.leaseChunks.bind(reader);
    // Switched when the model has been read, so each model alone is read at one height.
    reader.leaseChunks = async (...args) => {
      const lease = await real(...args);
      return { ...lease, release: () => { lease.release(); const y = steps.shift(); if (y !== undefined) level(y); } };
    };
  }
  const { flat } = await prepareReleasedExport(useViewerStore.getState(), scene, [model.id, other.id]);
  assert.equal(steps.length, 0, 'setup: switched there and back');
  assert.deepEqual([...flat.values()].map((mesh) => at(mesh)[1]), [0, 0]);
});

it('#14895 an export and a clash run read released shapes five times at most when they never stand still', async (t) => {
  const loaded = await loadWalls(t);
  await loaded.release();
  const { reader } = tap(loaded), real = reader.leaseChunks.bind(reader);
  let reads = 0;
  reader.leaseChunks = async (...args) => {
    const lease = await real(...args);
    await explode(++reads % 2 ? 7 : 0, loaded);
    return lease;
  };
  await assert.rejects(exported(loaded), /moved during every attempt/);
  assert.equal(reads, 2 * MOVED_ATTEMPTS, 'two chunks each time');
  reads = 0;
  await assert.rejects(atOneStoreyHeight(new AbortController().signal, () => gatherReleasedElements()), { why: 'storeysKeptMoving' });
  assert.equal(reads, 2 * MOVED_ATTEMPTS, 'two chunks each time');
});

it('#14895 store meshes in several chunks are leased at one height', async (t) => {
  const loaded = await load(t), late = triangle(FLAT);
  loaded.model.geometryResult!.meshes.push(late);
  await act(async () => useViewerStore.setState((s) => ({ models: new Map(s.models) })));
  await loaded.release();
  const { reader, directory } = tap(loaded), real = reader.leaseChunks.bind(reader), meshes = loaded.model.geometryResult!.meshes;
  let switched = false;
  reader.leaseChunks = async (...args) => {
    const lease = await real(...args);
    if (!switched) { switched = true; await explode(7, loaded); }
    return lease;
  };
  const lease = await leaseStoreMeshes(loaded.tap, [{ modelId: loaded.model.id, meshes }], meshes);
  assert.equal(directory.meshCount, 2);
  assert.deepEqual(lease.meshes.map((mesh) => at(mesh)[1]), [7, 7]);
  lease.release();
});

it('#14895 a drawing whose shapes are switched between two passes is refused', async (t) => {
  const loaded = await loadWalls(t);
  await loaded.release();
  const geometry = await liveDrawingGeometry(loaded.model.geometryResult!.meshes, () => true), source = geometry.source(() => true, { instanced: false });
  const pass = async () => { for await (const _ of source.pass('geometry')); };
  await pass();
  await explode(7, loaded);
  await assert.rejects(pass(), ShapesMovedError);
});

it('#14895 a centimetre at national-grid coordinates is read back', async (t) => {
  const loaded = await load(t, 0, [1_000_000, 0, 0]), before = (await exported(loaded))[INSTANCED];
  await move([[INSTANCED, [0.01, 0, 0]]]);
  const shown = (await exported(loaded))[INSTANCED];
  assert.ok(Math.abs(shown[0] - before[0] - 0.01) < 1e-6, `setup: moved in the scene to ${shown[0]}`);
  await loaded.release();
  assert.deepEqual((await exported(loaded))[INSTANCED], shown);
});

it('#14895 a later part of a repeated shape that was moved joins it, in the scene and in the stored copy', async (t) => {
  const loaded = await load(t), { scene, model } = loaded;
  await move([[INSTANCED, [1, 2, 3]]]);
  enqueueInstancedShards(model.id, [buildShardBytes(INSTANCED)], instancedShardSupplyToken(model.id));
  await until(() => !hasPendingInstancedShards());
  const places = scene.getInstancedMeshDataPieces(INSTANCED)!.map(at);
  assert.equal(places.length, 2, 'setup: two parts');
  assert.deepEqual(places[1], places[0]);
  await loaded.release();
  const shards: number[][] = [];
  for await (const { instances } of tap(loaded).reader.instancedShards()) for (const { offset } of instances) shards.push([...offset!]);
  assert.deepEqual(shards, [[1, -3, 2], [1, -3, 2]]);
});

it('#14895 a drag asks only the models that hold the element for their meshes', async (t) => {
  const loaded = await load(t), { model } = loaded, far = triangle(101);
  let asked = 0;
  useViewerStore.setState({ editEnabled: true });
  t.after(() => useViewerStore.setState({ editEnabled: false }));
  Object.assign(model, { ifcDataStore: await storeOf(FLAT) });
  await act(async () => useViewerStore.setState({ models: new Map([[model.id, model], ['other', { ...model, id: 'other', idOffset: 100,
    geometryResult: { ...model.geometryResult!, meshes: [far] } }]]) }));
  await loaded.tap.seal();
  Object.defineProperty(far, 'compact', { get: () => { asked++; return undefined; } });
  const drag = () => act(async () => {
    const result = useViewerStore.getState().translateEntity(model.id, FLAT, [0.1, 0, 0]);
    assert.ok(result.ok, `setup: dragged, ${JSON.stringify(result)}`);
    await until(() => !useViewerStore.getState().pendingMeshTranslations, false); // an edit reaches the viewport a little later
  });
  await drag();
  await drag();
  assert.ok(Math.abs(loaded.mesh.positions[0] - 0.2) < 1e-6, 'setup: the scene moved it');
  assert.equal(asked, 0);
  await loaded.tap.seal();
  assert.ok(Math.abs((await readFlat(loaded)).positions[0] - 0.2) < 1e-6, 'the moved mesh was stored again');
});
async function readFlat(loaded: Loaded): Promise<MeshData> {
  const lease = await tap(loaded).reader.leaseEntity(FLAT);
  lease.release();
  return lease.meshes[0];
}

it('#14895 what is read back knows its lift', async (t) => {
  const loaded = await load(t);
  await explode(7, loaded);
  await loaded.release();
  const { reader } = tap(loaded);
  assert.equal(heldLift(await readFlat(loaded)), 7);
  const asStored = reader.retainedBytes;
  await explode(0, loaded);
  const mesh = await readFlat(loaded);
  assert.equal(reader.retainedBytes, asStored + mesh.positions.byteLength, 'the copy at another height counts towards the memory limit');
  bringToLevel([mesh], new Map([[FLAT, 3]]));
  assert.equal(at(mesh)[1], 3);
});
