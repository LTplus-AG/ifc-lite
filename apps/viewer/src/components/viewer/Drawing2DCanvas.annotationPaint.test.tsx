/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * #12726 review: how the canvas paints authored annotations.
 *
 * - A label is anchored by the rule the SVG and DXF exports use: "top-middle"
 *   and "bottom-middle" centre on the anchor (the canvas read `center`, never
 *   `middle`, and drew them left-aligned), a bottom edge is the text box's
 *   bottom, not the baseline.
 * - A hatch draws wherever the region sits on screen (its lines were centred
 *   on the screen origin, so a region far from it lost every stroke to the
 *   clip), and the colour IFC puts behind the lines is painted under them.
 */

import '@/test/setup-dom.js';
import { installLayout } from '@/test/dom-layout.js';
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { GraphicOverrideEngine } from '@ifc-lite/drawing-2d';
import type { Drawing2D } from '@ifc-lite/drawing-2d';
import { Drawing2DCanvas } from './Drawing2DCanvas.js';
import type { CachedSheetTransform } from '@/lib/drawing/sheet-geometry-key.js';
import type { AnnotationFill2D, AnnotationText2D } from '@/lib/overlay-parse/symbolic-shapes';

installLayout();

type Pt = [number, number];
interface Recorded {
  texts: Array<{ text: string; align: unknown; baseline: unknown }>;
  /** Path points of each `beginPath ... fill|stroke|clip` run, in call order. */
  ops: Array<{ op: string; fillStyle: unknown; points: Pt[] }>;
}

function installCanvasStub(): { rec: Recorded; restore: () => void } {
  const rec: Recorded = { texts: [], ops: [] };
  const state: Record<string, unknown> = {};
  let path: Pt[] = [];
  const ctx = new Proxy({}, {
    get(_t, prop) {
      if (prop === 'measureText') return (text: string) => ({ width: String(text).length * 7 });
      if (prop === 'canvas') return { width: 800, height: 600 };
      if (typeof prop === 'string' && prop in state) return state[prop];
      return (...args: unknown[]) => {
        switch (prop) {
          case 'beginPath': path = []; break;
          case 'moveTo': case 'lineTo': path.push([Number(args[0]), Number(args[1])]); break;
          case 'fill': case 'stroke': case 'clip':
            rec.ops.push({ op: String(prop), fillStyle: state.fillStyle, points: path.slice() }); break;
          case 'fillText': rec.texts.push({ text: String(args[0]), align: state.textAlign, baseline: state.textBaseline }); break;
        }
        return undefined;
      };
    },
    set(_t, prop, value) { state[String(prop)] = value; return true; },
  }) as unknown as CanvasRenderingContext2D;
  const original = HTMLCanvasElement.prototype.getContext;
  HTMLCanvasElement.prototype.getContext = ((kind: string) => (kind === '2d' ? ctx : null)) as unknown as typeof HTMLCanvasElement.prototype.getContext;
  return { rec, restore: () => { HTMLCanvasElement.prototype.getContext = original; } };
}

const DRAWING: Drawing2D = {
  config: { plane: { axis: 'y', position: 0, flipped: false }, projectionDepth: 10, includeHiddenLines: true, creaseAngle: 30, scale: 100 },
  lines: [], cutPolygons: [], projectionPolygons: [],
  bounds: { min: { x: 0, y: 0 }, max: { x: 10, y: 10 } },
  stats: { cutLineCount: 0, projectionLineCount: 0, hiddenLineCount: 0, silhouetteLineCount: 0, polygonCount: 0, totalTriangles: 0, processingTimeMs: 0 },
};

function render(texts: AnnotationText2D[], fills: AnnotationFill2D[]): Recorded {
  const stub = installCanvasStub();
  const container = document.createElement('div');
  document.body.appendChild(container);
  let root: Root | null = null;
  const cachedSheetTransformRef: React.MutableRefObject<CachedSheetTransform | null> = { current: null };
  try {
    act(() => {
      root = createRoot(container);
      root.render(
        <Drawing2DCanvas
          drawing={DRAWING}
          transform={{ x: 0, y: 0, scale: 10 }}
          showHiddenLines={false}
          overrideEngine={new GraphicOverrideEngine()}
          overridesEnabled={false}
          entityColorMap={new Map()}
          useIfcMaterials={false}
          sectionAxis="down"
          sheetEnabled={false}
          activeSheet={null}
          cachedSheetTransformRef={cachedSheetTransformRef}
          ifcAnnotationTexts={texts}
          ifcAnnotationFills={fills}
        />,
      );
    });
    return stub.rec;
  } finally {
    act(() => { root?.unmount(); });
    container.remove();
    stub.restore();
  }
}

const text = (content: string, alignment: string): AnnotationText2D => ({
  x: 5, y: 5, dirX: 1, dirY: 0, height: 0.5, content, alignment, ownerId: 1,
});

describe('Drawing2DCanvas anchors annotation text like the exports (#12726)', () => {
  it('maps each IFC BoxAlignment to the same anchor the SVG and DXF use', () => {
    const rec = render([
      text('TM', 'top-middle'), text('BM', 'bottom-middle'), text('BL', 'bottom-left'),
      text('C', 'center'), text('L', 'left'), text('TR', 'top-right'),
    ], []);
    const got = Object.fromEntries(rec.texts.map((t) => [t.text, `${String(t.align)}/${String(t.baseline)}`]));
    assert.deepEqual(got, {
      TM: 'center/top', BM: 'center/bottom', BL: 'left/bottom', C: 'center/middle', L: 'left/alphabetic', TR: 'right/top',
    });
  });
});

describe('Drawing2DCanvas paints hatched fills (#12726)', () => {
  const hatched = (x0: number, y0: number, background?: [number, number, number, number]): AnnotationFill2D => ({
    points: Float32Array.from([x0, y0, x0 + 4, y0, x0 + 4, y0 + 4, x0, y0 + 4]),
    holesOffsets: new Uint32Array(0),
    color: [1, 0, 0, 1],
    styleKind: 'hatch',
    ownerId: 7,
    hatching: { spacing: 1, angle: 0, angleSecondary: null, lineWidth: 0, background },
  });

  for (const [name, x0, y0] of [['near the origin', 1, 1], ['far from the origin', 100, 80]] as const) {
    it(`draws hatch strokes across a region ${name}`, () => {
      const rec = render([], [hatched(x0, y0)]);
      const clipAt = rec.ops.findIndex((o) => o.op === 'clip');
      assert.ok(clipAt >= 0, 'a hatch is clipped to its region');
      const region = rec.ops[clipAt].points;
      const strokes = rec.ops.slice(clipAt + 1).find((o) => o.op === 'stroke');
      assert.ok(strokes && strokes.points.length >= 4, 'hatch lines were drawn');
      const [minX, maxX] = [Math.min(...region.map((p) => p[0])), Math.max(...region.map((p) => p[0]))];
      // Horizontal hatch: each stroke must span the region's whole width.
      for (let i = 0; i + 1 < strokes.points.length; i += 2) {
        const xs = [strokes.points[i][0], strokes.points[i + 1][0]].sort((a, b) => a - b);
        assert.ok(xs[0] <= minX && xs[1] >= maxX, `stroke ${xs} misses the region ${minX}..${maxX}`);
      }
    });
  }

  it('paints the background colour under the lines', () => {
    const rec = render([], [hatched(1, 1, [0, 0, 1, 1])]);
    const bg = rec.ops.findIndex((o) => o.op === 'fill' && o.fillStyle === '#0000ff');
    const clipAt = rec.ops.findIndex((o) => o.op === 'clip');
    assert.ok(bg >= 0, 'the background fill was painted');
    assert.ok(bg < clipAt, 'and before the clip the lines go under');
  });

  it('paints no background when the style has none', () => {
    const rec = render([], [hatched(1, 1)]);
    assert.equal(rec.ops.filter((o) => o.op === 'fill').length, 0);
  });
});
