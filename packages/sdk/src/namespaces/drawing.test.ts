/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * `bim.drawing.exportToSVG` option translation: SDK callers pass numeric
 * `scale` and `width`/`height` in mm, while `@ifc-lite/drawing-2d` expects
 * `DrawingScale` and `PaperSize`. Forwarding raw SDK options previously set
 * `scale.factor` to `undefined`, turning every SVG coordinate into `NaN` (`0`).
 */

import { describe, expect, it, vi } from 'vitest';
import type { Drawing2D } from '@ifc-lite/drawing-2d';
import { DrawingNamespace } from './drawing.js';

function sampleDrawing(): Drawing2D {
  return {
    config: {
      plane: { axis: 'z', position: 0, flipped: false },
      projectionDepth: 10,
      includeHiddenLines: true,
      creaseAngle: 30,
      scale: 100,
    },
    lines: [
      {
        line: { start: { x: 0, y: 0 }, end: { x: 5, y: 0 } },
        category: 'cut',
        visibility: 'visible',
        entityId: 1,
        ifcType: 'IfcWall',
        modelIndex: 0,
        depth: 0,
      },
    ],
    cutPolygons: [],
    projectionPolygons: [],
    bounds: { min: { x: 0, y: 0 }, max: { x: 5, y: 2 } },
    stats: {
      cutLineCount: 1,
      projectionLineCount: 0,
      hiddenLineCount: 0,
      silhouetteLineCount: 0,
      polygonCount: 0,
      totalTriangles: 0,
      processingTimeMs: 0,
    },
  };
}

function lineSpanX(svg: string): number {
  const match = /<line x1="([-\d.]+)" y1="([-\d.]+)" x2="([-\d.]+)" y2="([-\d.]+)"[^>]*data-entity-id="1"/.exec(svg);
  if (!match) throw new Error('Expected cut line for entity 1 in SVG output');
  return Math.abs(Number(match[3]) - Number(match[1]));
}

describe('DrawingNamespace.exportToSVG (#16140)', () => {
  it('translates numeric scale and mm width/height into paper size and true scaled line length', async () => {
    const drawing = sampleDrawing();
    const ns = new DrawingNamespace();

    const svg100 = await ns.exportToSVG(drawing, { width: 297, height: 210, scale: 100 });
    expect(svg100).toContain('width="297mm"');
    expect(svg100).toContain('height="210mm"');
    expect(svg100).toContain('viewBox="0 0 297 210"');
    // 5 m wall at 1:100 = 50 mm on paper (on main, numeric scale produced NaN -> 0 mm).
    expect(lineSpanX(svg100)).toBeCloseTo(50, 3);

    const svg50 = await ns.exportToSVG(drawing, { width: 297, height: 210, scale: 50 });
    expect(lineSpanX(svg50)).toBeCloseTo(100, 3);
  });

  it('warns with exact text when unsupported lineWeightFactor is set', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      const svg = await new DrawingNamespace().exportToSVG(sampleDrawing(), { lineWeightFactor: 2 });
      expect(lineSpanX(svg)).toBeCloseTo(50, 3);
      expect(warn).toHaveBeenCalledWith(
        '[bim.drawing.exportToSVG] lineWeightFactor is not supported by SVGExporter and has no effect.',
      );
    } finally {
      warn.mockRestore();
    }
  });
});
