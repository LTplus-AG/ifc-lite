/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * A GPU pick answers a few milliseconds after it drew. What it hit may be
 * edited, removed or relabelled by then, on every route and for every kind of
 * pickable thing, not only for colour batches (#15593).
 */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { Renderer } from './index.js';
import { PointCloudRenderer } from './pointcloud/point-cloud-renderer.js';
import type { Picker } from './picker.js';
import type { SourceSnapCurve } from './source-curve-snap.js';
import type { PickResult } from './types.js';

(globalThis as Record<string, unknown>).GPUShaderStage ??= { VERTEX: 1, FRAGMENT: 2 };
(globalThis as Record<string, unknown>).GPUBufferUsage ??= {
  COPY_SRC: 4, COPY_DST: 8, INDEX: 16, VERTEX: 32, UNIFORM: 64, STORAGE: 128,
};

const SCAN = 9, OCCURRENCE = 21, BOXED = 101;

const chunk = (x: number) => ({ pointCount: 1, positions: new Float32Array([x, 0, 0]),
  bbox: { min: [x, 0, 0] as [number, number, number], max: [x, 0, 0] as [number, number, number] } });

/** A renderer with one streamed scan and one instanced element, over a picker whose readback the test completes. */
function setup() {
  const renderer = new Renderer({ width: 256, height: 256,
    getBoundingClientRect: () => ({ width: 256, height: 256 }) } as unknown as HTMLCanvasElement);
  const device = {
    limits: { maxBufferSize: 1 << 28, maxStorageBufferBindingSize: 1 << 28, maxComputeWorkgroupsPerDimension: 65535 },
    createBindGroupLayout: () => ({}), createPipelineLayout: () => ({}), createShaderModule: () => ({}),
    createRenderPipeline: () => ({}), createBindGroup: () => ({}),
    createBuffer: ({ size }: GPUBufferDescriptor) => ({ size, destroy() {} }), queue: { writeBuffer() {} },
  } as unknown as GPUDevice;
  const points = new PointCloudRenderer(device, 'rgba8unorm', 'depth32float', 1);
  (renderer as unknown as { pointCloudRenderer: PointCloudRenderer }).pointCloudRenderer = points;
  const scan = renderer.beginPointCloudStream({ expressId: SCAN, modelIndex: 0 });
  renderer.appendPointCloudChunk(scan, chunk(0), 'node-0');
  const scene = renderer.getScene();
  scene.addInstancedShard(device, {
    carriesItemIds: false,
    templates: [{ positions: new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]), normals: new Float32Array([0, 0, 1, 0, 0, 1, 0, 0, 1]),
      indices: new Uint32Array([0, 1, 2]), origin: [0, 0, 0] }],
    instances: [{ templateIndex: 0, entityId: OCCURRENCE, color: [1, 1, 1, 1],
      transform: new Float32Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]) }],
  }, 0);

  let complete: (() => void) | undefined;
  const readback = <T>(value: T) => new Promise<T>((resolve) => { complete = () => resolve(value); });
  let hit: PickResult = { expressId: SCAN, modelIndex: 0 };
  const picker = {
    canPickLanes: () => false,
    pick: () => readback(hit),
    pickRect: () => readback(new Set([hit.expressId])),
  } as unknown as Picker;
  const manager = renderer['pickingManager'];
  manager.setPicker(picker);
  manager.setPointPickProvider(() => ({ nodes: points.getPickNodes(), sizing: { sizeMode: 0, worldRadius: 0.02, pointSizePx: 4 } }));

  /** Start a pick that will hit `id`, let `change` land while it reads back, and return its answer. */
  const during = async <T>(id: number, start: () => Promise<T>, change: () => unknown): Promise<T> => {
    hit = { expressId: id, modelIndex: 0 };
    const pending = start();
    assert.ok(complete, 'setup: the pick waits for its readback');
    change();
    complete();
    return pending;
  };
  return { renderer, scene, scan, during, click: () => manager.pick(128, 128), marquee: () => manager.pickRect(0, 0, 256, 256) };
}
type Setup = ReturnType<typeof setup>;

const STALE: [string, number, (s: Setup) => unknown][] = [
  ['the scan is bound to another federation id', SCAN, ({ renderer, scan }) => renderer.relabelPointCloudAsset(scan, 53, 1)],
  ['the scan is removed', SCAN, ({ renderer, scan }) => renderer.removePointCloudAsset(scan)],
  ['the scan is hidden', SCAN, ({ renderer, scan }) => renderer.setPointCloudVisibility(scan, false)],
  ['the scan has a class filtered out', SCAN, ({ renderer }) => renderer.setPointCloudOptions({ classMask: [~1 >>> 0, -1, -1, -1, -1, -1, -1, -1] })],
  ['the scan is moved', SCAN, ({ renderer, scan }) => renderer.setPointCloudTranslation(scan, [5, 0, 0])],
  ['every cloud is cleared', SCAN, ({ renderer }) => renderer.clearPointClouds()],
  ['the instanced element is deleted', OCCURRENCE, ({ scene }) => scene.removeMeshesForEntities([OCCURRENCE])],
];
const UNRELATED: [string, (s: Setup) => unknown][] = [
  ['nothing changes', () => undefined],
  ['the scan drops detail', ({ renderer, scan }) => renderer.removePointCloudChunk(scan, 'node-0')],
  ['a selection installs its snap curves', ({ renderer }) => renderer.setSourceSnapCurves([{
    identity: { modelId: 'm', productExpressId: 7, itemExpressId: 1, componentPath: '0' }, globalId: 7, kind: 'line', length: 1,
    pointAt: (t: number) => ({ x: t, y: 0, z: 0 }),
  } as unknown as SourceSnapCurve])],
];

describe('a change while a pick reads back (#15593)', () => {
  for (const [name, id, change] of STALE) {
    it(`gives no answer when ${name}`, async () => {
      const click = setup();
      assert.equal(await click.during(id, click.click, () => change(click)), null);
      const rect = setup();
      assert.deepEqual(await rect.during(id, rect.marquee, () => change(rect)), new Set());
    });
  }

  for (const [name, change] of UNRELATED) {
    it(`keeps the answer when ${name}`, async () => {
      const click = setup();
      assert.deepEqual(await click.during(SCAN, click.click, () => change(click)), { expressId: SCAN, modelIndex: 0 });
      const rect = setup();
      assert.deepEqual(await rect.during(SCAN, rect.marquee, () => change(rect)), new Set([SCAN]));
    });
  }

  it('drops the CPU bounding-box hits of a marquee together with its stale point hits', async () => {
    const onCpu = () => {
      const s = setup();
      Object.assign(s.scene, { getBatchedMeshes: () => [{}], isGeometryDataReleased: () => true, selectRect: () => new Set([BOXED]) });
      return s;
    };
    const kept = onCpu();
    assert.deepEqual(await kept.during(SCAN, kept.marquee, () => undefined), new Set([BOXED, SCAN]));
    // A new chunk refits the camera's depth range, which drops the point hits alone.
    const streaming = onCpu();
    assert.deepEqual(await streaming.during(SCAN, streaming.marquee,
      () => streaming.renderer.appendPointCloudChunk(streaming.scan, chunk(0), 'node-1')), new Set([BOXED]));
    const relabelled = onCpu();
    assert.deepEqual(await relabelled.during(SCAN, relabelled.marquee,
      () => relabelled.renderer.relabelPointCloudAsset(relabelled.scan, 53, 1)), new Set());
    const edited = onCpu();
    assert.deepEqual(await edited.during(SCAN, edited.marquee, () => edited.scene.removeMeshesForEntities([OCCURRENCE])), new Set());
  });
});
