/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { BatchVisibilityCache } from './batch-visibility.js';
import type { RGBAOverrideMap } from './overlay-routing.js';
import type { RenderPipeline } from './pipeline.js';
import { classifyFrameBatches } from './renderer-batch-pass.js';
import { Scene } from './scene.js';
import type { BatchedMesh } from './types.js';
import { XRayAlpha } from './xray-alpha.js';

const red = [1, 0, 0, 1] as const;
const ghost = [1, 0, 0, 0.19] as const;

class CountedOverrides extends Map<number, typeof red> {
  reads = 0;
  override get(id: number) {
    this.reads++;
    return super.get(id);
  }
}

function glass(id: number, expressIds: number[]): BatchedMesh {
  return {
    id, colorKey: 'glass', color: [0, 0, 1, 0.4], expressIds,
    vertexBuffer: {} as GPUBuffer, indexBuffer: {} as GPUBuffer, indexCount: expressIds.length * 3,
  };
}

// Stop before encoding. There are no CPU pieces or GPU resources in this
// fixture, so choose whether the scene accepts the requested split (#9220).
class RoutingScene extends Scene {
  partitionable = true;
  override canPartitionBatch(): boolean { return this.partitionable; }
}

function frames(...loopBatches: BatchedMesh[]) {
  const scene = new RoutingScene();
  const batchVisibility = new BatchVisibilityCache();
  const idle = new XRayAlpha({}, new Set());
  function draw(colorOverrides: RGBAOverrideMap | null, xray = idle, hiddenIds?: Set<number>, visibilityVersion = 0) {
    const result = classifyFrameBatches({
      loopBatches, scene, colorOverrides, xray, batchVisibility,
      alphaForBatch: (b, fallback) => xray.forBatch(b, fallback),
      hiddenIds, visibilityVersion, hasVisibilityFiltering: !!hiddenIds, gpuVisibility: true,
      frustum: { planes: [] }, rteCullCamera: [0, 0, 0], cullCam: null, fullDetail: undefined,
      contribThresholdPx: 0, lodScreenPx: 0, partialEpochChanged: false,
      device: {} as GPUDevice, pipeline: {} as RenderPipeline,
      entityLayers: { split: () => null }, commitLayers: () => false,
    });
    return {
      opaque: result.opaqueBatches.map((b) => b.id),
      transparent: result.transparentBatches.map((b) => b.id),
      slots: result.partiallyVisibleBatches.map((request) => {
        assert.ok('sourceBatchKey' in request);
        return [request.sourceBatchKey, [...request.visibleIds]];
      }),
    };
  }
  return { scene, draw };
}

describe('transparent batch promotion across frames (#677)', () => {
  it('reuses disjoint, full and late-split decisions on 100,000 entries without another membership scan', () => {
    const ids = Array.from({ length: 100_000 }, (_, i) => i + 1);
    const { draw } = frames(glass(7, ids));
    const none = { opaque: [], transparent: [7], slots: [] };
    const all = { opaque: [7], transparent: [], slots: [] };
    const disjoint = new CountedOverrides([[0, red]]);
    const full = new CountedOverrides();
    for (const id of ids) full.set(id, red);
    const last = new CountedOverrides([[100_000, red]]);
    for (const [overrides, expected] of [
      [disjoint, none], [full, all],
      [last, { opaque: [], transparent: [], slots: [
        ['glass:7:promoted', [100_000]], ['glass:7:remaining', ids.slice(0, -1)],
      ] }],
    ] as const) {
      assert.deepEqual(draw(overrides), expected);
      assert.ok(overrides.reads <= ids.length, 'no second walk to route a whole batch');
      overrides.reads = 0;
      assert.deepEqual(draw(overrides), expected);
      assert.equal(overrides.reads, 0, 'an unchanged frame does no override lookups');
    }
  });

  it('preserves batch, slot and first-occurrence order through map, visibility and alpha changes', () => {
    const a = glass(8, [9, 4, 9, 3, 6]);
    const b = glass(2, [4, 6, 3, 9]);
    const { draw, scene } = frames(a, b);
    const overrides = new Map([[6, red], [4, red]]);
    const mixed = { opaque: [], transparent: [], slots: [
      ['glass:8:promoted', [4, 6]], ['glass:8:remaining', [9, 3]],
      ['glass:2:promoted', [4, 6]], ['glass:2:remaining', [3, 9]],
    ] };
    assert.deepEqual(draw(overrides), mixed);
    assert.deepEqual(draw(overrides), mixed);
    scene.partitionable = false;
    assert.deepEqual(draw(overrides), { opaque: [], transparent: [8, 2], slots: [] });
    scene.partitionable = true;
    assert.deepEqual(draw(overrides, undefined, new Set([3, 9]), 1), { opaque: [8, 2], transparent: [], slots: [] });
    const none = { opaque: [], transparent: [8, 2], slots: [] };
    assert.deepEqual(draw(overrides, undefined, new Set([4, 6]), 2), none);
    assert.deepEqual(draw(new Map([[6, ghost], [4, ghost]])), none);
    assert.deepEqual(draw(null), none);
    assert.deepEqual(draw(new Map()), none);
    a.color[3] = 0.99;
    b.color[3] = 1;
    assert.deepEqual(draw(overrides), { opaque: [8, 2], transparent: [], slots: [] });
    a.color[3] = b.color[3] = 0.989;
    assert.deepEqual(draw(overrides), mixed);
  });

  it('invalidates on growth, replacement and same-length compact page revisions', () => {
    const batch = glass(1, [8, 8]);
    const { draw } = frames(batch);
    const overrides = new Map([[8, red]]);
    const all = { opaque: [1], transparent: [], slots: [] };
    assert.deepEqual(draw(overrides), all);
    batch.expressIds.push(3);
    assert.deepEqual(draw(overrides).slots, [['glass:1:promoted', [8]], ['glass:1:remaining', [3]]]);
    batch.expressIds = [8, 8, 8];
    assert.deepEqual(draw(overrides), all);
    batch.entryRevision = 1;
    batch.expressIds[0] = 5;
    assert.deepEqual(draw(overrides).slots, [['glass:1:promoted', [8]], ['glass:1:remaining', [5]]]);
    batch.entryRevision++;
    batch.expressIds[0] = 8;
    assert.deepEqual(draw(overrides), all);
  });

  it('reclassifies faded and selected entities and preserves X-Ray group order (#13179, #4129)', () => {
    const { draw } = frames(glass(4, [7, 2, 5, 9]));
    const overrides = new Map([[7, red], [2, red], [9, red]]);
    const options = { transparencyOverrides: new Map([[7, 0.1], [2, 0.4]]) };
    const faded = new XRayAlpha(options, new Set());
    const expected = [
      ['glass:4:x0', [7]], ['glass:4:x1:promoted', [9]], ['glass:4:x1:remaining', [2, 5]],
    ];
    assert.deepEqual(draw(overrides, faded).slots, expected);
    assert.deepEqual(draw(overrides, faded).slots, expected);
    const selected = new XRayAlpha(options, new Set([7, 2]));
    assert.deepEqual(draw(overrides, selected).slots, [
      ['glass:4:promoted', [7, 2, 9]], ['glass:4:remaining', [5]],
    ]);
    const sameAlpha = new XRayAlpha({ transparencyOverrides: new Map([[7, 0.4]]) }, new Set());
    assert.deepEqual(draw(overrides, sameAlpha).slots, [
      ['glass:4:promoted', [2, 9]], ['glass:4:remaining', [7, 5]],
    ]);
  });
});
