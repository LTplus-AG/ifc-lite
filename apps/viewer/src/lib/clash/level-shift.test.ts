/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * #14575: the lift a worker run records through its catalog. Geometry in memory
 * carries the Exploded lift; geometry read back from storage carries the one it
 * was released at (#14895), so a model released in Stacked is found at its native
 * height, also by a run in Exploded. Either way, the height the catalog found plus the recorded
 * shift must be the height shown now.
 */

import 'fake-indexeddb/auto';
import assert from 'node:assert/strict';
import { afterEach, it } from 'node:test';
import v8 from 'node:v8';
import vm from 'node:vm';
import type { StoreApi } from 'zustand';
import type { MeshData } from '@ifc-lite/geometry';
import type { Renderer } from '@ifc-lite/renderer';
import { useViewerStore, type FederatedModel } from '@/store';
import { setGlobalRendererRef } from '@/hooks/useBCF';
import { seedCoincidentWalls } from '@/test/clash-run-fixture';
import { geometryBackingCommand } from '@/lib/geometry-backing/backing-debug-hook';
import type { TapState } from '@/lib/geometry-backing/store-backing-tap';
import { releaseVerifiedGeometry, startGeometryBacking } from '@/lib/geometry-backing/active-backing';
import { noteHeldLift } from '@/lib/held-lift';
import { moveShapes } from '@/lib/geometry-backing/moved-shapes';
import { getGlobalRenderer } from '@/lib/renderer-ref';
import { Scene } from '../../../../../packages/renderer/src/scene.js';
import { releaseCpuMeshBuffers } from '@/lib/geometry-cpu-release';
import { buildClashCatalog } from './clash-catalog';
import { carryDetectedLift, levelShiftSince, rememberDetectedLift } from './level-shift';

const LIFT = 7;
const wall = (ref: number) => ({ model: 'A', key: `wall-${ref}`, ref, tag: 'IfcWall' });
const backing = useViewerStore as unknown as StoreApi<TapState>;
let backed = false;

afterEach(async () => {
  if (backed) await geometryBackingCommand(backing, undefined, { action: 'stop' });
  backed = false;
  setGlobalRendererRef({ current: null });
  useViewerStore.setState({ models: new Map(), appliedEntityLevelOffsets: new Map() });
});

/** Record wall 1 as lifted, the way the level display effect does. */
function applyLift(y: number): void {
  const store = useViewerStore.getState().models.get('A')!.ifcDataStore!;
  useViewerStore.setState({
    appliedEntityLevelOffsets: y === 0 ? new Map() : new Map([['A', { store, offsets: new Map([[1, y]]), geometryRefs: new Map() }]]),
  });
}

for (const source of ['memory', 'storage', 'storage, released in Exploded'] as const) {
  const storedAt = source === 'storage' ? 0 : LIFT;
  it(`a run in Exploded over geometry read from ${source} is placed where it is shown`, async () => {
    await seedCoincidentWalls(1);
    const meshes = useViewerStore.getState().models.get('A')!.geometryResult!.meshes;
    const scene = { releaseGeometryData() {}, isGeometryDataReleased: () => source !== 'memory', placeAppearanceSource: (m: MeshData) => m,
      getAllInstancedMeshData: () => [] as MeshData[], getInstancedModelIndices: () => [] as number[] };
    setGlobalRendererRef({ current: { getScene: () => scene } as unknown as Renderer });
    if (source !== 'memory' && source !== 'storage') {
      backed = true;
      const tap = await startGeometryBacking(backing, { database: { name: `level-shift-exploded-${process.pid}`, locks: null } } as never);
      const pending = new Map<number, [number, number, number]>([[1, [0, LIFT, 0]]]), real = new Scene();
      real.addMeshData(meshes[0]);
      moveShapes(real, pending, () => {}, (write) => real.translateMeshesForEntities(pending, write));
      noteHeldLift(meshes[0].positions, LIFT); // as the viewport does
      applyLift(LIFT);
      await releaseVerifiedGeometry(tap, backing, getGlobalRenderer()!);
    } else if (source === 'storage') {
      backed = true;
      await geometryBackingCommand(backing, undefined, { action: 'start', options: { database: { name: `level-shift-${process.pid}`, locks: null } } as never });
      const rows = await geometryBackingCommand(backing, undefined, { action: 'seal' });
      assert.ok(rows.length > 0 && rows.every((row) => 'complete' in row && row.complete), 'setup: the backing is complete');
      releaseCpuMeshBuffers(meshes);
    } else {
      for (let i = 1; i < meshes[0].positions.length; i += 3) meshes[0].positions[i] += LIFT;
    }
    applyLift(LIFT);
    const catalog = await buildClashCatalog();
    const row = catalog.refs.indexOf(1);
    const found = catalog.aabbs[row * 6 + 1];
    assert.ok(Math.abs(found - storedAt) < 1e-3, `setup: the catalog found wall 1 at ${found}`);

    const result = {};
    carryDetectedLift(catalog.federationIdentity, result);
    const shownAt = () => found + levelShiftSince(result, useViewerStore.getState())(wall(1));
    assert.ok(Math.abs(shownAt() - LIFT) < 1e-3, `in Exploded: ${shownAt()}`);
    applyLift(0);
    assert.ok(Math.abs(shownAt()) < 1e-3, `after going back to Stacked: ${shownAt()}`);
    assert.equal(levelShiftSince(result, useViewerStore.getState())(wall(2)), 0, 'wall 2 never moved');
  });
}

it('a published result does not keep the store or the meshes of its models', async () => {
  v8.setFlagsFromString('--expose-gc');
  const gc = vm.runInNewContext('gc') as () => void;
  const run = {}, result = {}; // the run's identity stays in memory too: it is what the result is checked against
  const held = (() => {
    const store = {} as NonNullable<FederatedModel['ifcDataStore']>, mesh = {};
    const state = {
      models: new Map([['A', { ifcDataStore: store } as FederatedModel]]),
      appliedEntityLevelOffsets: new Map([['A', { store, offsets: new Map([[1, LIFT]]), geometryRefs: new Map([[1, mesh]]) }]]),
    };
    rememberDetectedLift(run, state);
    carryDetectedLift(run, result);
    return { store: new WeakRef<object>(store), mesh: new WeakRef<object>(mesh) };
  })();
  for (let i = 0; i < 10 && (held.store.deref() || held.mesh.deref()); i++) { await new Promise((r) => setTimeout(r, 0)); gc(); }
  assert.equal(held.store.deref(), undefined, 'the store is let go');
  assert.equal(held.mesh.deref(), undefined, 'the mesh is let go');
  assert.equal(levelShiftSince(result, useViewerStore.getState())(wall(1)), -LIFT, 'the lift is still known');
  assert.ok(run);
});
