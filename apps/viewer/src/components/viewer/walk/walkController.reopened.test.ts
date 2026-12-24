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
import { storedSceneDrawn } from '@/lib/geometry-backing/stored-scene-read';
import { emptyPlacementState, importPlacements } from '@/lib/model-placement/state';
import { seedSharedMeshedIds } from '@/lib/object-count';
import { getGlobalRenderer } from '@/lib/renderer-ref';
import { getOpfsAnalysisBacking, setOpfsAnalysisBacking } from '@/services/opfs-cache/opfs-analysis-backing';
import { useViewerStore } from '@/store';
import { discardInstancedShards } from '@/store/instancedShardQueue';
import { addStoredModel, disk, firstOpening, installBrowser, MODEL, OCCURRENCES, reopen, restoreBrowser } from '@/test/reopened-model-fixture';
import { setFlySpeedState } from '../flySpeedStore.js';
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

async function settleWalk(predicate: () => boolean, description: string, maxFrames = 120): Promise<void> {
  for (let i = 0; i < maxFrames; i++) {
    if (predicate()) return;
    await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
    await new Promise<void>((resolve) => setTimeout(resolve, 5));
    if (predicate()) return;
  }
  const snap = hook();
  assert.fail(
    `walk did not settle within ${maxFrames} frames: ${description} `
    + `(loading=${walkStatusStore.get().loading}, error=${JSON.stringify(walkStatusStore.get().error)}, entities=${snap?.world?.entities ?? null})`,
  );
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
    setFlySpeedState({ active: false });
    controller?.dispose();
    controller = null;
  });

  it('stands on a reopened model\'s stored flat floor slab just like on first opening', async () => {
    await firstOpening(OCCURRENCES, [elevatedFlatFloor()]);
    const firstRig = makeWalkRenderer({ x: 14, y: 5.9, z: 0 }, { x: 14, y: 5.9, z: 5 });
    controller = createWalkController(firstRig.renderer, () => true, () => 0);
    await settleWalk(() => hook()?.feet !== null && hook()?.feet !== undefined, 'first opening spawns walker');
    const firstState = hook()!;
    assert.equal(firstState.world?.entities, 5, 'first opening indexes all 3 flat and 2 instanced-only entities');
    assert.ok(Math.abs(firstState.feet!.y - 4.3) < 0.05, `first opening stands on the flat slab (y=${firstState.feet!.y})`);
    controller.dispose();
    controller = null;

    await reopen();
    const reopenedRig = makeWalkRenderer({ x: 14, y: 5.9, z: 0 }, { x: 14, y: 5.9, z: 5 });
    controller = createWalkController(reopenedRig.renderer, () => true, () => 0);
    await settleWalk(() => !walkStatusStore.get().loading && hook()?.feet !== null, 'reopened walker spawns on flat slab');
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
    await settleWalk(() => !walkStatusStore.get().loading && hook()?.feet !== null, 'translated walker spawns on flat slab');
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
    await settleWalk(() => !walkStatusStore.get().loading && walkStatusStore.get().error !== null, 'unreadable model reports refusal');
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
    await settleWalk(() => !walkStatusStore.get().loading && walkStatusStore.get().error !== null, 'turned model reports refusal');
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
    await settleWalk(() => !walkStatusStore.get().loading && hook()?.feet !== null, 'walker spawns while hidden model is unreadable');
    assert.equal(walkStatusStore.get().error, null);
    assert.ok(Math.abs(hook()!.feet!.y - 4.3) < 0.05);
  });

  it('re-reads instead of publishing stale shapes when a second stored model is revealed mid-read', async () => {
    await firstOpening(OCCURRENCES, [elevatedFlatFloor()]);
    await reopen();
    const annexSlab: MeshData = { ...elevatedFlatFloor(), expressId: 1 };
    addStoredModel('annex', [annexSlab], false);
    const store = useViewerStore.getState().models.get(MODEL)?.ifcDataStore;
    assert.ok(store);
    const backing = getOpfsAnalysisBacking(store);
    assert.ok(backing);
    let readStarted = false;
    let releaseRead = () => {};
    let first = true;
    setOpfsAnalysisBacking(store, {
      ...backing,
      async readMeshes() {
        if (first) {
          first = false;
          readStarted = true;
          await new Promise<void>((done) => { releaseRead = done; });
        }
        return backing.readMeshes();
      },
    });

    const rig = makeWalkRenderer({ x: 14, y: 5.9, z: 0 }, { x: 14, y: 5.9, z: 5 });
    controller = createWalkController(rig.renderer, () => true, () => 0);
    try {
      await settleWalk(() => readStarted, 'expected stored-shape read to start', 40);
      // Reveal the second stored model while the first read is still in flight.
      useViewerStore.setState(({ models }) => ({
        models: new Map(models).set('annex', { ...models.get('annex')!, visible: true }),
      }));
      releaseRead();
      await settleWalk(() => !walkStatusStore.get().loading && hook()?.world?.entities === 6, 'both house and annex indexed');
      assert.equal(walkStatusStore.get().error, null);
      assert.equal(hook()?.world?.entities, 6, 'both house (5) and newly revealed annex (1) are indexed');
    } finally {
      releaseRead();
    }
  });

  it('re-spawns from the current camera instead of (0,0,0) after recovering from a turned model refusal', async () => {
    await firstOpening(OCCURRENCES, [elevatedFlatFloor()]);
    const scene = await reopen();
    const rig = makeWalkRenderer({ x: 14, y: 5.9, z: 0 }, { x: 14, y: 5.9, z: 5 });
    controller = createWalkController(rig.renderer, () => true, () => 0);
    await settleWalk(() => !walkStatusStore.get().loading && hook()?.feet !== null, 'initial walker spawn');
    assert.ok(Math.abs(hook()!.feet!.y - 4.3) < 0.05);

    // Turning the reopened model refuses and tears down the session.
    scene.setModelRotation(0, Math.PI / 2, [0, 0, 0]);
    useViewerStore.setState({
      modelPlacement: importPlacements(
        emptyPlacementState(),
        new Map([[MODEL, { translation: [0, 0, 0], rotation: { angle: Math.PI / 2, pivot: [0, 0, 0] }, locked: false }]]),
      ),
    });
    await settleWalk(() => walkStatusStore.get().error !== null, 'turned model refusal');
    assert.equal(hook()?.world, null);

    // Undoing the turn recovers and spawns at the current camera (14, 5.9, 0) -> feet.y = 4.3, not (0,0,0).
    scene.setModelRotation(0, 0, [0, 0, 0]);
    useViewerStore.setState({ modelPlacement: emptyPlacementState() });
    await settleWalk(() => !walkStatusStore.get().loading && hook()?.feet !== null, 'recovered walker spawn');
    assert.equal(walkStatusStore.get().error, null);
    const feet = hook()!.feet!;
    assert.ok(Math.abs(feet.x - 14) < 0.05 && Math.abs(feet.y - 4.3) < 0.05,
      `recovered walker stands at current camera position, not origin (${JSON.stringify(feet)})`);
  });

  it('coalesces overlapping placement changes to one read in flight at a time', async () => {
    await firstOpening(OCCURRENCES, [elevatedFlatFloor()]);
    const scene = await reopen();
    const rig = makeWalkRenderer({ x: 14, y: 5.9, z: 0 }, { x: 14, y: 5.9, z: 5 });
    controller = createWalkController(rig.renderer, () => true, () => 0);
    await settleWalk(() => !walkStatusStore.get().loading && hook()?.feet !== null, 'initial walker spawn');
    assert.ok(Math.abs(hook()!.feet!.y - 4.3) < 0.05);

    const store = useViewerStore.getState().models.get(MODEL)?.ifcDataStore;
    assert.ok(store);
    const backing = getOpfsAnalysisBacking(store);
    assert.ok(backing);
    let inFlight = 0, maxInFlight = 0, readCalls = 0;
    let firstStarted = false;
    let releaseFirst = () => {};
    setOpfsAnalysisBacking(store, {
      ...backing,
      async readMeshes() {
        readCalls++;
        inFlight++;
        if (inFlight > maxInFlight) maxInFlight = inFlight;
        try {
          if (readCalls === 1) {
            firstStarted = true;
            await new Promise<void>((done) => { releaseFirst = done; });
          }
          return await backing.readMeshes();
        } finally {
          inFlight--;
        }
      },
    });

    try {
      // Move the model several times while a rebuild read is already in flight.
      for (const dx of [10, 20, 30]) {
        scene.setModelTranslation(0, [dx, 0, 0]);
        useViewerStore.setState({
          modelPlacement: importPlacements(
            emptyPlacementState(),
            new Map([[MODEL, { translation: [dx, 0, 0], rotation: { angle: 0, pivot: [0, 0, 0] }, locked: false }]]),
          ),
        });
        await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
        if (dx === 10) {
          await settleWalk(() => firstStarted, 'expected placement change to start a stored-shape rebuild read', 40);
        }
      }
      assert.equal(maxInFlight, 1, 'never runs overlapping reads while placement changes');
      assert.equal(readCalls, 1, 'waits for the in-flight read before starting the settled re-read');
      releaseFirst();
      await settleWalk(() => !walkStatusStore.get().loading && readCalls === 2, 'follow-up placement read finishes');
      assert.equal(walkStatusStore.get().loading, false);
      assert.equal(maxInFlight, 1);
      assert.equal(readCalls, 2, 'runs one follow-up read for the settled placement');
      assert.equal(walkStatusStore.get().error, null);
    } finally {
      releaseFirst();
    }
  });

  it('defers spawning when a stored read finishes during right-button flight', async () => {
    await firstOpening(OCCURRENCES, [elevatedFlatFloor()]);
    await reopen();
    const store = useViewerStore.getState().models.get(MODEL)?.ifcDataStore;
    assert.ok(store);
    const backing = getOpfsAnalysisBacking(store);
    assert.ok(backing);
    let readStarted = false;
    let releaseRead = () => {};
    setOpfsAnalysisBacking(store, {
      ...backing,
      async readMeshes() {
        readStarted = true;
        await new Promise<void>((done) => { releaseRead = done; });
        return backing.readMeshes();
      },
    });

    const rig = makeWalkRenderer({ x: 14, y: 10, z: 0 }, { x: 14, y: 10, z: 5 });
    controller = createWalkController(rig.renderer, () => true, () => 0);
    try {
      await settleWalk(() => readStarted, 'expected stored-shape read to start', 40);
      // Right-button flight takes the camera before the read finishes.
      setFlySpeedState({ active: true });
      rig.camera.setPosition(15, 12, 0);
      rig.camera.setTarget(15, 12, 5);
      releaseRead();
      await settleWalk(() => !walkStatusStore.get().loading, 'stored read finishes during flight');
      for (let i = 0; i < 4; i++) await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
      assert.equal(rig.camera.getPosition().y, 12, 'flight owns the camera even after the stored read finishes');
      assert.equal(hook()?.feet, null, 'walker does not spawn while flight is active');

      setFlySpeedState({ active: false });
      await settleWalk(() => hook()?.feet !== null, 'walker spawns after flight ends');
      assert.ok(Math.abs(hook()!.feet!.x - 15) < 0.05 && Math.abs(hook()!.feet!.y - 4.3) < 0.05,
        'walker spawns cleanly at the post-flight camera once flight ends');
    } finally {
      releaseRead();
    }
  });

  it('keeps stored-shape reading single-flight across a hide-all then show-again cycle', async () => {
    await firstOpening(OCCURRENCES, [elevatedFlatFloor()]);
    await reopen();
    const store = useViewerStore.getState().models.get(MODEL)?.ifcDataStore;
    assert.ok(store);
    const backing = getOpfsAnalysisBacking(store);
    assert.ok(backing);
    let inFlight = 0, maxInFlight = 0, readCalls = 0;
    let firstStarted = false;
    let releaseFirst = () => {};
    setOpfsAnalysisBacking(store, {
      ...backing,
      async readMeshes() {
        readCalls++;
        inFlight++;
        if (inFlight > maxInFlight) maxInFlight = inFlight;
        try {
          if (readCalls === 1) {
            firstStarted = true;
            await new Promise<void>((done) => { releaseFirst = done; });
          }
          return await backing.readMeshes();
        } finally {
          inFlight--;
        }
      },
    });

    const rig = makeWalkRenderer({ x: 14, y: 5.9, z: 0 }, { x: 14, y: 5.9, z: 5 });
    controller = createWalkController(rig.renderer, () => true, () => 0);
    try {
      await settleWalk(() => firstStarted, 'expected initial stored-shape read to start', 40);
      // Hide the only stored model, let sync() observe 0 stored models, then show it again before read #1 settles.
      useViewerStore.setState(({ models }) => ({
        models: new Map(models).set(MODEL, { ...models.get(MODEL)!, visible: false }),
      }));
      await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
      useViewerStore.setState(({ models }) => ({
        models: new Map(models).set(MODEL, { ...models.get(MODEL)!, visible: true }),
      }));
      await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
      await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
      assert.equal(maxInFlight, 1, 'never overlaps a second read after hide-all and show-again');
      assert.equal(readCalls, 1, 'waits for the first read to settle before restarting');

      releaseFirst();
      await settleWalk(() => !walkStatusStore.get().loading && readCalls === 2 && hook()?.world?.entities === 5,
        'hide-all then show-again follow-up read finishes');
      assert.equal(maxInFlight, 1);
      assert.equal(readCalls, 2, 'starts one fresh read once the outdated read settles');
      assert.equal(walkStatusStore.get().error, null);
      assert.equal(hook()?.world?.entities, 5, 'rebuilds the full 5-entity world with stored flat shapes');
    } finally {
      releaseFirst();
    }
  });

  it('rebuilds the walk world after replacing a stored model with the same signature', async () => {
    await firstOpening(OCCURRENCES, [elevatedFlatFloor()]);
    await reopen();
    const rig = makeWalkRenderer({ x: 14, y: 5.9, z: 0 }, { x: 14, y: 5.9, z: 5 });
    controller = createWalkController(rig.renderer, () => true, () => 0);
    await settleWalk(() => !walkStatusStore.get().loading && hook()?.world?.entities === 5, 'initial 5-entity walk world');

    const oldModel = useViewerStore.getState().models.get(MODEL);
    assert.ok(oldModel?.ifcDataStore && oldModel.geometryResult);
    const oldBacking = getOpfsAnalysisBacking(oldModel.ifcDataStore);
    assert.ok(oldBacking);
    const originalMeshes = await oldBacking.readMeshes();
    const extraMesh: MeshData = { ...elevatedFlatFloor(), expressId: 6 };
    const newStore = { ...oldModel.ifcDataStore };
    setOpfsAnalysisBacking(newStore, {
      ...oldBacking,
      flatEvidence: [...oldBacking.flatEvidence, extraMesh],
      readMeshes: async () => [...originalMeshes, extraMesh],
    });
    const newGeometryResult = { ...oldModel.geometryResult, meshes: [] };
    seedSharedMeshedIds(newGeometryResult, new Set([1, 2, 3, 4, 5, 6]));

    // Replacing the model keeps storedWalkSignature() identical while invalidating assertBoundInPlace().
    useViewerStore.setState(({ models }) => ({
      models: new Map(models).set(MODEL, { ...oldModel, ifcDataStore: newStore, geometryResult: newGeometryResult }),
    }));
    await settleWalk(() => !walkStatusStore.get().loading && hook()?.world?.entities === 6,
      'world rebuilds with replacement stored shapes despite unchanged signature');
    assert.equal(walkStatusStore.get().error, null);
    assert.equal(hook()?.world?.entities, 6);
  });

  it('rebuilds without stored shapes when the last stored model is removed while a read settles before the next frame', async () => {
    await firstOpening(OCCURRENCES, [elevatedFlatFloor()]);
    const scene = await reopen();
    const rig = makeWalkRenderer({ x: 14, y: 5.9, z: 0 }, { x: 14, y: 5.9, z: 5 });
    controller = createWalkController(rig.renderer, () => true, () => 0);
    await settleWalk(() => !walkStatusStore.get().loading && hook()?.world?.entities === 5, 'initial 5-entity walk world');

    const store = useViewerStore.getState().models.get(MODEL)?.ifcDataStore;
    assert.ok(store);
    const backing = getOpfsAnalysisBacking(store);
    assert.ok(backing);
    const cachedMeshes = await backing.readMeshes();
    let readStarted = false;
    let releaseRead = () => {};
    setOpfsAnalysisBacking(store, {
      ...backing,
      async readMeshes() {
        readStarted = true;
        await new Promise<void>((done) => { releaseRead = done; });
        return cachedMeshes;
      },
    });

    try {
      // Trigger a second read via placement change, then remove the model and let the read settle before the next frame.
      scene.setModelTranslation(0, [10, 0, 0]);
      useViewerStore.setState({
        modelPlacement: importPlacements(
          emptyPlacementState(),
          new Map([[MODEL, { translation: [10, 0, 0], rotation: { angle: 0, pivot: [0, 0, 0] }, locked: false }]]),
        ),
      });
      await settleWalk(() => readStarted, 'expected second stored-shape read to start', 40);
      useViewerStore.setState({ models: new Map() });
      releaseRead();
      for (let i = 0; i < 16; i++) await Promise.resolve();
      assert.equal(walkStatusStore.get().loading, false, 'in-flight read settled before the next frame');

      // Removing the model also clears its direct-snapshot instanced templates via sceneSnapshotOwnership,
      // so the rebuilt collision world has 0 entities (rather than staying stuck at 5).
      await settleWalk(() => !walkStatusStore.get().loading && hook()?.world?.entities === 0,
        'world rebuilds without removed stored model shapes', 20);
      assert.equal(walkStatusStore.get().error, null);
      assert.equal(hook()?.world?.entities, 0, 'removed model shapes are cleared from the collision world');
    } finally {
      releaseRead();
    }
  });

  it('waits while a reopened model\'s drawn scene is still reading its data instead of spawning onto a partial world (#14752)', async () => {
    await firstOpening(OCCURRENCES, [elevatedFlatFloor()]);
    let gapLoading = false;
    let gapWorld: WalkHookSnapshot['world'] | undefined;
    let gapFeet: WalkHookSnapshot['feet'] | undefined;
    await reopen({
      inGap: async () => {
        const rig = makeWalkRenderer({ x: 14, y: 5.9, z: 0 }, { x: 14, y: 5.9, z: 5 });
        controller = createWalkController(rig.renderer, () => true, () => 0);
        for (let i = 0; i < 4; i++) {
          await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
        }
        gapLoading = walkStatusStore.get().loading;
        gapWorld = hook()?.world ?? null;
        gapFeet = hook()?.feet ?? null;
      },
    });
    assert.equal(gapLoading, true, 'shows loading hint while the drawn stored scene waits for its metadata');
    assert.equal(gapWorld, null, 'must not build a partial collision world before the reopened model publishes');
    assert.equal(gapFeet, null, 'must not spawn or drop the walker before the reopened model publishes');

    await settleWalk(() => !walkStatusStore.get().loading && hook()?.feet !== null,
      'walker spawns on elevated flat slab once reopen publishes');
    const state = hook()!;
    assert.equal(walkStatusStore.get().error, null);
    assert.equal(state.world?.entities, 5, 'indexes both stored flat and instanced shapes once reopen finishes');
    assert.ok(Math.abs(state.feet!.y - 4.3) < 0.05,
      `walker stands on the elevated flat floor instead of having fallen during the gap (y=${state.feet!.y})`);
  });

  it('resumes normal walk setup without hanging when a drawn stored scene read is withdrawn (#14752)', async () => {
    await firstOpening(OCCURRENCES, [elevatedFlatFloor()]);
    const endRead = storedSceneDrawn({ id: MODEL, name: 'house.ifc' });
    try {
      const rig = makeWalkRenderer({ x: 14, y: 5.9, z: 0 }, { x: 14, y: 5.9, z: 5 });
      controller = createWalkController(rig.renderer, () => true, () => 0);
      for (let i = 0; i < 4; i++) {
        await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
      }
      assert.equal(walkStatusStore.get().loading, true, 'holds walk mode while stored scene read is open');
      assert.equal(hook()?.world, null, 'waits before building collision world while stored scene read is open');

      endRead(false);
      await settleWalk(() => !walkStatusStore.get().loading && hook()?.feet !== null,
        'walk resumes after withdrawn stored scene read');
      const state = hook()!;
      assert.equal(walkStatusStore.get().error, null);
      assert.equal(state.world?.entities, 5, 'builds from resident geometry once the withdrawn read ends');
      assert.ok(Math.abs(state.feet!.y - 4.3) < 0.05, `spawns cleanly on the resident floor (y=${state.feet!.y})`);
    } finally {
      endRead(false);
    }
  });
});
