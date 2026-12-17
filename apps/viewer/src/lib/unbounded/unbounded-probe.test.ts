/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import '@/test/setup-dom.js';
import assert from 'node:assert/strict';
import { it } from 'node:test';
import { attachStreamingProbe } from './unbounded-probe.js';

it('focuses only the indexed product tile and releases the probe on session replacement (#13165)', async () => {
  const host: typeof globalThis & {
    __hgProbe?: object;
    __ifc_lite_unbounded__?: {
      focusEntityForPick(id: number): Promise<{ tileId: number } | null>;
      releasePickFocus(): void;
      getStats(): { tileCount: number; warmHit: boolean };
    };
  } = globalThis;
  const cold = new AbortController(), warm = new AbortController();
  const canvas = document.createElement('canvas');
  document.body.append(canvas);
  canvas.getBoundingClientRect = () => new DOMRect(0, 0, 800, 600);
  const frames: number[] = [];
  const setup = (controller: AbortController) => attachStreamingProbe(controller.signal, controller === warm,
    { entityCount: 10, isIndexReady: () => true, whenIndexReady: async () => {} },
    {
      getCamera: () => ({ fitToBounds: min => { frames.push(min.x); } }),
      requestRender() {},
      async pick() { return { expressId: 0x80000001 }; },
      async pickRect() { assert.fail('the target is visible at the aimed pixel'); },
    },
    { getStats: () => ({}), getTileBounds: id => id === 37 ? { min: [2, 3, 4], max: [6, 7, 8] } : null },
    { findTileForProduct: async id => id === 0x80000001 ? 37 : null, flushManifest: async () => {} });
  try {
    assert.equal(setup(cold), undefined);
    host.__hgProbe = {};
    const index = setup(cold)!;
    const priorities: Array<number | undefined> = [];
    index([{ tileId: 37, min: [1, 1, 1], max: [8, 8, 8], sampleProductId: 1, productCount: 2, rgba8: 0 }],
      {
        setProbeTile: tile => { priorities.push(tile?.tileId); },
        async probeProductBounds(tile, id) {
          assert.equal(tile.tileId, 37);
          assert.equal(id, 0x80000001);
          return { min: [4, 5, 6], max: [4.2, 5.2, 6.2] };
        },
      });
    const probe = host.__ifc_lite_unbounded__!;
    assert.equal(probe.getStats().tileCount, 1);
    await assert.rejects(probe.focusEntityForPick(1), /product 1 has no indexed tile/);
    assert.deepEqual(frames, []);
    assert.equal((await probe.focusEntityForPick(0x80000001))?.tileId, 37);
    assert.deepEqual(frames, [1, 4]);
    assert.deepEqual(priorities, [37]);
    probe.releasePickFocus();
    assert.deepEqual(priorities, [37, undefined]);
    setup(warm);
    cold.abort();
    assert.equal(host.__ifc_lite_unbounded__?.getStats().warmHit, true);
    warm.abort();
    assert.equal(host.__ifc_lite_unbounded__, undefined);
  } finally {
    cold.abort();
    warm.abort();
    delete host.__hgProbe;
    canvas.remove();
  }
});
