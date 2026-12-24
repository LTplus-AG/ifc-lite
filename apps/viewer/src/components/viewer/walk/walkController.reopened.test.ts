/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * #14770: Walk mode on a model reopened from the browser's stored copy reads
 * its stored ordinary (flat) shapes so the walker stands on ordinary floors
 * and collides with ordinary walls, rather than falling through them; an
 * unreadable or displaced copy is refused without spawning onto a partial world.
 */

import '@/test/setup-dom.js';
import assert from 'node:assert/strict';
import { after, afterEach, before, beforeEach, describe, it } from 'node:test';
import type { MeshData } from '@ifc-lite/geometry';
import { Camera, type Renderer } from '@ifc-lite/renderer';
import { emptyPlacementState, importPlacements } from '@/lib/model-placement/state';
import { getGlobalRenderer } from '@/lib/renderer-ref';
import { useViewerStore } from '@/store';
import { discardInstancedShards } from '@/store/instancedShardQueue';
import { addStoredModel, disk, firstOpening, installBrowser, MODEL, OCCURRENCES, reopen, restoreBrowser } from '@/test/reopened-model-fixture';
import { createWalkController, type WalkController } from './walkController.js';
import { walkStatusStore } from './walkStatusStore.js';

interface Vec3 { x: number; y: number; z: number }
interface WalkHookSnapshot {
  feet: Vec3 | null;
  grounded: boolean;
  loading?: boolean;
  error?: string | null;
  world: { entities: number } | null;
}

const SLAB_INDICES = new Uint32Array([
  0, 1, 2, 0, 2, 3, 4, 6, 5, 4, 7, 6,
  0, 4, 5, 0, 5, 1, 1, 5, 6, 1, 6, 2,
  2, 6, 7, 2, 7, 3, 3, 7, 4, 3, 4, 0,
]);

/** A flat floor slab at x=[10..18], y=[4..4.3], z=[-4..4] attached to flat entity #2. */
function elevatedFlatFloor(): MeshData {
  return {
    expressId: 2,
    ifcType: 'IfcSlab',
    modelIndex: 0,
    color: [0.7, 0.7, 0.7, 1],
    positions: new Float32Array([
      10, 4.0, -4, 18, 4.0, -4, 18, 4.3, -4, 10, 4.3, -4,
      10, 4.0, 4, 18, 4.0, 4, 18, 4.3, 4, 10, 4.3, 4,
    ]),
    normals: new Float32Array(24).fill(Math.SQRT1_2),
    indices: SLAB_INDICES.slice(),
    geometryAabb: { min: [10, 4.0, -4], max: [18, 4.3, 4] },
  };
}

function makeWalkRenderer(startPos: Vec3, startTarget: Vec3): { renderer: Renderer; camera: Camera } {
  const base = getGlobalRenderer();
  assert.ok(base, 'fixture installed a global renderer');
  const camera = new Camera();
  camera.setPosition(startPos.x, startPos.y, startPos.z);
  camera.setTarget(startTarget.x, startTarget.y, startTarget.z);
  camera.setUp(0, 1, 0);
  const renderer: Renderer = Object.assign(base, { getCamera: () => camera });
  return { renderer, camera };
}

const hook = (): WalkHookSnapshot | undefined =>
  (globalThis as { __ifc_lite_walk__?: () => WalkHookSnapshot }).__ifc_lite_walk__?.();

async function settleWalk(predicate: () => boolean): Promise<void> {
  for (let i = 0; i < 120; i++) {
    await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
    await new Promise<void>((resolve) => setTimeout(resolve, 5));
    if (predicate()) return;
  }
}

describe('Walk mode on reopened models (#14770)', () => {
  let controller: WalkController | null = null;

  before(installBrowser);
  after(restoreBrowser);
  beforeEach(() => {
    discardInstancedShards();
    useViewerStore.setState({ mutationViews: new Map(), modelPlacement: emptyPlacementState() });
  });
  afterEach(() => {
    controller?.dispose();
    controller = null;
  });

  it('stands on a reopened model\'s stored flat floor slab just like on first opening', async () => {
    await firstOpening(OCCURRENCES, [elevatedFlatFloor()]);
    const firstRig = makeWalkRenderer({ x: 14, y: 5.9, z: 0 }, { x: 14, y: 5.9, z: 5 });
    controller = createWalkController(firstRig.renderer, () => true, () => 0);
    await settleWalk(() => hook()?.feet !== null && hook()?.feet !== undefined);
    const firstState = hook()!;
    assert.equal(firstState.world?.entities, 5, 'first opening indexes all 3 flat and 2 instanced-only entities');
    assert.ok(Math.abs(firstState.feet!.y - 4.3) < 0.05, `first opening stands on the flat slab (y=${firstState.feet!.y})`);
    controller.dispose();
    controller = null;

    await reopen();
    const reopenedRig = makeWalkRenderer({ x: 14, y: 5.9, z: 0 }, { x: 14, y: 5.9, z: 5 });
    controller = createWalkController(reopenedRig.renderer, () => true, () => 0);
    await settleWalk(() => !walkStatusStore.get().loading && hook()?.feet !== null);
    const reopenedState = hook()!;
    assert.equal(walkStatusStore.get().error, null);
    assert.equal(reopenedState.world?.entities, 5, 'reopened walk world includes stored flat entities alongside instanced ones');
    assert.ok(Math.abs(reopenedState.feet!.y - 4.3) < 0.05, `reopened walker stands on the flat slab (y=${reopenedState.feet!.y})`);
  });

  it('places stored flat collision geometry at a translated model\'s current position', async () => {
    await firstOpening(OCCURRENCES, [elevatedFlatFloor()]);
    const scene = await reopen();
    scene.setModelTranslation(0, [100, 10, 0]);
    useViewerStore.setState({
      modelPlacement: importPlacements(
        emptyPlacementState(),
        new Map([[MODEL, { translation: [100, 10, 0], rotation: { angle: 0, pivot: [0, 0, 0] }, locked: false }]]),
      ),
    });
    const rig = makeWalkRenderer({ x: 114, y: 15.9, z: 0 }, { x: 114, y: 15.9, z: 5 });
    controller = createWalkController(rig.renderer, () => true, () => 0);
    await settleWalk(() => !walkStatusStore.get().loading && hook()?.feet !== null);
    const state = hook()!;
    assert.equal(walkStatusStore.get().error, null);
    assert.ok(Math.abs(state.feet!.y - 14.3) < 0.05, `walker stands on the translated flat slab (y=${state.feet!.y})`);
  });

  it('refuses cleanly without spawning when a visible reopened model\'s stored shapes cannot be read', async () => {
    await firstOpening(OCCURRENCES, [elevatedFlatFloor()]);
    await reopen();
    disk.files.delete('cpu.bin');
    const rig = makeWalkRenderer({ x: 14, y: 5.9, z: 0 }, { x: 14, y: 5.9, z: 5 });
    controller = createWalkController(rig.renderer, () => true, () => 0);
    await settleWalk(() => !walkStatusStore.get().loading && walkStatusStore.get().error !== null);
    assert.match(walkStatusStore.get().error ?? '', /“house” could not be read/);
    assert.equal(hook()?.world, null, 'must not build a partial collision world from instanced shapes alone');
    assert.equal(hook()?.feet, null, 'must not spawn the walker without its stored flat shapes');
  });

  it('refuses a turned reopened model instead of colliding with unrotated stored shapes', async () => {
    await firstOpening(OCCURRENCES, [elevatedFlatFloor()]);
    const scene = await reopen();
    scene.setModelRotation(0, Math.PI / 2, [0, 0, 0]);
    useViewerStore.setState({
      modelPlacement: importPlacements(
        emptyPlacementState(),
        new Map([[MODEL, { translation: [0, 0, 0], rotation: { angle: Math.PI / 2, pivot: [0, 0, 0] }, locked: false }]]),
      ),
    });
    const rig = makeWalkRenderer({ x: 14, y: 5.9, z: 0 }, { x: 14, y: 5.9, z: 5 });
    controller = createWalkController(rig.renderer, () => true, () => 0);
    await settleWalk(() => !walkStatusStore.get().loading && walkStatusStore.get().error !== null);
    assert.match(walkStatusStore.get().error ?? '', /“house” was turned, or moved to line up with another model/);
    assert.equal(hook()?.world, null);
    assert.equal(hook()?.feet, null);
  });

  it('ignores a hidden reopened model with an unreadable copy', async () => {
    await firstOpening(OCCURRENCES, [elevatedFlatFloor()]);
    await reopen();
    addStoredModel('annex', null, false);
    const rig = makeWalkRenderer({ x: 14, y: 5.9, z: 0 }, { x: 14, y: 5.9, z: 5 });
    controller = createWalkController(rig.renderer, () => true, () => 0);
    await settleWalk(() => !walkStatusStore.get().loading && hook()?.feet !== null);
    assert.equal(walkStatusStore.get().error, null);
    assert.ok(Math.abs(hook()!.feet!.y - 4.3) < 0.05);
  });
});
