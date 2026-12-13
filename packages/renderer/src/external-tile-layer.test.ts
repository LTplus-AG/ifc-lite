/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { Renderer } from './renderer.js';
import { Scene } from './scene.js';
import type { ExternalTileLayer } from './external-tile-layer.js';

function makeStubLayer(bytes: number): ExternalTileLayer & { destroyed: number } {
  const layer = {
    destroyed: 0,
    encode: () => ({ drawCalls: 0, triangles: 0 }),
    pick: async () => null,
    getResidentGpuBytes: () => bytes,
    getTriangleCount: () => 0,
    destroy() {
      layer.destroyed++;
    },
  };
  return layer;
}

describe('Renderer & Scene ExternalTileLayer integration', () => {
  it('Scene.setExternalGpuBytesProvider folds external VRAM into getResidentGpuBytes() and clears cleanly', () => {
    const scene = new Scene();
    assert.equal(
      typeof (scene as unknown as { setExternalGpuBytesProvider?: unknown }).setExternalGpuBytesProvider,
      'function',
      'Scene must expose setExternalGpuBytesProvider',
    );
    const baseline = scene.getResidentGpuBytes();
    assert.equal(baseline.total, 0);

    let externalBytes = 128 * 1024 * 1024;
    scene.setExternalGpuBytesProvider(() => externalBytes);
    const active = scene.getResidentGpuBytes();
    assert.equal(active.batches, baseline.batches + externalBytes);
    assert.equal(active.total, baseline.total + externalBytes);

    externalBytes = 64 * 1024 * 1024;
    assert.equal(scene.getResidentGpuBytes().total, 64 * 1024 * 1024);

    scene.setExternalGpuBytesProvider(null);
    assert.equal(scene.getResidentGpuBytes().total, 0);
  });

  it('Renderer.setExternalTileLayer wires VRAM accounting, preserves same-instance re-set, and destroys on swap or Renderer.destroy()', () => {
    assert.equal(
      typeof (Renderer.prototype as unknown as { setExternalTileLayer?: unknown }).setExternalTileLayer,
      'function',
      'Renderer must expose setExternalTileLayer',
    );
    assert.equal(
      typeof (Renderer.prototype as unknown as { getExternalTileLayer?: unknown }).getExternalTileLayer,
      'function',
      'Renderer must expose getExternalTileLayer',
    );

    const fakeCanvas = {
      width: 800,
      height: 600,
      clientWidth: 800,
      clientHeight: 600,
      getBoundingClientRect: () => ({ width: 800, height: 600, left: 0, top: 0 }),
      getContext: () => null,
    } as unknown as HTMLCanvasElement;
    const renderer = new Renderer(fakeCanvas);

    const first = makeStubLayer(32 * 1024 * 1024);
    const second = makeStubLayer(48 * 1024 * 1024);

    renderer.setExternalTileLayer(first);
    assert.equal(renderer.getExternalTileLayer(), first);
    assert.equal(renderer.getScene().getResidentGpuBytes().total, 32 * 1024 * 1024);

    // Setting the same instance must NOT destroy it.
    renderer.setExternalTileLayer(first);
    assert.equal(first.destroyed, 0);

    // Swapping to a new layer destroys the previous layer and updates Scene VRAM accounting.
    renderer.setExternalTileLayer(second);
    assert.equal(first.destroyed, 1);
    assert.equal(second.destroyed, 0);
    assert.equal(renderer.getExternalTileLayer(), second);
    assert.equal(renderer.getScene().getResidentGpuBytes().total, 48 * 1024 * 1024);

    // Destroying the renderer destroys the active external tile layer and clears VRAM accounting.
    renderer.destroy();
    assert.equal(second.destroyed, 1);
    assert.equal(renderer.getExternalTileLayer(), null);
    assert.equal(renderer.getScene().getResidentGpuBytes().total, 0);
  });

  it('external tile bounds resolve percentage section planes and recoverRendererDevice reports external-tile-layer omission', async () => {
    const { resolveSectionPlaneFrame } = await import('./render-section-plane.js');
    const { recoverRendererDevice } = await import('./device-recovery.js');

    // Percentage section plane at 50% over external-only tiles spanning Y=[1000, 2000] cuts at Y=1500.
    const extBounds = { min: [0, 1000, 0] as [number, number, number], max: [50, 2000, 50] as [number, number, number] };
    const sectionFrame = resolveSectionPlaneFrame({
      options: { sectionPlane: { axis: 'down', position: 50, enabled: true } },
      batchedMeshes: [],
      meshes: [],
      pointCloudBounds: extBounds,
      logSectionBounds: false,
      spendLogLatch: () => {},
    });
    assert.ok(sectionFrame.sectionPlaneData);
    assert.equal(sectionFrame.sectionPlaneData.distance, 1500, 'external bounds must steer 50% Y section plane to Y=1500');

    // Device recovery tearing down an installed external tile layer records 'external-tile-layer' omission.
    let activeLayer: ExternalTileLayer | null = makeStubLayer(1024);
    const omissions = new Set<'external-tile-layer'>();
    const fakeScene = new Scene();
    const host = {
      device: {} as never,
      pipeline: null as never,
      scene: fakeScene,
      overlays: { recoveryOmissions: () => [] },
      pointCloudRenderer: null,
      getExternalTileLayer: () => activeLayer,
      recovery: {
        inFlight: null,
        lostReferenceImages: false,
        quantizedBatchesRequested: false,
        omissions,
        pointCloudOptions: null,
        replacementLostInfo: null,
        releasedRebuild: null,
        initStartedGeneration: 0,
      },
      deviceLost: true,
      destroyed: false,
      ready: false,
      initGeneration: 0,
      deviceLostGeneration: null,
      initChain: Promise.resolve(),
      deviceLossSequence: 1,
      deviceLostInfo: { message: 'lost', reason: 'unknown' },
      rejectReadyWaiters: () => {},
      teardown: () => { activeLayer?.destroy(); activeLayer = null; },
      initOnce: async () => { host.pipeline = {} as never; host.device = { getDevice: () => ({}) } as never; },
      markReady: () => {},
      refreshPlacementBounds: () => {},
      requestRender: () => {},
    };
    const res = await recoverRendererDevice(host);
    assert.equal(res.ok, true);
    if (res.ok) assert.ok(res.omissions.includes('external-tile-layer'), 'recovery must report discarded external tile layer omission');

    // Released-scene recovery path must ALSO record 'external-tile-layer' before teardown and keep it across failed attempts (#13178).
    const { recoverReleasedScene } = await import('./released-scene-recovery.js');
    const releasedScene = new Scene();
    (releasedScene as unknown as { geometryReleased: boolean }).geometryReleased = true;
    let releasedLayer: ExternalTileLayer | null = makeStubLayer(2048);
    const releasedOmissions = new Set<'external-tile-layer'>();
    const releasedHost = {
      ...host,
      scene: releasedScene,
      getExternalTileLayer: () => releasedLayer,
      recovery: { ...host.recovery, omissions: releasedOmissions },
      teardown: () => { releasedLayer?.destroy(); releasedLayer = null; },
      initOnce: async () => { releasedHost.pipeline = {} as never; releasedHost.device = { getDevice: () => ({}) } as never; },
    };
    const deps = { WebGPUDevice: class {} as never, ownsLifecycle: () => true };
    const failedRes = await recoverReleasedScene(releasedHost as never, releasedHost.initGeneration, async () => false, deps);
    assert.equal(failedRes.ok, false);
    assert.equal(releasedLayer, null, 'teardown destroyed the external layer on failed attempt');
    assert.ok(releasedOmissions.has('external-tile-layer'), 'omission survives failed recovery attempt');
    const retryRes = await recoverReleasedScene(releasedHost as never, releasedHost.initGeneration, async () => true, deps);
    assert.equal(retryRes.ok, true, `retry failed: ${JSON.stringify(retryRes)}`);
    if (retryRes.ok) {
      assert.ok(retryRes.omissions.includes('external-tile-layer'), 'successful retry still reports external-tile-layer omission');
    }
  });
});
