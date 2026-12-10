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
});
