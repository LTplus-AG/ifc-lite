/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type { Renderer } from '@ifc-lite/renderer';
import type { MeshData } from '@ifc-lite/geometry';
import { adoptedSceneOutlivesEmptyGeometry, clearDirectSnapshotOwner, DEFAULT_STREAMING_BOUNDS, directSnapshotOutlivesEmptyGeometry, hasActiveDirectSnapshotOwner, lastFinalFitBounds, noteFinalFitBounds, registerDirectSnapshotOwner, resetFitForNewGeometry, sceneSnapshotKey, setPendingSceneSnapshot, takeSceneSnapshotGeometry, takeSnapshotModelArrival, withdrawPendingSceneSnapshot } from './sceneSnapshotOwnership.js';
import { currentSceneGeometry, noteSceneGeometry } from '@/lib/released-mesh-provenance';
import { useViewerStore } from '@/store';
import { setGlobalRendererRef } from '@/lib/renderer-ref';

const bounds = { min: { x: 0, y: 0, z: 0 }, max: { x: 1, y: 1, z: 1 } };
const point = { x: 1, y: 2, z: 3 };
let hydrates = true;
let hydrations: unknown[][] = [];
let removedShards: number[] = [];
let fits: unknown[] = [];
let cameraResets = 0;
const renderer = {
  getScene: () => ({ removeInstancedTemplatesForModel: (index: number) => { removedShards.push(index); return 0; }, hydrateSceneSnapshot: (adoption: object, meshes: MeshData[]) => { hydrations.push([adoption, meshes]); return hydrates; } }),
  getCanvas: () => null,
  getCamera: () => ({ reset: () => { cameraResets++; }, fitBoundsAdaptive: (box: unknown) => { fits.push(box); }, setSceneBounds() {}, setOrbitAnchorBounds() {}, getOrbitAnchorBounds: () => null, getSceneBounds: () => bounds, getPosition: () => point, getTarget: () => point, getProjectionMode: () => 'perspective' }),
  requestRender() {},
} as unknown as Renderer;
const mesh = () => ({ positions: new Float32Array(3) }) as MeshData;
const refs = () => ({
  lastGeometryLengthRef: { current: 0 }, lastGeometryRef: { current: null as MeshData[] | null },
  cameraFittedRef: { current: false }, finalBoundsRefittedRef: { current: false },
  geometryBoundsRef: { current: { min: point, max: point } }, cameraSnapshotRef: { current: null as never },
});

describe('sceneSnapshotKey', () => {
  it('changes with the policy only, and never matches an entry a type filter chose pieces for (#10264)', () => {
    assert.equal(sceneSnapshotKey('p'), sceneSnapshotKey('p'));
    assert.notEqual(sceneSnapshotKey('other'), sceneSnapshotKey('p'));
    // The key format written before every mesh was uploaded: policy~viewMode~typeVisibility[~mode].
    const filtered = `p~model~${JSON.stringify({ spaces: false, openings: false })}`;
    for (const old of [filtered, `${filtered}~physical`, `p~types~${JSON.stringify({ spaces: true })}`]) {
      assert.notEqual(sceneSnapshotKey('p'), old, old);
    }
  });
});

describe('takeSceneSnapshotGeometry', () => {
  const adoption = {};
  beforeEach(() => { hydrates = true; hydrations = []; removedShards = []; fits = []; withdrawPendingSceneSnapshot(adoption); takeSnapshotModelArrival(); });
  const take = (geometry: MeshData[], modelCount = 0, target = refs()) => takeSceneSnapshotGeometry(geometry, modelCount, renderer, target, true);

  it('hydrates with the synced geometry once, and records it as streamed and fitted', () => {
    const geometry = [mesh(), mesh()];
    setPendingSceneSnapshot(adoption);
    const claimed = refs();
    assert.equal(take(geometry, 0, claimed), true);
    assert.deepEqual(hydrations, [[adoption, geometry]]);
    assert.equal(claimed.lastGeometryLengthRef.current, 2);
    assert.equal(claimed.lastGeometryRef.current, geometry);
    assert.equal(claimed.cameraFittedRef.current, true);
    assert.equal(claimed.finalBoundsRefittedRef.current, true);
    assert.equal(claimed.geometryBoundsRef.current, bounds);

    const again = refs();
    assert.equal(take(geometry, 0, again), false, 'a rebuild uploads as usual');
    assert.equal(again.cameraFittedRef.current, false);
  });

  it('a committed hydration keeps the written load\'s fit box for Home, not the full scene box (type-hidden elements stay unframed)', () => {
    const fitBounds = { min: { x: 0, y: 0, z: 0 }, max: { x: 0.5, y: 0.5, z: 0.5 } };
    setPendingSceneSnapshot(adoption, () => {}, { fitBounds, sceneBounds: bounds, orbitAnchorBounds: null });
    const claimed = refs();
    assert.equal(take([mesh()], 0, claimed), true);
    assert.equal(claimed.geometryBoundsRef.current, fitBounds);
  });

  it('#10937 a committed hydration records exactly what the scene now draws (the route step never sees it)', () => {
    const geometry = [mesh(), mesh()];
    noteSceneGeometry([]);
    setPendingSceneSnapshot(adoption);
    assert.equal(take(geometry), true);
    assert.equal(currentSceneGeometry(), geometry, 'a released device recovery rebuilds this list, not an empty one');
  });

  it('a refused hydration records nothing: the ordinary upload that follows does', () => {
    hydrates = false;
    noteSceneGeometry(undefined);
    setPendingSceneSnapshot(adoption);
    assert.equal(take([mesh()]), false);
    assert.equal(currentSceneGeometry(), undefined);
  });

  it('falls through to the ordinary path when the scene refuses the geometry', () => {
    hydrates = false;
    let requeued = 0;
    setPendingSceneSnapshot(adoption, () => { requeued++; });
    const refused = refs();
    assert.equal(take([mesh()], 0, refused), false);
    assert.deepEqual(removedShards, [0], 'the fallback reshape must not decide their fate');
    assert.equal(requeued, 1, 'the ordinary drain uploads them after the reshape');
    assert.equal(refused.lastGeometryLengthRef.current, 0);
    assert.equal(refused.cameraFittedRef.current, false);
  });

  it('a refused snapshot restores its framing after the fallback sync, and its model arrival keeps it', async () => {
    hydrates = false;
    const fit = { fitBounds: bounds, sceneBounds: bounds, orbitAnchorBounds: null };
    setPendingSceneSnapshot(adoption, () => {}, fit);
    const refused = refs();
    assert.equal(take([mesh()], 0, refused), false);
    assert.deepEqual(fits, [], 'after the sync, whose reset would undo it');
    await Promise.resolve();
    assert.deepEqual(fits, [bounds]);
    assert.equal(refused.geometryBoundsRef.current, bounds);
    assert.equal(takeSnapshotModelArrival(), true);
  });

  it('a refused snapshot updates the fit bounds without refitting a navigated scout (#12962)', async () => {
    hydrates = false;
    setPendingSceneSnapshot(adoption, () => {}, { fitBounds: bounds, sceneBounds: bounds, orbitAnchorBounds: null });
    const refused = refs();
    assert.equal(takeSceneSnapshotGeometry([mesh()], 0, renderer, refused, true, true), false);
    await Promise.resolve();
    assert.deepEqual(fits, []);
    assert.equal(refused.geometryBoundsRef.current, bounds);
  });

  it('swallows only its own model\'s arrival, once; a federated add still refits', () => {
    setPendingSceneSnapshot(adoption);
    take([mesh()], 0);
    assert.equal(takeSnapshotModelArrival(), true);
    assert.equal(takeSnapshotModelArrival(), false);

    setPendingSceneSnapshot(adoption);
    take([mesh()], 1);
    assert.equal(takeSnapshotModelArrival(), false, 'its model already registered');
  });

  it('a superseded load\'s arrival marker dies with the next new geometry', () => {
    setPendingSceneSnapshot(adoption);
    take([mesh()], 0); // hydrated, and its model never registers
    assert.equal(take([mesh()]), false);
    assert.equal(takeSnapshotModelArrival(), false, 'the next model refits');
  });

  it('leaves geometry alone with nothing pending, or once withdrawn', () => {
    assert.equal(take([mesh()]), false);
    setPendingSceneSnapshot(adoption);
    withdrawPendingSceneSnapshot(adoption);
    assert.equal(take([mesh()]), false);
    assert.deepEqual(hydrations, []);
  });

  it('an older load\'s cleanup leaves a newer load\'s pending adoption', () => {
    const newer = {};
    setPendingSceneSnapshot(newer);
    withdrawPendingSceneSnapshot(adoption);
    assert.equal(take([mesh()]), true);
    assert.equal(hydrations[0][0], newer);
  });

  describe('empty geometry', () => {
    const scene = (hydrating: boolean) => {
      const refused: object[] = [];
      return { refused, isSceneSnapshotHydrating: () => hydrating, removeInstancedTemplatesForModel: () => 0, hydrateSceneSnapshot: (a: object) => { refused.push(a); return false; } };
    };

    it('keeps the adopted batches while their meshes decode', () => {
      const hydrating = scene(true);
      assert.equal(adoptedSceneOutlivesEmptyGeometry(hydrating), true);
      assert.deepEqual(hydrating.refused, []);
    });

    it('ends the adoption once its meshes were published and all filtered out', () => {
      let requeued = 0;
      setPendingSceneSnapshot(adoption, () => { requeued++; });
      const hydrating = scene(true);
      assert.equal(adoptedSceneOutlivesEmptyGeometry(hydrating), false);
      assert.equal(requeued, 1);
      assert.deepEqual(hydrating.refused, [adoption]);
      assert.equal(take([mesh()]), false, 'no longer pending');
    });

    it('does nothing without an adoption', () => {
      assert.equal(adoptedSceneOutlivesEmptyGeometry(scene(false)), false);
    });
  });

  describe('direct GPU snapshot ownership', () => {
    it('#12980 a stale reopen cannot clear a newer adoption of the same model', () => {
      const bounds = { min: { x: 0, y: 0, z: 0 }, max: { x: 5, y: 5, z: 5 } };
      const fit = { fitBounds: bounds, sceneBounds: bounds, orbitAnchorBounds: null };
      const first = {}, second = {}, modelId = 'same-model';
      registerDirectSnapshotOwner({ modelId, adoption: first, fit, typeToken: {} });
      registerDirectSnapshotOwner({ modelId, adoption: second, fit, typeToken: {} });
      try {
        clearDirectSnapshotOwner({ modelId, adoption: first });
        assert.equal(hasActiveDirectSnapshotOwner(), true);
        assert.equal(lastFinalFitBounds(), bounds);
      } finally {
        clearDirectSnapshotOwner({ modelId, adoption: second, keepGpu: true });
      }
      assert.equal(hasActiveDirectSnapshotOwner(), false);
    });

    it('tracks owner lifecycle, syncs bounds when active, and clears on explicit release', () => {
      const fit = {
        fitBounds: { min: { x: 0, y: 0, z: 0 }, max: { x: 10, y: 5, z: 4 } },
        sceneBounds: { min: { x: 0, y: 0, z: 0 }, max: { x: 10, y: 5, z: 4 } },
        orbitAnchorBounds: null,
      };
      const directScene = { hasDirectSnapshot: () => true };
      const refs = {
        geometryBoundsRef: { current: { min: { x: 0, y: 0, z: 0 }, max: { x: 1, y: 1, z: 1 } } },
        cameraFittedRef: { current: false },
        finalBoundsRefittedRef: { current: false },
      };
      assert.equal(hasActiveDirectSnapshotOwner(), false);
      assert.equal(directSnapshotOutlivesEmptyGeometry(directScene, refs), false);

      registerDirectSnapshotOwner({ modelId: 'model-opfs-1', adoption: {}, fit, typeToken: {} });
      assert.equal(hasActiveDirectSnapshotOwner(), true);
      assert.equal(lastFinalFitBounds(), fit.fitBounds);
      assert.equal(directSnapshotOutlivesEmptyGeometry(directScene, refs), true);
      assert.deepEqual(refs.geometryBoundsRef.current, fit.fitBounds);
      assert.equal(refs.cameraFittedRef.current, true);

      // #12979: a federated flat arrival keeps the direct snapshot's pose and bounds.
      const resetsBefore = cameraResets;
      const fitRefs = { ...refs, cameraSnapshotRef: { current: null } };
      resetFitForNewGeometry(renderer, fitRefs);
      assert.equal(cameraResets, resetsBefore);
      assert.equal(fitRefs.geometryBoundsRef.current, fit.fitBounds);
      assert.equal(fitRefs.cameraFittedRef.current, false);

      // Clearing an unrelated modelId (including falsy empty string '') leaves the active owner intact
      clearDirectSnapshotOwner({ modelId: 'other-model', keepGpu: true });
      clearDirectSnapshotOwner({ modelId: '', keepGpu: true });
      assert.equal(hasActiveDirectSnapshotOwner(), true);
      assert.equal(lastFinalFitBounds(), fit.fitBounds);

      // Clearing the owning modelId releases ownership and clears its finalFitBounds cleanly
      clearDirectSnapshotOwner({ modelId: 'model-opfs-1', keepGpu: true });
      assert.equal(hasActiveDirectSnapshotOwner(), false);
      assert.equal(lastFinalFitBounds(), null);
      assert.equal(directSnapshotOutlivesEmptyGeometry(directScene, refs), false);
      resetFitForNewGeometry(renderer, fitRefs);
      assert.equal(cameraResets, resetsBefore + 1);
      assert.deepEqual(fitRefs.geometryBoundsRef.current, DEFAULT_STREAMING_BOUNDS);

      // If a newer load recorded its own finalFitBounds before this owner cleared, keep the newer bounds
      const newerBounds = { min: { x: 2, y: 2, z: 2 }, max: { x: 8, y: 8, z: 8 } };
      registerDirectSnapshotOwner({ modelId: 'model-opfs-2', adoption: {}, fit, typeToken: {} });
      noteFinalFitBounds(newerBounds);
      clearDirectSnapshotOwner({ modelId: 'model-opfs-2', keepGpu: true });
      assert.equal(lastFinalFitBounds(), newerBounds);

      // clearAllModels() before the model enters the store still releases direct snapshot ownership
      registerDirectSnapshotOwner({ modelId: 'model-pre-insert', adoption: {}, fit, typeToken: {} });
      assert.equal(hasActiveDirectSnapshotOwner(), true);
      useViewerStore.getState().clearAllModels();
      assert.equal(hasActiveDirectSnapshotOwner(), false);

      // Registering when the model is already visible: false immediately applies GPU hidden state,
      // and replacing a hidden owner with a visible model resets hidden state back to false.
      const hiddenCalls: boolean[] = [];
      let sceneHidden = false;
      let renders = 0;
      setGlobalRendererRef({
        current: {
          getScene: () => ({
            setDirectSnapshotHidden: (h: boolean) => {
              hiddenCalls.push(h);
              if (sceneHidden === h) return false;
              sceneHidden = h;
              return true;
            },
            hasDirectSnapshot: () => false,
          }),
          requestRender: () => { renders++; },
        } as never,
      });
      const prevModels = useViewerStore.getState().models;
      useViewerStore.setState({
        models: new Map([
          ['model-hidden', { id: 'model-hidden', visible: false } as never],
          ['model-visible', { id: 'model-visible', visible: true } as never],
        ]),
      });
      try {
        registerDirectSnapshotOwner({ modelId: 'model-hidden', adoption: {}, fit, typeToken: {} });
        assert.deepEqual(hiddenCalls, [true]);
        assert.equal(renders, 1);
        // Replacing the hidden owner with an already-visible model clears scene hidden state
        registerDirectSnapshotOwner({ modelId: 'model-visible', adoption: {}, fit, typeToken: {} });
        assert.deepEqual(hiddenCalls, [true, false]);
        assert.equal(renders, 2);
        // Viewport unmount (clearGlobalRefs -> null renderer) releases the module-scoped owner
        setGlobalRendererRef(null);
        assert.equal(hasActiveDirectSnapshotOwner(), false);
      } finally {
        clearDirectSnapshotOwner({ keepGpu: true });
        useViewerStore.setState({ models: prevModels });
        setGlobalRendererRef(null);
      }
    });
  });
});
