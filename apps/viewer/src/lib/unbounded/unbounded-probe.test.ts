/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import '@/test/setup-dom.js';
import assert from 'node:assert/strict';
import { describe, it, mock } from 'node:test';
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
        partWith: tile => tile,
        hasFailed: () => false,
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

describe('focus on a product in a tile that is split while the probe waits (#14689)', () => {
  // Product 11 is in the first part, 12 in the second.
  for (const [what, shown, failed, id, expected] of [
    ['waits for the part that holds it', [1, 2], [], 12, 2],
    ['does not wait for a first part that never comes', [2], [1], 12, 2],
    ['gives up at once when its own part never comes', [1], [2], 12, /tile 2 cannot be shown for product 12/],
    ['gives up at once when the whole tile never comes', [], [1, 2], 11, /tile 1 cannot be shown for product 11/],
  ] as const) {
    it(what, async () => {
      const host: typeof globalThis & { __hgProbe?: object; __ifc_lite_unbounded__?: { focusEntityForPick(id: number): Promise<{ tileId: number } | null> } } = globalThis;
      const session = new AbortController(), canvas = document.createElement('canvas');
      document.body.append(canvas);
      canvas.getBoundingClientRect = () => new DOMRect(0, 0, 800, 600);
      const tile = { tileId: 1, min: [0, 0, 0] as [number, number, number], max: [2, 2, 2] as [number, number, number], sampleProductId: 11, productCount: 2, rgba8: 0 };
      let frames = 0;
      const wanted: unknown[] = [], frame = mock.method(globalThis, 'requestAnimationFrame', (done: FrameRequestCallback) => { frames++; return setTimeout(done, 0, 0) as unknown as number; });
      const split = () => frames > 2;
      try {
        host.__hgProbe = {};
        attachStreamingProbe(session.signal, false,
          { entityCount: 2, isIndexReady: () => true, whenIndexReady: async () => {} },
          { getCamera: () => ({ fitToBounds() {} }), requestRender() {}, pick: async () => ({ expressId: id }), pickRect: async () => assert.fail('the target is visible at the aimed pixel') },
          { getStats: () => ({}), getTileBounds: part => split() && shown.some(one => one === part) ? { min: [0, 0, 0], max: [1, 1, 1] } : null },
          { findTileForProduct: async () => 1, flushManifest: async () => {} },
        )!([tile], {
          setProbeTile: (asked, product) => { wanted.push([asked?.tileId, product]); },
          partWith: (_, product) => (split() && product === 12 ? { ...tile, tileId: 2 } : tile),
          hasFailed: part => split() && failed.some(one => one === part),
          probeProductBounds: async () => ({ min: [0, 0, 0], max: [1, 1, 1] }),
        });
        const focus = host.__ifc_lite_unbounded__!.focusEntityForPick(id);
        if (typeof expected === 'number') assert.equal((await focus)?.tileId, expected);
        else await assert.rejects(focus, expected);
        assert.deepEqual(wanted[0], [1, id]);
        assert.ok(frames < 10);
      } finally {
        frame.mock.restore();
        session.abort();
        delete host.__hgProbe;
        canvas.remove();
      }
    });
  }
});
