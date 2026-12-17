/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import '@/test/setup-dom.js';
import { afterEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type { Renderer } from '@ifc-lite/renderer';
import { useViewerStore } from '@/store';
import {
  cleanupMouseControls,
  mountMouseControls,
  mousePointer,
} from '@/test/mouse-controls-fixture.js';

const originalState = useViewerStore.getState();

afterEach(() => {
  cleanupMouseControls();
  useViewerStore.setState(originalState, true);
});

describe('useMouseControls extracted controllers', () => {
  it('section face-pick dwell flips inward normals toward camera, ignores same-face wobble, and clears on leave', async () => {
    const previews: Array<{ normal: [number, number, number]; point: [number, number, number]; faceKey: string } | null> = [];
    const { canvas, params } = mountMouseControls({
      activeToolRef: { current: 'section' },
      sectionPickModeRef: { current: true },
      setSectionPickPreview: (preview) => { previews.push(preview); },
    });

    // Camera starts at (0, 1.6, 10) facing (0, 1.6, 0). An inward normal (0, 0, -1)
    // points away from the camera, so dwell must flip it to (0, 0, 1).
    const renderer = params.rendererRef.current as unknown as {
      raycastScene: Renderer['raycastScene'];
    };
    renderer.raycastScene = (() => ({
      expressId: 42,
      intersection: {
        expressId: 42,
        meshIndex: 0,
        triangleIndex: 7,
        point: { x: 0, y: 1.6, z: 0 },
        normal: { x: 0, y: 0, z: -1 },
      },
    })) as unknown as Renderer['raycastScene'];

    canvas.dispatchEvent(mousePointer('pointermove', 0, 100, 100));
    await new Promise((resolve) => setTimeout(resolve, 240));

    const committed = previews.at(-1);
    assert.ok(committed, 'expected dwell preview to commit after 200ms');
    assert.deepStrictEqual(committed.normal.map((n) => n + 0), [0, 0, 1]);
    assert.deepStrictEqual(committed.point, [0, 1.6, 0]);
    assert.strictEqual(committed.faceKey, '42:0:7');

    // Wobbling within the same triangle faceKey must not clear or re-emit.
    const countBeforeWobble = previews.length;
    canvas.dispatchEvent(mousePointer('pointermove', 0, 106, 104));
    assert.strictEqual(previews.length, countBeforeWobble);

    // Leaving the canvas clears the preview.
    canvas.dispatchEvent(new MouseEvent('mouseleave', { bubbles: false }));
    assert.strictEqual(previews.at(-1), null);
  });

  it('rectangle-select ignores tiny <4px clicks and commits pickRect on drags >=4px', async () => {
    const rects: Array<{ x0: number; y0: number; x1: number; y1: number } | null> = [];
    const pickCalls: Array<[number, number, number, number]> = [];
    const { canvas, params } = mountMouseControls({
      activeToolRef: { current: 'select' },
      setRectSelection: (rect) => { rects.push(rect); },
    });
    const renderer = params.rendererRef.current as unknown as {
      pickRect: (x0: number, y0: number, x1: number, y1: number) => Promise<number[]>;
    };
    renderer.pickRect = async (x0, y0, x1, y1) => {
      pickCalls.push([x0, y0, x1, y1]);
      return [101, 202];
    };

    useViewerStore.setState({ selectedEntityIds: new Set([999]) });

    // 1. Tiny 2px Ctrl+LMB twitch must NOT call pickRect or clear existing selection.
    canvas.dispatchEvent(mousePointer('pointerdown', 0, 50, 50, { ctrlKey: true }));
    canvas.dispatchEvent(mousePointer('pointermove', 0, 52, 51, { ctrlKey: true }));
    canvas.dispatchEvent(mousePointer('pointerup', 0, 52, 51, { ctrlKey: true }));
    await Promise.resolve();
    assert.strictEqual(pickCalls.length, 0);
    assert.deepStrictEqual([...useViewerStore.getState().selectedEntityIds], [999]);
    assert.strictEqual(rects.at(-1), null);

    // 2. Real 40x30 Ctrl+LMB drag runs pickRect and updates selection.
    canvas.dispatchEvent(mousePointer('pointerdown', 0, 50, 50, { ctrlKey: true }));
    canvas.dispatchEvent(mousePointer('pointermove', 0, 90, 80, { ctrlKey: true }));
    canvas.dispatchEvent(mousePointer('pointerup', 0, 90, 80, { ctrlKey: true }));
    await new Promise((resolve) => setTimeout(resolve, 10));
    assert.deepStrictEqual(pickCalls, [[50, 50, 90, 80]]);
    assert.deepStrictEqual([...useViewerStore.getState().selectedEntityIds], [101, 202]);
    assert.strictEqual(rects.at(-1), null);
  });
});
