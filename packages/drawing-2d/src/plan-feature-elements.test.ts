/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { describe, it, expect } from 'vitest';
import { generateFloorPlan } from './drawing-generator.js';
import { exportToSVG } from './svg-exporter.js';
import { exportToDXF } from './dxf-exporter.js';
import { box } from './drawing-stream.fixtures.test.js';

// A 6 m wall and a void box through it. Issue #12561: the cut stage drew the void.
const wall = box(1, [0, 0, -0.1], [6, 2.7, 0]);
const voidOf = (expressId: number, ifcType: string) => box(expressId, [1, 0, -0.15], [2, 2.1, 0.05], { ifcType });
const options = { useGPU: false, includeHiddenLines: true, includeProjection: true } as const;

describe('a headless floor plan draws no feature elements (#12561)', () => {
  for (const ifcType of ['IfcOpeningElement', 'IfcOpeningStandardCase', 'IfcVoidingFeature']) {
    it(`leaves ${ifcType} out of the cut polygons, lines, SVG and DXF`, async () => {
      const plain = await generateFloorPlan([wall], 1.2, options);
      const drawing = await generateFloorPlan([wall, voidOf(2, ifcType)], 1.2, options);
      expect(drawing.cutPolygons.map((p) => p.entityId)).toEqual([1]);
      expect(drawing.lines.filter((l) => l.entityId === 2)).toEqual([]);
      expect(exportToSVG(drawing)).not.toContain('data-entity-id="2"');
      // Same drawing as without the void: the wall's cut and its hidden-line state are untouched.
      expect(drawing.lines).toEqual(plain.lines);
      expect(exportToDXF(drawing, {} as never)).toBe(exportToDXF(plain, {} as never));
    });
  }
});
