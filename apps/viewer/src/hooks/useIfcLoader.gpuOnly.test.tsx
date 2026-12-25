/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * #15023: with `?perf.gpuOnly` a file opened through the real loader is freed from memory once it is drawn. The loader, the
 * engine, the parser, the controller, the stored copy and the scene are the real ones; only the graphics device is missing.
 */

import 'fake-indexeddb/auto';
import assert from 'node:assert/strict';
import { afterEach, it, type TestContext } from 'node:test';
import { act } from 'react';
import { IfcCreator } from '@ifc-lite/create';
import type { Renderer } from '@ifc-lite/renderer';
import { Scene } from '../../../../packages/renderer/src/scene.js';
import { runningGeometryBacking, stopGeometryBacking } from '@/lib/geometry-backing/active-backing.js';
import { GPU_ONLY_AUTO_BYTES } from '@/lib/geometry-backing/gpu-only-mode.js';
import type { GpuOnlyStatus } from '@/lib/geometry-backing/gpu-only-residency.js';
import { leaseStoreMeshes } from '@/lib/geometry-backing/store-mesh-readback.js';
import { getGlobalRenderer, setGlobalRendererRef } from '@/lib/renderer-ref.js';
import { useViewerStore } from '@/store';
import { load, skip } from '@/test/blank-ifc-loader-harness.js';

const previousRenderer = getGlobalRenderer();
afterEach(async () => {
  const tap = await runningGeometryBacking();
  if (tap) await stopGeometryBacking(tap);
  setGlobalRendererRef({ current: previousRenderer });
  await act(async () => useViewerStore.getState().clearAllModels());
});

/** One wall. `bytes`: the size of the file, filled up with line breaks. */
function wallFile(bytes = 0): File {
  const creator = new IfcCreator({ Name: 'Wall' });
  const level = creator.addIfcBuildingStorey({ Name: 'Level', Elevation: 0 });
  creator.addIfcWall(level, { Start: [0, 0, 0], End: [3, 0, 0], Thickness: 0.2, Height: 3 });
  const { content } = creator.toIfc();
  return new File([content, '\n'.repeat(Math.max(0, bytes - content.length))], 'wall.ifc');
}

function openWith(t: TestContext, search: string): Scene {
  t.mock.getter(window.location, 'search', () => search);
  const scene = new Scene();
  // What a load asks of a viewport that is ready and has no graphics device.
  setGlobalRendererRef({ current: { getScene: () => scene, isReady: () => true, isGpuTessellationEnabled: () => false, getGPUDevice: () => null, getPipeline: () => null,
    getCanvas: () => null, getFrameStats: () => null, clearCaches() {}, requestRender() {} } as unknown as Renderer });
  return scene;
}

const status = () => (globalThis as { __ifc_lite_gpu_only_status__?: () => GpuOnlyStatus }).__ifc_lite_gpu_only_status__?.();
/** The controller's last word on the load, or what it says after ten seconds. */
async function ended(): Promise<GpuOnlyStatus | undefined> {
  const over = () => ['released', 'failed', 'cancelled'].includes(status()?.phase ?? '');
  for (let i = 0; i < 1000 && !over(); i++) await act(async () => { await new Promise((resolve) => setTimeout(resolve, 10)); });
  return status();
}

for (const [mode, bytes] of [['on', 0], ['auto', GPU_ONLY_AUTO_BYTES]] as const) {
  it(`#15023 ?perf.gpuOnly=${mode} frees a file opened through the loader, and its shapes can be read back`, { skip, timeout: 60_000 }, async (t) => {
    const scene = openWith(t, `?perf.gpuOnly=${mode}&perf.globalInstancing=0`);
    const model = await load(wallFile(bytes));
    const { phase, modelId, error } = await ended() ?? {};
    assert.deepEqual({ phase, modelId, error }, { phase: 'released', modelId: model.id, error: undefined });
    const meshes = useViewerStore.getState().models.get(model.id)!.geometryResult!.meshes;
    assert.ok(meshes.length > 0, 'setup: the wall has a shape');
    assert.ok(meshes.every(({ positions, indices }) => positions.length === 0 && indices.length === 0), 'nothing is left in memory');
    assert.equal(scene.isGeometryDataReleased(), true);
    const lease = await leaseStoreMeshes((await runningGeometryBacking())!, [{ modelId: model.id, meshes }], meshes);
    assert.ok(lease.meshes.length === meshes.length && lease.meshes.every(({ positions }) => positions.length > 0));
    lease.release();
  });
}

for (const search of ['?perf.gpuOnly=auto', '']) {
  it(`#15023 a small file opened with "${search}" stays in memory`, { skip, timeout: 60_000 }, async (t) => {
    const scene = openWith(t, search), before = status()?.modelId;
    const model = await load(wallFile());
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 100)); });
    assert.equal(status()?.modelId, before, 'the controller did not take the load');
    assert.ok(useViewerStore.getState().models.get(model.id)!.geometryResult!.meshes.every(({ positions }) => positions.length > 0));
    assert.equal(scene.isGeometryDataReleased(), false);
  });
}
