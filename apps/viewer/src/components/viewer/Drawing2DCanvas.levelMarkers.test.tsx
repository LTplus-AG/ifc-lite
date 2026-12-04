/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The storey level markers of a vertical section (`Drawing2D.levelMarkers`,
 * #12707) reach the 2D canvas: datum line, level symbol and label, in the
 * drawing's own frame. The test mounts the existing `Drawing2DCanvas` (so a
 * tree without the feature fails on the assertions) and reads what is handed
 * to the 2D context, with the Proxy stub the sibling canvas tests use.
 */

import '@/test/setup-dom.js';
import { installLayout } from '@/test/dom-layout.js';
import { describe, it, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { GraphicOverrideEngine } from '@ifc-lite/drawing-2d';
import type { Drawing2D, LevelMarker } from '@ifc-lite/drawing-2d';
import { Drawing2DCanvas } from './Drawing2DCanvas.js';
import { resolveDrawingPaperTheme } from './drawing/paper-theme.js';

installLayout();

interface Seg { x1: number; y1: number; x2: number; y2: number }
interface Text { value: string; x: number; y: number; align: string; baseline: string; font: string; fill: string }

function installCanvasStub() {
  const segs: Seg[] = [];
  const texts: Text[] = [];
  const store = new Map<string | symbol, unknown>();
  let pen = { x: 0, y: 0 };
  const ctx = new Proxy({}, {
    get(_t, prop) {
      if (prop === 'canvas') return { width: 800, height: 600 };
      if (prop === 'measureText') return (text: string) => ({ width: String(text).length * 7 });
      if (prop === 'moveTo') return (x: number, y: number) => { pen = { x, y }; };
      if (prop === 'lineTo') return (x: number, y: number) => { segs.push({ x1: pen.x, y1: pen.y, x2: x, y2: y }); pen = { x, y }; };
      if (prop === 'fillText') return (value: string, x: number, y: number) => {
        texts.push({ value, x, y, align: String(store.get('textAlign')), baseline: String(store.get('textBaseline')), font: String(store.get('font')), fill: String(store.get('fillStyle')) });
      };
      if (store.has(prop)) return store.get(prop);
      return () => undefined;
    },
    set(_t, prop, value) { store.set(prop, value); return true; },
  }) as unknown as CanvasRenderingContext2D;
  const original = HTMLCanvasElement.prototype.getContext;
  HTMLCanvasElement.prototype.getContext = ((kind: string) => (kind === '2d' ? ctx : null)) as unknown as typeof HTMLCanvasElement.prototype.getContext;
  return { segs, texts, restore: () => { HTMLCanvasElement.prototype.getContext = original; } };
}

const MARKER: LevelMarker = {
  name: 'Level 1', elevation: 3, y: 8, label: 'Level 1 +3.00',
  line: { start: { x: 2, y: 8 }, end: { x: 12, y: 8 } },
  symbol: [{ start: { x: 1, y: 8.5 }, end: { x: 2, y: 8.5 } }],
  text: { at: { x: 1.5, y: 8 }, heightM: 0.25, value: 'Level 1 +3.00' },
};

const drawing = (levelMarkers?: LevelMarker[]): Drawing2D => ({
  config: { plane: { axis: 'z', position: 0, flipped: false }, projectionDepth: 10, includeHiddenLines: true, creaseAngle: 30, scale: 100 },
  lines: [], cutPolygons: [], projectionPolygons: [],
  ...(levelMarkers ? { levelMarkers } : {}),
  bounds: { min: { x: 0, y: 0 }, max: { x: 12, y: 10 } },
  stats: { cutLineCount: 0, projectionLineCount: 0, hiddenLineCount: 0, silhouetteLineCount: 0, polygonCount: 0, totalTriangles: 0, processingTimeMs: 0 },
});

const mounted: Array<{ root: Root; container: HTMLElement }> = [];

function render(d: Drawing2D, sectionAxis: 'front' | 'side', theme: 'light' | 'dark' = 'light'): ReturnType<typeof installCanvasStub> {
  const stub = installCanvasStub();
  const container = document.createElement('div');
  document.body.appendChild(container);
  const root = createRoot(container);
  act(() => {
    root.render(
      <Drawing2DCanvas
        drawing={d}
        transform={{ x: 0, y: 0, scale: 10 }}
        showHiddenLines={false}
        overrideEngine={new GraphicOverrideEngine()}
        overridesEnabled={false}
        entityColorMap={new Map()}
        useIfcMaterials={false}
        sectionAxis={sectionAxis}
        sheetEnabled={false}
        activeSheet={null}
        paperTheme={resolveDrawingPaperTheme(theme, false)}
      />,
    );
  });
  mounted.push({ root, container });
  return stub;
}

afterEach(() => {
  for (const { root, container } of mounted.splice(0)) {
    act(() => root.unmount());
    container.remove();
  }
});

describe('Drawing2DCanvas level markers (#12707)', () => {
  it('draws the datum line, symbol and right-aligned label at the mapped points', () => {
    const stub = render(drawing([MARKER]), 'front');
    try {
      assert.deepEqual(stub.segs.filter((s) => s.y1 === -80 || s.y1 === -85), [
        { x1: 20, y1: -80, x2: 120, y2: -80 },
        { x1: 10, y1: -85, x2: 20, y2: -85 },
      ]);
      const label = stub.texts.filter((t) => t.value === 'Level 1 +3.00');
      assert.equal(label.length, 1, `expected the label once; got ${JSON.stringify(stub.texts)}`);
      assert.deepEqual(
        [label[0].x, label[0].y, label[0].align, label[0].baseline, label[0].font],
        [15, -80, 'right', 'middle', '2.5px Arial, sans-serif'],
      );
    } finally { stub.restore(); }
  });

  it('left-aligns the label in a view that mirrors X, as the SVG export does', () => {
    const stub = render(drawing([MARKER]), 'side');
    try {
      const label = stub.texts.find((t) => t.value === 'Level 1 +3.00');
      assert.ok(label, `expected the label; got ${JSON.stringify(stub.texts)}`);
      assert.deepEqual([label.x, label.align], [-15, 'left']);
    } finally { stub.restore(); }
  });

  it('follows the paper ink, and draws nothing for a drawing without markers', () => {
    const dark = render(drawing([MARKER]), 'front', 'dark');
    try {
      assert.equal(dark.texts.find((t) => t.value === 'Level 1 +3.00')?.fill, resolveDrawingPaperTheme('dark', false).ink);
    } finally { dark.restore(); }
    const none = render(drawing(), 'front');
    try {
      assert.equal(none.texts.filter((t) => t.value.includes('Level')).length, 0);
      assert.equal(none.segs.filter((s) => s.y1 === -80).length, 0);
    } finally { none.restore(); }
  });
});
