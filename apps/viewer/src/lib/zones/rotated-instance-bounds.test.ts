/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import '@/test/setup-dom.js';
import assert from 'node:assert/strict';
import { it } from 'node:test';
import { Renderer } from '@ifc-lite/renderer/core';
import { createRenderableBoundsLookup } from '@/components/viewer/viewport/viewport-bounds-resolution.js';
import { useViewerStore } from '@/store';
import { appearanceInstanceScene } from '@/test/appearance-instance-scene.js';
import { gatherZoneElementBounds } from './element-bounds.js';

it('frames and zones the turned triangle without its missing fourth corner (#16115)', (t) => {
  const renderer = new Renderer(document.createElement('canvas'));
  t.after(() => renderer.destroy());
  const scene = renderer.getScene();
  const { device } = appearanceInstanceScene([]);
  const c = Math.SQRT1_2;
  scene.addInstancedShard(device, {
    templates: [{ positions: Float32Array.of(0,0,0, 2,0,0, 0,1,0), normals: new Float32Array(9),
      indices: Uint32Array.of(0,1,2), origin: [0,0,0] }],
    instances: [{ entityId: 7, templateIndex: 0, color: [1,1,1,1],
      transform: Float32Array.of(c,-c,0,0, c,c,0,0, 0,0,1,0, 0,0,0,1) }],
    carriesItemIds: false,
  });
  const frame = createRenderableBoundsLookup({
    rendererRef: { current: renderer }, geometryRef: { current: [] }, typeHiddenRef: { current: undefined },
  })(7);
  assert.ok(frame);
  assert.ok(Math.abs(frame.min.z + Math.SQRT2) < .001);
  const elements = gatherZoneElementBounds(useViewerStore.getState(), scene);
  assert.deepEqual(elements.map(e => e.globalId), [7]);
  assert.ok(Math.abs(elements[0].min[2] + Math.SQRT2) < .001);
  assert.ok(Math.abs(elements[0].max[0] - Math.SQRT2) < .001);
});
