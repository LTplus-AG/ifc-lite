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
import type { MeshData } from '@ifc-lite/geometry';
import { resolveEntityRef, useViewerStore } from '@/store';
import { registerOpfsFastReopen, type OpfsFastReopenHandler } from './opfsReopenBridge.js';

const state = () => useViewerStore.getState();
const box = { min: { x: 0, y: 0, z: 0 }, max: { x: 1, y: 1, z: 1 } };
const coordinateInfo = { originShift: box.min, originalBounds: box, shiftedBounds: box, hasLargeCoordinates: false };

/** One wall, over the 4 KiB a stored copy needs. The same bytes under two names, so both models use the same local ids. */
const creator = new IfcCreator({ Name: 'One wall' });
const wallId = creator.addIfcWall(creator.addIfcBuildingStorey({ Name: 'Level 1', Elevation: 0 }), { Start: [0, 0, 0], End: [3, 0, 0], Thickness: 0.2, Height: 3 });
const step = creator.toIfc().content + '\n'.repeat(4096);
const ifc = (name: string) => new File([step], name);

/** Offer the loader a stored copy. A reopen needs `Worker` to exist; the engine must then not find one, or it would wait for it. */
function storeSnapshot(t: TestContext, handler: OpfsFastReopenHandler): void {
  const saved = [[navigator, 'storage'], [globalThis, 'Worker']].map(([target, key]) => ({ target: target as object, key: key as string, before: Object.getOwnPropertyDescriptor(target, key as string) }));
  const restore = () => { for (const { target, key, before } of saved) if (before) Object.defineProperty(target, key, before); else Reflect.deleteProperty(target, key); };
  Object.defineProperty(navigator, 'storage', { configurable: true, value: { getDirectory() {} } });
  Object.defineProperty(globalThis, 'Worker', { configurable: true, writable: true, value: class { postMessage(): void {} terminate(): void {} } });
  registerOpfsFastReopen((params) => { restore(); return handler(params); });
  t.after(() => { registerOpfsFastReopen(null); restore(); });
}

const until = async (done: () => boolean, turns: number) => { for (let turn = 0; turn < turns && !done(); turn++) await new Promise((next) => setTimeout(next, 5)); return done(); };

for (const outcome of ['served', 'miss'] as const) {
  for (const from of ['the same component', 'another component'] as const) {
    it(`an IFC file added from ${from} during a reopen takes its ids after the reopened model (${outcome})`, { skip: harness.skip }, async (t) => {
      let parsed = false, adding: Promise<void> | undefined, early = false, loading = false;
      const { log } = console;
      mock.method(console, 'log', (...args: unknown[]) => { if (String(args[0]).startsWith('[useIfc] finalizing:')) parsed = true; log(...args); });
      storeSnapshot(t, async ({ beginLoad, finalizeModel, setGeometryResult }) => {
        beginLoad(true);
        const loader = from === 'the same component' ? harness.hook : harness.secondHook;
        adding = loader!.loadFile(ifc('added.ifc'), { kind: 'federated', modelId: 'added' });
        // Another component's add parses beside the reopen and must reach its registration before the reopen ends. The same one's waits earlier.
        if (from === 'another component') assert.ok(await until(() => parsed, 2000), 'the added file is parsed and meshed while the reopen runs');
        await until(() => state().models.has('added') || !state().loading, 60);
        early = state().models.has('added');
        loading = state().loading;
        if (outcome === 'miss') return 'miss';
        const mesh: MeshData = { expressId: wallId, color: [1, 1, 1, 1], positions: new Float32Array(9), normals: new Float32Array(9), indices: new Uint32Array([0, 1, 2]) };
        const geometry = { meshes: [mesh], totalVertices: 3, totalTriangles: 1, coordinateInfo };
        setGeometryResult(geometry);
        await finalizeModel(null, geometry, 'IFC4', { loadState: 'complete', cacheState: 'hit', loadPath: 'cache', maxExpressId: wallId, publishWith: (publish) => publish() });
        return 'served';
      });
      await act(async () => {
        await harness.hook!.loadFile(ifc('stored.ifc'), { kind: 'primary', modelId: 'stored' });
        await adding;
      });
      assert.equal(early, false, 'nothing registers before the reopened model');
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
