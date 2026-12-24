/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * #14887: with `?perf.gpuOnly`, the viewer releases the shapes of a loaded model from memory. A worker run reads them late, and
 * an emptied mesh looks like one without triangles. The run must find what an undisturbed one finds, or say why not.
 */

import 'fake-indexeddb/auto';
import assert from 'node:assert/strict';
import { afterEach, it, type TestContext } from 'node:test';
import type { StoreApi } from 'zustand';
import type { ClashRule } from '@ifc-lite/clash';
import { decodeInstancedShard } from '@ifc-lite/geometry';
import type { Renderer } from '@ifc-lite/renderer';
import { createBimContext } from '@ifc-lite/sdk';
import { Scene } from '../../../../../packages/renderer/src/scene.js';
import { setGlobalRendererRef } from '@/hooks/useBCF';
import { GeometryUnavailableError } from '@/lib/geometry-backing/geometry-readback';
import { geometryBackingCommand } from '@/lib/geometry-backing/backing-debug-hook';
import type { TapState } from '@/lib/geometry-backing/store-backing-tap';
import { ModelShapesUnreadableError } from '@/lib/geometry-backing/stored-flat-meshes';
import { releaseCpuMeshBuffers } from '@/lib/geometry-cpu-release';
import { notifyReleasedGeometryMetadataChanged } from '@/lib/geometry-backing/released-geometry-metadata';
import { modelIndices } from '@/lib/model-placement/model-indices';
import { dispatchMainViewerTool } from '@/lib/agent-tools/main-viewer-dispatch';
import { createMainViewerToolHost } from '@/lib/agent-tools/main-viewer-host';
import { LocalBackend } from '@/sdk/local-backend';
import { useViewerStore } from '@/store';
import { drainInstancedShards, enqueueInstancedShards, instancedShardSupplyToken } from '@/store/instancedShardQueue';
import { seedCoincidentWalls } from '@/test/clash-run-fixture';
import { clashWorkerWasmBuilt, installClashWorker } from '@/test/clash-worker-fixture';
import { buildShardBytes } from '@/test/instanced-shard-fixture';
import { buildClashCatalog } from './clash-catalog';
import { createClashDetection } from './clash-native-detection';
import { runDuplicatesWithWorkers } from './clash-duplicates-worker';
import { gatherReleasedElements, refuseReleasedShapes } from './clash-released-shapes';
import { ClashRunInterruptedError } from './one-storey-height';
import { runClashWithWorkers } from './clash-worker-runner';

const store = useViewerStore as unknown as StoreApi<TapState>;
const RULE: ClashRule = { id: 'all', name: 'All elements', a: '*', mode: 'hard' };
const release = (...ids: string[]) => { for (const id of ids) releaseCpuMeshBuffers(useViewerStore.getState().models.get(id)!.geometryResult!.meshes); };

let backed = false;
let restoreWorker = () => {};
afterEach(async () => {
  restoreWorker();
  restoreWorker = () => {};
  if (backed) await geometryBackingCommand(store, undefined, { action: 'stop' });
  backed = false;
  setGlobalRendererRef({ current: null });
  useViewerStore.setState({ models: new Map() });
});

/** Keep a stored copy of every loaded shape, as the viewer does before it releases them. */
async function back(t: TestContext, supply = () => {}): Promise<string> {
  backed = true;
  const name = `clash-released-${process.pid}-${t.name}`;
  await geometryBackingCommand(store, undefined, { action: 'start', options: { database: { name, locks: null } } as never });
  supply();
  const rows = await geometryBackingCommand(store, undefined, { action: 'seal' });
  assert.ok(rows.every((row) => 'complete' in row && row.complete), 'setup: every model is stored');
  return name;
}

const found = (clashes: readonly { id: string; status: string; severity: string; distance: number }[]) =>
  clashes.map(({ id, status, severity, distance }) => ({ id, status, severity, distance }));
const RUNS = [
  { what: 'a clash run', late: 'broadSetCatalog', detect: async () => found((await runClashWithWorkers({ rulesOrBuild: [RULE], tolerance: 0.001 }))!.result.clashes) },
  { what: 'a duplicate scan', late: 'dupSweep', detect: async () => {
    const out = await runDuplicatesWithWorkers({ positionTolerance: 0.01 });
    return typeof out === 'string' ? out : found(out.result.clashes);
  } },
] as const;

/** Release the shapes of `ids` once: while the elements are collected, or when the worker already has their boxes. */
function releaseDuring(t: TestContext, when: 'collecting' | 'later', late: string, ids: string[]) {
  const seen = { released: 0, requests: 0 };
  const once = () => { if (!seen.released++) release(...ids); };
  restoreWorker();
  restoreWorker = installClashWorker((type) => { if (type === late) { seen.requests++; if (when === 'later') once(); } });
  if (when === 'collecting') {
    const { entities } = useViewerStore.getState().models.get('A')!.ifcDataStore!;
    const getName = entities.getName.bind(entities);
    t.mock.method(entities, 'getName', (id: number) => { once(); return getName(id); });
  }
  return seen;
}

for (const { what, late, detect } of RUNS) {
  for (const when of ['collecting', 'later'] as const) {
    for (const [models, ids] of [[1, ['A']], [2, ['A', 'B']], [2, ['B']]] as const) {
      const which = `${ids.join(' and ')} of ${models}`;
      it(`#14887 ${what} reads again when shapes are released ${when === 'later' ? 'after' : 'while'} they are collected: ${which}`, async (t) => {
        if (!clashWorkerWasmBuilt()) return t.skip('wasm bundle not built');
        await seedCoincidentWalls(models, 4);
        await back(t);
        restoreWorker = installClashWorker(() => {});
        const undisturbed = await detect();
        assert.equal(undisturbed.length, 6, 'setup: four walls in one place');
        const seen = releaseDuring(t, when, late, [...ids]);
        assert.deepEqual(await detect(), undisturbed);
        assert.ok(seen.released > 0, 'setup: the shapes were released during the run');
        assert.equal(seen.requests, when === 'later' ? 2 : 1, 'read again once');
      });
    }
  }
}

for (const { what, detect } of RUNS) {
  it(`#14887 ${what} reads again when the release installs a new models Map while elements are collected`, async (t) => {
    if (!clashWorkerWasmBuilt()) return t.skip('wasm bundle not built');
    await seedCoincidentWalls(1, 4);
    const { boundedGeometryMode, geometryResult, models } = useViewerStore.getState();
    t.after(() => useViewerStore.setState({ boundedGeometryMode, geometryResult }));
    useViewerStore.setState({ boundedGeometryMode: true, geometryResult: models.get('A')!.geometryResult });
    await back(t);
    restoreWorker = installClashWorker(() => {});
    const undisturbed = await detect();
    const { entities } = models.get('A')!.ifcDataStore!, getName = entities.getName.bind(entities);
    let released = false;
    t.mock.method(entities, 'getName', (id: number) => {
      if (!released) { released = true; useViewerStore.getState().releaseGeometryMemory(); }
      return getName(id);
    });
    assert.deepEqual(await detect(), undisturbed);
    assert.notEqual(useViewerStore.getState().models, models, 'setup: a new models Map');
  });
}

it('#14887 a clash run does not read again for an element edited after it started', async (t) => {
  if (!clashWorkerWasmBuilt()) return t.skip('wasm bundle not built');
  await seedCoincidentWalls(1, 4);
  await back(t);
  const { mutationVersion } = useViewerStore.getState();
  t.after(() => useViewerStore.setState({ mutationVersion }));
  restoreWorker = installClashWorker((type) => {
    if (type !== 'broadSetCatalog') return;
    useViewerStore.setState({ mutationVersion: mutationVersion + 1 });
    release('A');
  });
  await assert.rejects(RUNS[0].detect(), (err) => err instanceof ClashRunInterruptedError && err.why === 'modelsChanged');
});

it('#14887 a clash run names the model whose released shapes cannot be read again', async (t) => {
  if (!clashWorkerWasmBuilt()) return t.skip('wasm bundle not built');
  await seedCoincidentWalls(2, 4);
  const seen = releaseDuring(t, 'later', 'broadSetCatalog', ['B']);
  await assert.rejects(RUNS[0].detect(), (err) => err instanceof ModelShapesUnreadableError && /“B\.ifc” could not be read/.test(err.message));
  assert.equal(seen.requests, 1, 'no second result');
});

it('#14887 a duplicate scan says that it is incomplete when released shapes cannot be read again', async (t) => {
  await seedCoincidentWalls(2, 4);
  releaseDuring(t, 'later', 'dupSweep', ['B']);
  assert.equal(await RUNS[1].detect(), 'incomplete');
});

it('#14887 a release that empties the instances while they are collected ends the collection', async () => {
  await seedCoincidentWalls(1, 2);
  let released = false;
  const entityMap = new Map([[1, []], [2, []]]);
  const entries = entityMap.entries.bind(entityMap);
  // The scene empties its lists in place, so a walk that is under way just ends early.
  Object.defineProperty(entityMap, Symbol.iterator, { value: function* () { for (const entry of entries()) { yield entry; released = true; return; } } });
  const scene = { isGeometryDataReleased: () => released, getInstancedClashSnapshot: () => ({ templates: [], entityMap, isSuppressed: () => false }), getInstancedModelIndices: () => [0] };
  setGlobalRendererRef({ current: { getScene: () => scene } as unknown as Renderer });
  await assert.rejects(buildClashCatalog(), { name: 'ClashShapesReleasedError' });
});

const place = () => useViewerStore.setState(({ modelPlacement }) => ({ modelPlacement: { ...modelPlacement, revision: modelPlacement.revision + 1 } }));
const MODELS_CHANGED = (err: unknown) => err instanceof ClashRunInterruptedError && err.why === 'modelsChanged';

for (const { what, late, detect } of RUNS) {
  it(`#14887 ${what} says that the models changed when one is moved while the elements are collected`, async (t) => {
    if (!clashWorkerWasmBuilt()) return t.skip('wasm bundle not built');
    await seedCoincidentWalls(1, 4);
    restoreWorker = installClashWorker(() => {});
    const { entities } = useViewerStore.getState().models.get('A')!.ifcDataStore!, getName = entities.getName.bind(entities);
    t.mock.method(entities, 'getName', (id: number) => { place(); return getName(id); });
    await assert.rejects(detect(), MODELS_CHANGED);
  });

  it(`#14887 ${what} says that the models changed when one is moved while the shapes are read back`, async (t) => {
    if (!clashWorkerWasmBuilt()) return t.skip('wasm bundle not built');
    await seedCoincidentWalls(1, 4);
    await back(t);
    const read = IDBObjectStore.prototype.get;
    let released = false, moves = 0;
    t.mock.method(IDBObjectStore.prototype, 'get', function (this: IDBObjectStore, key: IDBValidKey) {
      if (released && !moves++) place();
      return read.call(this, key);
    });
    restoreWorker = installClashWorker((type) => { if (type === late && !released) { released = true; release('A'); } });
    await assert.rejects(detect(), MODELS_CHANGED);
    assert.ok(moves > 0, 'setup: moved while the stored copy was read');
  });

  it(`#14887 ${what} gives up when shapes are released during every read`, async (t) => {
    if (!clashWorkerWasmBuilt()) return t.skip('wasm bundle not built');
    await seedCoincidentWalls(1, 8);
    await back(t);
    const { meshes } = useViewerStore.getState().models.get('A')!.geometryResult!;
    let reads = 0;
    restoreWorker = installClashWorker((type) => { if (type === late) releaseCpuMeshBuffers([meshes[reads++]]); });
    if (late === 'dupSweep') assert.equal(await detect(), 'incomplete');
    else await assert.rejects(detect(), (err) => err instanceof ModelShapesUnreadableError && /“A\.ifc”/.test(err.message));
    assert.equal(reads, 5);
  });

  it(`#14887 ${what} reads once when only the stored copy is finished meanwhile`, async (t) => {
    if (!clashWorkerWasmBuilt()) return t.skip('wasm bundle not built');
    await seedCoincidentWalls(1, 4);
    let reads = 0;
    restoreWorker = installClashWorker((type) => { if (type === late) { reads++; notifyReleasedGeometryMetadataChanged(); } });
    assert.equal((await detect()).length, 6);
    assert.equal(reads, 1);
  });
}

it('#14887 a clash run names the model that could not be read, not another released one', async (t) => {
  if (!clashWorkerWasmBuilt()) return t.skip('wasm bundle not built');
  await seedCoincidentWalls(2, 4);
  const { models } = useViewerStore.getState();
  useViewerStore.setState({ models: new Map([['A', models.get('A')!]]) });
  await back(t);
  useViewerStore.setState({ models }); // B's stored copy is not finished
  releaseDuring(t, 'later', 'broadSetCatalog', ['A', 'B']);
  await assert.rejects(RUNS[0].detect(), (err) => err instanceof ModelShapesUnreadableError && /“B\.ifc”/.test(err.message));
});

it('#14887 a clash run names the model of which a part is missing in the stored copy', async (t) => {
  if (!clashWorkerWasmBuilt()) return t.skip('wasm bundle not built');
  await seedCoincidentWalls(1, 4);
  await back(t);
  const read = IDBObjectStore.prototype.get;
  t.mock.method(IDBObjectStore.prototype, 'get', function (this: IDBObjectStore, key: IDBValidKey) { return read.call(this, this.name === 'chunks' ? ['gone'] : key); });
  releaseDuring(t, 'later', 'broadSetCatalog', ['A']);
  await assert.rejects(RUNS[0].detect(), (err) => err instanceof ModelShapesUnreadableError && /“A\.ifc”/.test(err.message));
});

// The scene's shapes are uploaded for real, to a device that keeps nothing.
Object.assign(globalThis, {
  GPUBufferUsage: { MAP_READ: 1, MAP_WRITE: 2, COPY_SRC: 4, COPY_DST: 8, INDEX: 16, VERTEX: 32, UNIFORM: 64, STORAGE: 128, INDIRECT: 256, QUERY_RESOLVE: 512 },
});
const device = {
  limits: { maxBufferSize: 1 << 28, maxStorageBufferBindingSize: 1 << 28 },
  createBuffer: ({ size }: GPUBufferDescriptor) => ({ size, getMappedRange: () => new ArrayBuffer(size), unmap() {}, destroy() {} }),
  createBindGroup: () => ({}), queue: { submit() {}, writeBuffer() {} },
} as unknown as GPUDevice;

/** Model B becomes two repeated triangles in one place that cut through the walls of A. `id`: its own, as the store never uses one twice. */
function repeatedShapesInB(id: string): { scene: Scene; shards: ArrayBuffer[] } {
  const seeded = useViewerStore.getState().models, b = seeded.get('B')!;
  const models = new Map([['A', seeded.get('A')!], [id, { ...b, id, geometryResult: { ...b.geometryResult!, meshes: [], totalTriangles: 0, totalVertices: 0 } }]]);
  useViewerStore.setState({ models });
  const shard = (entity: number) => {
    const bytes = buildShardBytes(entity), transform = new Float32Array(bytes, 32 + 48 + 8 + 16, 16); // by rows, Z-up
    transform.set([1, 0, 0, 0.2, 0, 1, 0, -0.5, 0.5, 0.5, 1, 0.3]); // tilted, so that it has a height
    return bytes;
  };
  const scene = new Scene();
  for (const entity of [101, 102]) scene.addInstancedShard(device, decodeInstancedShard(shard(entity)), modelIndices(models).get(id)!);
  setGlobalRendererRef({ current: { getScene: () => scene } as unknown as Renderer });
  return { scene, shards: [shard(1), shard(2)] }; // the stored copy takes the model's own ids
}

/** While the stored copy of A is read, release what is still in memory of B. */
function releaseWhileReading(t: TestContext, releaseB: () => void) {
  const read = IDBObjectStore.prototype.get;
  let releases = 0;
  t.mock.method(IDBObjectStore.prototype, 'get', function (this: IDBObjectStore, key: IDBValidKey) {
    if (!releases++) releaseB();
    return read.call(this, key);
  });
  return () => releases;
}

for (const [{ what, detect }, pairs] of [[RUNS[0], 6], [RUNS[1], 2]] as const) {
  it(`#14887 ${what} reads again when the repeated shapes of B are released while A is read back`, async (t) => {
    if (!clashWorkerWasmBuilt()) return t.skip('wasm bundle not built');
    await seedCoincidentWalls(2, 4);
    const b = `B of ${what}`;
    const { scene, shards } = repeatedShapesInB(b);
    await back(t, () => {
      enqueueInstancedShards(b, shards, instancedShardSupplyToken(b));
      drainInstancedShards((parts, settle) => { for (const part of parts) settle(part, 'uploaded'); });
    });
    restoreWorker = installClashWorker(() => {});
    release('A');
    const releases = releaseWhileReading(t, () => scene.releaseGeometryData());
    const disturbed = await detect();
    assert.ok(releases() > 0 && scene.isGeometryDataReleased(), 'setup: B was released while A was read');
    assert.deepEqual(disturbed, await detect(), 'the same as when both were released before');
    assert.equal(disturbed.length, pairs, 'also with and between the triangles of B');
  });
}

it('#14887 a clash run names B when its shapes are released while A is read back, and B has no stored copy', async (t) => {
  if (!clashWorkerWasmBuilt()) return t.skip('wasm bundle not built');
  await seedCoincidentWalls(2, 4);
  const { models } = useViewerStore.getState();
  useViewerStore.setState({ models: new Map([['A', models.get('A')!]]) });
  await back(t);
  useViewerStore.setState({ models });
  restoreWorker = installClashWorker(() => {});
  release('A');
  releaseWhileReading(t, () => release('B'));
  await assert.rejects(RUNS[0].detect(), (err) => err instanceof ModelShapesUnreadableError && /“B\.ifc”/.test(err.message));
});

it('#14887 a clash run says that the models changed when one loses its shapes and another gets some meanwhile', async (t) => {
  if (!clashWorkerWasmBuilt()) return t.skip('wasm bundle not built');
  await seedCoincidentWalls(2, 4);
  await back(t);
  const { models } = useViewerStore.getState(), a = models.get('A')!, b = models.get('B')!;
  const empty = { ...b, id: 'C', name: 'C.ifc', idOffset: 200, geometryResult: null };
  useViewerStore.setState({ models: new Map([['A', a], ['B', b], ['C', empty]]) });
  let changed = false;
  restoreWorker = installClashWorker((type) => {
    if (type !== 'broadSetCatalog' || changed) return;
    changed = true;
    const { geometryResult } = b;
    b.geometryResult = null;
    empty.geometryResult = geometryResult as never;
    release('A');
  });
  await assert.rejects(RUNS[0].detect(), (err) => err instanceof ClashRunInterruptedError && err.why === 'modelsChanged');
});

/** The panel's engine without workers: what it finds, or what it says instead. */
async function withoutWorkers(what: 'run' | 'duplicates') {
  useViewerStore.setState({ clashResult: null, clashError: null, clashErrorKind: null });
  const detection = createClashDetection({ runEpochRef: { current: 0 }, runAbortRef: { current: null }, discardSolidPresentation: () => {} });
  await (what === 'run' ? detection.run([RULE]) : detection.runDuplicates());
  const { clashResult, clashError, clashErrorKind } = useViewerStore.getState();
  return clashError ?? clashErrorKind ?? found(clashResult!.clashes);
}
for (const what of ['run', 'duplicates'] as const) {
  it(`#14902 without workers, a clash ${what} finds the same when B is released while A is read back`, async (t) => {
    await seedCoincidentWalls(2, 4);
    await back(t);
    const undisturbed = await withoutWorkers(what);
    assert.equal(undisturbed.length, 6, 'setup: four walls in one place');
    release('A');
    const releases = releaseWhileReading(t, () => release('B'));
    assert.deepEqual(await withoutWorkers(what), undisturbed);
    assert.ok(releases() > 0, 'setup: B was released while A was read');
  });

  it(`#14902 without workers, a clash ${what} names the released model when it has no stored copy`, async () => {
    await seedCoincidentWalls(2, 4);
    release('B');
    assert.match(String(await withoutWorkers(what)), /“B\.ifc”/);
    assert.equal(useViewerStore.getState().clashErrorKind, 'unavailable');
    assert.equal(useViewerStore.getState().clashResult, null);
  });
}

it('#14902 without workers, a run names B when its repeated shapes are released while the elements are collected', async () => {
  await seedCoincidentWalls(2, 4);
  const { scene } = repeatedShapesInB('B of a run that started with everything in memory');
  const { elements } = await gatherReleasedElements();
  assert.equal(new Set(elements.map(({ model }) => model)).size, 2, 'setup: both models have elements');
  const collected = gatherReleasedElements(); // runs until it waits for the stored meshes of A
  scene.releaseGeometryData();
  assert.ok(scene.isGeometryDataReleased(), 'setup: the repeated shapes are released');
  await assert.rejects(collected, (err) => err instanceof ModelShapesUnreadableError && /“B\.ifc”/.test(err.message));
});

it('#14902 an error that names no model is passed on unchanged', async () => {
  await seedCoincidentWalls(2, 4);
  release('A');
  const cause = new GeometryUnavailableError('Shapes made on the graphics card are still loading');
  assert.throws(() => refuseReleasedShapes(cause), (err) => err === cause);
});

for (const what of ['run', 'duplicates'] as const) {
  for (const [how, move] of Object.entries({ moved: place, 'moved and put back': () => { place(); place(); } })) {
    it(`#14850 without workers, a clash ${what} says that the models changed when one is ${how} while the shapes are read back`, async (t) => {
      await seedCoincidentWalls(2, 4);
      await back(t);
      release('A');
      const moves = releaseWhileReading(t, move);
      assert.match(String(await withoutWorkers(what)), /models changed during the run/);
      assert.ok(moves() > 0, 'setup: moved while the stored copy was read');
      assert.equal(useViewerStore.getState().clashResult, null);
    });
  }
}

it('#14850 clash.analyze says that the placement changed when its model is moved while the shapes are read back', async (t) => {
  await seedCoincidentWalls(1, 2);
  await back(t);
  release('A');
  const host = createMainViewerToolHost(useViewerStore, createBimContext({ backend: new LocalBackend(useViewerStore) }));
  const rules = [{ id: 'walls', name: 'Walls', a: 'IfcWall', b: 'IfcWall', mode: 'hard', tolerance: 0, clearance: 0 }];
  const analyze = () => dispatchMainViewerTool(host, 'viewer_operation_inspect', { operation_id: 'clash.analyze', model_id: 'A', input: { rules } }, { canEdit: () => false });
  const moves = releaseWhileReading(t, place);
  const out = await analyze(); // first: a later analysis finds the shapes decoded already and reads nothing
  assert.ok(moves() > 0, 'setup: moved while the stored copy was read');
  assert.equal(out.isError, true);
  assert.match(out.text, /placement changed during clash analysis/);
  const undisturbed = await analyze();
  assert.equal(undisturbed.isError, false, undisturbed.text);
});
