/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { afterEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type { CoordinateInfo, GeometryResult, MeshData } from '@ifc-lite/geometry';
import { NOOP_LOAD_TRACE } from '@ifc-lite/load-trace';
import type { Renderer } from '@ifc-lite/renderer';
import { setGlobalRendererRef } from '../useBCF.js';
import {
  beginEarlyGeometryScout,
  clearDirectScoutOnCancel,
  clearGpuScoutOwnership,
  clearScoutSlotsForOwner,
  getPrimaryLoadEpoch,
  hasGpuScoutOwner,
  notifyPrimaryLoadReset,
  registerEarlyScoutStarter,
  setAuthoritativeScoutReplacement,
  setDirectUploadedScout,
  takeAuthoritativeScoutReplacement,
  takeScoutDirectUpload,
} from './earlyScoutSlot.js';
import { installEarlyGeometryScout, startEarlyGeometryScout } from './earlyGeometryScout.js';

const SCOUT_BOUNDS = { min: { x: 0, y: 0, z: 0 }, max: { x: 1, y: 1, z: 0 } };
const SCOUT_FIT = { bounds: SCOUT_BOUNDS, cameraSnapshot: { px: 8, py: 0, pz: 0, tx: 1, ty: 0, tz: 0, projection: 'perspective' as const, orthoSize: null } };

function makeMesh(expressId: number): MeshData {
  return {
    expressId,
    positions: new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]),
    normals: new Float32Array([0, 0, 1, 0, 0, 1, 0, 0, 1]),
    indices: new Uint32Array([0, 1, 2]),
    color: [0.8, 0.8, 0.8, 1],
    ifcType: 'IfcWall',
  };
}

describe('beginEarlyGeometryScout', () => {
  const originalWorker = globalThis.Worker;

  afterEach(() => {
    globalThis.Worker = originalWorker;
  });

  it('returns null for non-primary, retained, retry, non-IFC, or empty files', () => {
    const ifcFile = new File(['ISO-10303-21;\nEND-ISO-10303-21;'], 'model.ifc');
    const glbFile = new File(['glTF'], 'model.glb');
    const emptyIfc = new File([], 'empty.ifc');
    let starterCalls = 0;
    const dummyScout = {
      attach() {}, supersede() {}, isProvisionalActive: () => false,
      replaceWithAuthoritativeBatch() {}, clearProvisionalIfActive() {}, cancel() {},
    };
    globalThis.Worker = class {} as unknown as typeof Worker;
    registerEarlyScoutStarter(() => { starterCalls += 1; return dummyScout; });
    try {
      assert.equal(beginEarlyGeometryScout(ifcFile, 'primary', 'exact', false), dummyScout);
      assert.equal(starterCalls, 1, 'eligible primary exact non-retry IFC invokes starter');

      assert.equal(beginEarlyGeometryScout(undefined, 'primary', 'exact', false), null);
      assert.equal(beginEarlyGeometryScout(ifcFile, 'federated', 'exact', false), null);
      assert.equal(beginEarlyGeometryScout(ifcFile, 'primary', 'retained', false), null);
      assert.equal(beginEarlyGeometryScout(ifcFile, 'primary', 'exact', true), null);
      assert.equal(beginEarlyGeometryScout(glbFile, 'primary', 'exact', false), null);
      assert.equal(beginEarlyGeometryScout(emptyIfc, 'primary', 'exact', false), null);
      assert.equal(starterCalls, 1, 'none of the excluded inputs invoke starter');
    } finally {
      registerEarlyScoutStarter(startEarlyGeometryScout);
    }
  });

  it('replaces provisional geometry atomically with a fresh array reference once installed', () => {
    // Provide a stub Worker constructor only for handle creation; no worker message needed.
    class StubWorker {
      onmessage: ((ev: MessageEvent) => void) | null = null;
      onerror: ((ev: ErrorEvent) => void) | null = null;
      postMessage() {}
      terminate() {}
    }
    Object.defineProperty(globalThis, 'Worker', { value: StubWorker, configurable: true, writable: true });

    installEarlyGeometryScout();
    const ifcFile = new File(['ISO-10303-21;\nEND-ISO-10303-21;'], 'wall.ifc');
    const scout = beginEarlyGeometryScout(ifcFile, 'primary', 'exact', false);
    assert.ok(scout, 'scout starts synchronously for primary local .ifc file');
    assert.equal(scout.isProvisionalActive(), false);

    const authoritative = [makeMesh(42)];
    let published: GeometryResult | null = null;
    scout.replaceWithAuthoritativeBatch(authoritative, undefined, (r) => { published = r; });

    assert.ok(published !== null);
    const result = published as GeometryResult;
    assert.notEqual(result.meshes, authoritative, 'creates a fresh array ref to trigger replacement version bump');
    assert.equal(result.meshes.length, 1);
    assert.equal(result.meshes[0].expressId, 42);
    assert.equal(result.totalVertices, 3);
    assert.equal(result.totalTriangles, 1);
    assert.deepEqual(takeAuthoritativeScoutReplacement(), { fit: null }, 'signals authoritative replacement once for W2 snapshot capture and refit');
    assert.equal(takeAuthoritativeScoutReplacement(), null, 'replacement flag is one-shot');
    scout.cancel();
  });

  it('waits for tiled city admission and never dispatches a cancelled gigabyte scout (#14217)', async () => {
    const jobs: number[] = [];
    class WorkerProbe {
      postMessage(message: { type: string; maxJobs: number }) {
        if (message.type === 'prefix-scout') jobs.push(message.maxJobs);
      }
      terminate() {}
    }
    Object.defineProperty(globalThis, 'Worker', { value: WorkerProbe, configurable: true, writable: true });
    const file = new File(['ISO-10303-21;'], 'city.ifc');
    Object.defineProperty(file, 'size', { value: 1024 ** 3 });
    const ctx = { modelId: 'city', fileName: file.name, trace: NOOP_LOAD_TRACE, isCurrent: () => true,
      onFirstAppend() {}, onFirstVisible() {}, tiledCity: true };
    const cancelled = startEarlyGeometryScout(file, 'primary', 'exact', false)!;
    cancelled.cancel();
    cancelled.attach(ctx);
    const active = startEarlyGeometryScout(file, 'primary', 'exact', false)!;
    try {
      await new Promise(resolve => setTimeout(resolve, 10));
      assert.deepEqual(jobs, []);
      active.attach(ctx);
      active.attach(ctx);
      await new Promise(resolve => setTimeout(resolve, 10));
      assert.deepEqual(jobs, [384]);
    } finally {
      active.cancel();
    }
  });

  it('increments primaryLoadEpoch on reset and clears pending authoritative flags', () => {
    const before = getPrimaryLoadEpoch();
    setAuthoritativeScoutReplacement(true);
    notifyPrimaryLoadReset();
    assert.equal(getPrimaryLoadEpoch(), before + 1);
    assert.equal(takeAuthoritativeScoutReplacement(), null);
  });

  it('retains GPU scout ownership across clearScoutSlotsForOwner so Cancel still clears GPU', () => {
    let cleared = 0;
    const unregister = registerEarlyScoutStarter(() => null, () => { cleared += 1; });
    try {
      const owner = {};
      setDirectUploadedScout(owner, [makeMesh(7)], SCOUT_FIT);
      assert.equal(hasGpuScoutOwner(), true);
      // Simulates supersede(): drops direct/provisional slot refs while leaving GPU preview alive.
      assert.equal(clearScoutSlotsForOwner(owner), true);
      assert.equal(hasGpuScoutOwner(), true, 'GPU scout ownership survives supersede()');
      clearDirectScoutOnCancel();
      assert.equal(cleared, 1, 'Cancel after supersede() still clears GPU scout');
      assert.equal(hasGpuScoutOwner(), false);
      // Once authoritative geometry releases GPU ownership, Cancel does not double-clear.
      setDirectUploadedScout(owner, [makeMesh(8)], SCOUT_FIT);
      assert.equal(clearGpuScoutOwnership(), true);
      clearDirectScoutOnCancel();
      assert.equal(cleared, 1);
    } finally {
      unregister();
      registerEarlyScoutStarter(startEarlyGeometryScout);
    }
  });

  it('clears mirrored store geometry on supersede(setGeometryResult) and instanced-only clearProvisionalIfActive', async () => {
    let coordinateInfo: CoordinateInfo | undefined;
    class MockScoutWorker {
      onmessage: ((ev: MessageEvent) => void) | null = null;
      onerror: ((ev: ErrorEvent) => void) | null = null;
      postMessage(msg: { type?: string }) {
        if (msg?.type === 'prefix-scout') {
          queueMicrotask(() => {
            this.onmessage?.({
              data: {
                type: 'scout-result',
                meshes: [makeMesh(99)],
                meta: { unitScale: 1, prefixBytes: 1024, scannedEntities: 10 },
                coordinateInfo,
                elapsedMs: 5,
              },
            } as MessageEvent);
          });
        }
      }
      terminate() {}
    }
    const origRaf = globalThis.requestAnimationFrame;
    Object.defineProperty(globalThis, 'Worker', { value: MockScoutWorker, configurable: true, writable: true });
    Object.defineProperty(globalThis, 'requestAnimationFrame', { value: () => 1, configurable: true, writable: true });
    try {
      installEarlyGeometryScout();
      const ifcFile = new File(['ISO-10303-21;\nEND-ISO-10303-21;'], 'cached.ifc');

      // 1. Cache hit path: supersede(setGeometryResult) clears mirrored provisional store geometry.
      const scout1 = beginEarlyGeometryScout(ifcFile, 'primary', 'exact', false)!;
      assert.ok(scout1);
      scout1.attach({ modelId: 'm1', fileName: 'cached.ifc', trace: NOOP_LOAD_TRACE, isCurrent: () => true, onFirstAppend: () => {}, onFirstVisible: () => {} });
      await new Promise((r) => setTimeout(r, 10));
      assert.equal(scout1.isProvisionalActive(), true);
      const calls1: Array<GeometryResult | null> = [];
      scout1.supersede((r) => { calls1.push(r); });
      assert.deepEqual(calls1, [null], 'cache hit supersede clears mirrored provisional store meshes');
      assert.deepEqual(takeAuthoritativeScoutReplacement(), { fit: null });

      // 2. Instanced-only complete path: preserveInstanced clears store to empty-meshes GeometryResult (not null).
      const scout2 = beginEarlyGeometryScout(ifcFile, 'primary', 'exact', false)!;
      assert.ok(scout2);
      scout2.attach({ modelId: 'm2', fileName: 'cached.ifc', trace: NOOP_LOAD_TRACE, isCurrent: () => true, onFirstAppend: () => {}, onFirstVisible: () => {} });
      await new Promise((r) => setTimeout(r, 10));
      assert.equal(scout2.isProvisionalActive(), true);
      const calls2: Array<GeometryResult | null> = [];
      scout2.clearProvisionalIfActive((r) => { calls2.push(r); }, 'instanced-only');
      assert.equal(calls2.length, 1);
      assert.ok(calls2[0] !== null && calls2[0].meshes.length === 0, 'instanced-only completion replaces provisional store with empty-meshes result');

      // 3. Corrupt-cache fallback after direct GPU upload (directOk=true): supersede() clears
      // uploadedToGpu so later WASM batches never re-arm replacement and complete never wipes flat geometry.
      let flatClears = 0;
      let directUploads = 0;
      let uploadedMeshes: MeshData[] = [];
      const position = { x: 0, y: 0, z: 0 }, target = { x: 0, y: 0, z: 0 };
      const fakeScene = {
        clear: () => {},
        clearFlatGeometry: () => { flatClears += 1; },
        hasKeyedTemplates: () => false,
        getInstancedModelIndices: () => [] as number[],
        removeInstancedTemplatesForModel: () => {},
        appendToBatches: (meshes: MeshData[]) => { directUploads += 1; uploadedMeshes = meshes; },
        getBatchedMeshes: () => [],
        getMeshes: () => [],
      };
      const camera = {
        reset() {}, setSceneBounds() {}, setOrbitAnchorBounds() {}, setUp() {},
        fitBoundsAdaptive() { position.x = 8; target.x = 1; return { kind: 'compact' }; },
        getPosition: () => ({ ...position }), getTarget: () => ({ ...target }), getProjectionMode: () => 'perspective',
        getUp: () => ({ x: 0, y: 1, z: 0 }), getOrthoSize: () => 1,
        getSceneBounds: () => null, getOrbitAnchorBounds: () => null,
        setPosition: (x: number) => { position.x = x; }, setTarget: (x: number) => { target.x = x; },
      };
      const fakeRenderer = {
        isReady: () => true,
        getGPUDevice: () => ({}),
        getPipeline: () => ({}),
        getScene: () => fakeScene,
        getCanvas: () => null,
        getCamera: () => camera,
        clearCaches: () => {},
        requestRender: () => {},
        getFrameStats: () => null,
      } as unknown as Renderer;
      setGlobalRendererRef({ current: fakeRenderer });
      try {
        const origin = SCOUT_BOUNDS.min;
        const degenerateBounds = { min: origin, max: origin };
        const degenerateCoordinates = { originShift: origin, originalBounds: degenerateBounds, shiftedBounds: degenerateBounds, hasLargeCoordinates: false };
        for (const coordinates of [undefined, degenerateCoordinates]) {
          coordinateInfo = coordinates;
          const unfitted = beginEarlyGeometryScout(ifcFile, 'primary', 'exact', false)!;
          try {
            unfitted.attach({ modelId: 'm3', fileName: 'unfitted.ifc', trace: NOOP_LOAD_TRACE, isCurrent: () => true, onFirstAppend: () => {}, onFirstVisible: () => {} });
            await new Promise((resolve) => setTimeout(resolve, 10));
            assert.ok(unfitted.isProvisionalActive());
            assert.equal(directUploads, 0, 'a scout without usable bounds must use the viewport camera-fit path (#12962)');
          } finally {
            unfitted.cancel();
          }
        }

        coordinateInfo = { ...degenerateCoordinates, originalBounds: SCOUT_BOUNDS, shiftedBounds: SCOUT_BOUNDS };
        const scout3 = beginEarlyGeometryScout(ifcFile, 'primary', 'exact', false)!;
        assert.ok(scout3);
        scout3.attach({ modelId: 'm3', fileName: 'corrupt-cache.ifc', trace: NOOP_LOAD_TRACE, isCurrent: () => true, onFirstAppend: () => {}, onFirstVisible: () => {} });
        await new Promise((r) => setTimeout(r, 10));
        assert.equal(hasGpuScoutOwner(), true, 'direct GPU upload owns GPU scout');
        position.x += 5;
        target.x += 5;
        assert.deepEqual(takeScoutDirectUpload(uploadedMeshes), SCOUT_FIT, 'the store handoff retains the fit pose after a pan (#12962)');
        const clearsBefore = flatClears;
        // Cache hit supersedes once: arms one-shot replacement, keeps GPU scout owner until replaced.
        scout3.supersede(() => {});
        assert.deepEqual(takeAuthoritativeScoutReplacement(), { fit: SCOUT_FIT }, 'first supersede arms one-shot replacement with the scout fit');
        // Corrupt cache falls back to WASM: subsequent batch supersede() calls must NOT re-arm replacement.
        scout3.supersede();
        assert.equal(takeAuthoritativeScoutReplacement(), null, 'subsequent supersede() must not re-arm replacement');
        // Authoritative Batch #1 takes over GPU and clears GPU scout ownership.
        assert.equal(clearGpuScoutOwnership(), true);
        // At stream complete, clearProvisionalIfActive must NOT wipe the completed model flat geometry.
        scout3.clearProvisionalIfActive(() => {}, 'instanced-only');
        assert.equal(flatClears, clearsBefore, 'completed authoritative model flat geometry is preserved');

        // #12962: unkeyed completion restores an untouched pose and preserves even a small pan.
        for (const pan of [0, 0.25, 5]) {
          position.x = 24; target.x = 7;
          const scout4 = beginEarlyGeometryScout(ifcFile, 'primary', 'exact', false)!;
          scout4.attach({ modelId: 'm4', fileName: 'instanced-only.ifc', trace: NOOP_LOAD_TRACE, isCurrent: () => true, onFirstAppend: () => {}, onFirstVisible: () => {} });
          await new Promise((r) => setTimeout(r, 10));
          assert.equal(hasGpuScoutOwner(), true, 'direct GPU upload owns GPU scout before clearProvisionalIfActive');
          const clearsBefore4 = flatClears;
          position.x += pan; target.x += pan;
          scout4.clearProvisionalIfActive(() => {}, 'instanced-only');
          assert.equal(hasGpuScoutOwner(), false, 'clearProvisionalIfActive clears both slot refs and GPU scout ownership');
          assert.equal(flatClears, clearsBefore4 + 1, 'only the scout flat geometry is cleared');
          assert.deepEqual([position.x, target.x], pan ? [8 + pan, 1 + pan] : [24, 7], `camera after a ${pan}-unit pan`);
        }

        // 5. Fast complete before React uploads the authoritative batch: clearProvisionalIfActive('instanced-only')
        // must keep the direct GPU scout visible and preserve authoritativeScoutReplacement until React uploads it.
        const scout5 = beginEarlyGeometryScout(ifcFile, 'primary', 'exact', false)!;
        assert.ok(scout5);
        scout5.attach({ modelId: 'm5', fileName: 'fast-complete.ifc', trace: NOOP_LOAD_TRACE, isCurrent: () => true, onFirstAppend: () => {}, onFirstVisible: () => {} });
        await new Promise((r) => setTimeout(r, 10));
        assert.equal(hasGpuScoutOwner(), true, 'direct GPU upload owns GPU scout');
        const clearsBefore5 = flatClears;
        const replacedResults: Array<GeometryResult | null> = [];
        scout5.replaceWithAuthoritativeBatch([makeMesh(501)], undefined, (r) => { replacedResults.push(r); });
        assert.equal(replacedResults.length, 1);
        // Worker emits complete before React streaming effect runs: must NOT clear flat GPU geometry or drop ownership/replacement.
        scout5.clearProvisionalIfActive(() => {}, 'instanced-only');
        assert.equal(flatClears, clearsBefore5, 'must not blank flat GPU geometry before authoritative upload runs');
        assert.equal(hasGpuScoutOwner(), true, 'GPU scout ownership remains until authoritative upload replaces it');
        assert.deepEqual(takeAuthoritativeScoutReplacement(), { fit: SCOUT_FIT }, 'the scout fit survives replacement before the React mirror consumes it');
        // If the load aborts before React uploads (preserveInstanced=false), GPU scout ownership is cleaned up.
        scout5.clearProvisionalIfActive(() => {});
        assert.equal(hasGpuScoutOwner(), false, 'abort cleanup releases un-replaced GPU scout ownership');
      } finally {
        setGlobalRendererRef(null);
      }
    } finally {
      Object.defineProperty(globalThis, 'requestAnimationFrame', { value: origRaf, configurable: true, writable: true });
    }
  });
});
