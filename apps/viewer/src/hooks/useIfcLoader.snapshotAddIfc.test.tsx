/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * An IFC file added while a stored (OPFS) model is still being reopened. The stored scene is drawn with
 * raw express ids, so it has to take its id range first, even when the added file is parsed and meshed
 * before the reopen ends. The added file runs through the real loader and engine; only the reopen handler
 * is a stand-in, because that is where the gap between drawing and registering is.
 */
import * as harness from '@/test/blank-ifc-loader-harness.js';
import { it, mock, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { act } from 'react';
import { IfcCreator } from '@ifc-lite/create';
import { GeometryProcessor, type MeshData } from '@ifc-lite/geometry';
import { resolveEntityRef, useViewerStore } from '@/store';
import { registerOpfsFastReopen, type OpfsFastReopenHandler } from './opfsReopenBridge.js';

const state = () => useViewerStore.getState();
const box = { min: { x: 0, y: 0, z: 0 }, max: { x: 1, y: 1, z: 1 } };
const coordinateInfo = { originShift: box.min, originalBounds: box, shiftedBounds: box, hasLargeCoordinates: false };
const storedOffset = { x: 2_600_000, y: 1_200_000, z: 400 };
const storedInfo = { ...coordinateInfo, wasmRtcOffset: storedOffset, wasmRtcFrame: { ...storedOffset, needsShift: true } };

/** One wall, over the 4 KiB a stored copy needs. The same bytes under two names, so both models use the same local ids. */
const creator = new IfcCreator({ Name: 'One wall' });
const wallId = creator.addIfcWall(creator.addIfcBuildingStorey({ Name: 'Level 1', Elevation: 0 }), { Start: [0, 0, 0], End: [3, 0, 0], Thickness: 0.2, Height: 3 });
const step = creator.toIfc().content + '\n'.repeat(4096);
const ifc = (name: string) => new File([step], name);

/** The same wall far from the origin: the engine moves it, unlike the wall above. */
const far = () => {
  const site = new IfcCreator({ Name: 'Far wall' });
  site.addIfcWall(site.addIfcBuildingStorey({ Name: 'Level 1', Elevation: 0 }), { Start: [500_000, 300_000, 0], End: [500_003, 300_000, 0], Thickness: 0.2, Height: 3 });
  return new File([site.toIfc().content + '\n'.repeat(4096)], 'far.ifc');
};

/** Offer the loader a stored copy. A reopen needs `Worker` to exist; the engine must then not find one, or it would wait for it. */
function storeSnapshot(t: TestContext, handler: OpfsFastReopenHandler): void {
  const saved = [[navigator, 'storage'], [globalThis, 'Worker']].map(([target, key]) => ({ target: target as object, key: key as string, before: Object.getOwnPropertyDescriptor(target, key as string) }));
  const restore = () => { for (const { target, key, before } of saved) if (before) Object.defineProperty(target, key, before); else Reflect.deleteProperty(target, key); };
  Object.defineProperty(navigator, 'storage', { configurable: true, value: { getDirectory() {} } });
  Object.defineProperty(globalThis, 'Worker', { configurable: true, writable: true, value: class { postMessage(): void {} terminate(): void {} } });
  registerOpfsFastReopen((params) => { restore(); return handler(params); });
  t.after(() => { registerOpfsFastReopen(null); restore(); });
}

/** The shared offset of every file the engine is given, in order. */
function recordOffsets(): unknown[] {
  const offsets: unknown[] = [], { processAdaptive } = GeometryProcessor.prototype;
  mock.method(GeometryProcessor.prototype, 'processAdaptive', function (this: GeometryProcessor, ...args: Parameters<typeof processAdaptive>) {
    offsets.push(args[1]?.sharedRtcOffset);
    return processAdaptive.apply(this, args);
  });
  return offsets;
}

const until = async (done: () => boolean, turns: number) => { for (let turn = 0; turn < turns && !done(); turn++) await new Promise((next) => setTimeout(next, 5)); return done(); };

for (const outcome of ['served', 'miss'] as const) {
  for (const from of ['the same component', 'another component'] as const) {
    it(`an IFC file added from ${from} during a reopen takes its ids after the reopened model (${outcome})`, { skip: harness.skip }, async (t) => {
      let adding: Promise<void> | undefined, early = false, loading = false;
      const offsets = recordOffsets();
      storeSnapshot(t, async ({ beginLoad, finalizeModel, setGeometryResult }) => {
        beginLoad(true);
        const loader = from === 'the same component' ? harness.hook : harness.secondHook;
        adding = loader!.loadFile(ifc('added.ifc'), { kind: 'federated', modelId: 'added' });
        // An add cannot mesh before it knows the frame of the model drawn first, which a reopen has with its registration.
        await until(() => offsets.length > 0 || state().models.has('added') || !state().loading, 60);
        early = offsets.length > 0 || state().models.has('added');
        loading = state().loading;
        if (outcome === 'miss') return 'miss';
        const mesh: MeshData = { expressId: wallId, color: [1, 1, 1, 1], positions: new Float32Array(9), normals: new Float32Array(9), indices: new Uint32Array([0, 1, 2]) };
        const geometry = { meshes: [mesh], totalVertices: 3, totalTriangles: 1, coordinateInfo: storedInfo };
        setGeometryResult(geometry);
        await finalizeModel(null, geometry, 'IFC4', { loadState: 'complete', cacheState: 'hit', loadPath: 'cache', maxExpressId: wallId, publishWith: (publish) => publish() });
        return 'served';
      });
      await act(async () => {
        await harness.hook!.loadFile(ifc('stored.ifc'), { kind: 'primary', modelId: 'stored' });
        await adding;
      });
      assert.equal(early, false, 'nothing is meshed or registered before the reopened model');
      assert.deepEqual(offsets, outcome === 'served' ? [storedOffset] : [undefined, undefined], 'the added file is meshed in the frame of the model that is shown');
      assert.equal(loading, true, 'the viewer counts as loading while the added file waits');
      const { models } = state();
      assert.deepEqual([...models.keys()], ['stored', 'added']);
      assert.equal(models.get('stored')?.loadState, 'complete');
      assert.equal(models.get('added')?.loadPath, 'wasm', 'the engine read the added file');
      assert.equal(models.get('stored')?.idOffset, 0, 'the drawn scene keeps its raw ids');
      for (const modelId of ['stored', 'added']) {
        const model = models.get(modelId)!;
        const picked = model.geometryResult!.meshes.map((mesh) => resolveEntityRef(mesh.expressId));
        assert.ok(picked.length > 0, `${modelId} has geometry`);
        assert.deepEqual(picked, picked.map(() => ({ modelId, expressId: wallId })), `a click on ${modelId} selects its own wall`);
      }
    });
  }
}

it('cancelling a reopen ends the IFC file that waits for it, as during any other load', { skip: harness.skip }, async (t) => {
  let adding: Promise<void> | undefined, waited = false;
  const offsets = recordOffsets();
  storeSnapshot(t, async ({ beginLoad }) => {
    beginLoad(true);
    const cancel = state().activeLoadCanceller!;
    adding = harness.secondHook!.loadFile(ifc('added.ifc'), { kind: 'federated', modelId: 'added' });
    waited = await Promise.race([adding.then(() => false), until(() => false, 60).then(() => true)]);
    cancel();
    return 'stale';
  });
  await act(async () => {
    await harness.hook!.loadFile(ifc('stored.ifc'), { kind: 'primary', modelId: 'stored' });
    await adding; // hangs if nothing releases it
  });
  assert.equal(waited, true, 'the added file waits for the reopen');
  assert.deepEqual([offsets, [...state().models.keys()], state().loading], [[], [], false]);
});

for (const replaced of [false, true]) {
  it(`an IFC file added during a reopen ${replaced ? 'ends with it when another file is opened' : 'is meshed in the frame of the file behind a refused copy'}`, { skip: harness.skip }, async (t) => {
    let adding: Promise<void> | undefined, opening: Promise<void> | undefined, before = -1;
    const offsets = recordOffsets();
    storeSnapshot(t, async ({ beginLoad, finalizeModel, isStale }) => {
      beginLoad(true);
      adding = harness.secondHook!.loadFile(ifc('added.ifc'), { kind: 'federated', modelId: 'added' });
      await until(() => offsets.length > 0, 60);
      before = offsets.length;
      if (!replaced) { // the drawn scene is lost before its data is published, and its frame is another one
        const geometry = { meshes: [], totalVertices: 0, totalTriangles: 0, coordinateInfo: storedInfo };
        await finalizeModel(null, geometry, 'IFC4', { loadState: 'complete', cacheState: 'hit', loadPath: 'cache', maxExpressId: wallId, publishIf: () => false, publishWith: (publish) => publish() });
        return 'miss';
      }
      registerOpfsFastReopen(null);
      opening = harness.hook!.loadFile(far(), { kind: 'primary', modelId: 'winner' });
      assert.ok(await until(isStale, 400), 'the other file takes over');
      return 'stale';
    });
    await act(async () => {
      await harness.hook!.loadFile(replaced ? ifc('stored.ifc') : far(), { kind: 'primary', modelId: replaced ? 'stored' : 'winner' });
      await opening;
      await adding;
    });
    const { models } = state(), frame = models.get('winner')?.geometryResult?.coordinateInfo?.wasmRtcOffset;
    assert.equal(before, 0, 'the added file waits for the reopen');
    assert.ok(frame, 'the winner was moved near the origin');
    assert.deepEqual([[...models.keys()], offsets], replaced ? [['winner'], [undefined]] : [['winner', 'added'], [undefined, frame]]);
    assert.equal(state().loading, false);
  });
}
