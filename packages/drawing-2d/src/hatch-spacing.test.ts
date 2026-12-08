/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Hatch spacing is a PAPER dimension: `HatchPattern.spacing` is in millimetres
 * on the printed sheet, so the line hatch (HatchGenerator, behind
 * `generateHatching`) and the SVG pattern fill (<pattern> defs) must both come
 * out at the same paper spacing at every drawing scale.
 */

import { describe, expect, it } from 'vitest';
import { HatchGenerator } from './hatch-generator.js';
import { exportToSVG } from './svg-exporter.js';
import { getHatchPattern } from './styles.js';
import { DEFAULT_SECTION_CONFIG, type Drawing2D, type DrawingPolygon } from './types.js';

/** A 4 m x 4 m cut (IfcWall hatch: 3 mm diagonal). */
const wallCut = (): DrawingPolygon => ({
  polygon: {
    outer: [
      { x: 0, y: 0 },
      { x: 4, y: 0 },
      { x: 4, y: 4 },
      { x: 0, y: 4 },
    ],
    holes: [],
  },
  entityId: 1,
  ifcType: 'IfcWall',
  modelIndex: 0,
  isCut: true,
});

const drawingAt = (scale: number): Drawing2D => ({
  config: { ...DEFAULT_SECTION_CONFIG, plane: { axis: 'y', position: 1, flipped: false }, scale },
  lines: [],
  cutPolygons: [wallCut()],
  projectionPolygons: [],
  bounds: { min: { x: 0, y: 0 }, max: { x: 4, y: 4 } },
  stats: {
    cutLineCount: 0,
    projectionLineCount: 0,
    hiddenLineCount: 0,
    silhouetteLineCount: 0,
    polygonCount: 1,
    totalTriangles: 0,
    processingTimeMs: 0,
  },
});

/** Smallest gap between distinct parallel lines, given as [x1,y1,x2,y2]. */
function minPerpendicularGap(lines: number[][]): number {
  const [x1, y1, x2, y2] = lines[0];
  const len = Math.hypot(x2 - x1, y2 - y1);
  const nx = -(y2 - y1) / len;
  const ny = (x2 - x1) / len;
  const offsets = lines.map(([ax, ay]) => ax * nx + ay * ny).sort((a, b) => a - b);
  let gap = Infinity;
  for (let i = 1; i < offsets.length; i++) {
    const d = offsets[i] - offsets[i - 1];
    if (d > 1e-6) gap = Math.min(gap, d);
  }
  return gap;
}

describe('hatch spacing is paper millimetres', () => {
  const documented = getHatchPattern('IfcWall').spacing;

  for (const scale of [50, 100]) {
    it(`line hatch lands ${documented} mm apart on paper at 1:${scale}`, () => {
      const { lines } = new HatchGenerator().generateHatch(wallCut(), scale);
      const modelGap = minPerpendicularGap(lines.map((l) => [l.line.start.x, l.line.start.y, l.line.end.x, l.line.end.y]));
      const paperMm = (modelGap * 1000) / scale;
      expect(paperMm).toBeCloseTo(documented, 3);
      // 4 m wall: dozens of lines at 3 mm on paper, not a couple.
      expect(lines.length).toBeGreaterThan(10);
    });

    it(`exported SVG hatches the cut with a ${documented} mm pattern tile at 1:${scale}`, () => {
      // The SVG hatches through the pattern fill alone (#12641), so its tile carries the spacing.
      const svg = exportToSVG(drawingAt(scale));
      const m = svg.match(/<pattern id="hatch-diagonal"[^>]*width="([\d.]+)"/);
      expect(Number(m?.[1])).toBeCloseTo(documented, 6);
      expect(svg).toContain('fill="url(#hatch-diagonal)"');
    });
  }
});
