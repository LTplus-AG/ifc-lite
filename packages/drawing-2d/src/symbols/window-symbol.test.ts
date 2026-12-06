/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { describe, expect, it } from 'vitest';
import { WindowSymbolGenerator } from './window-symbol.js';
import type { Line2D } from '../types.js';

// #12634: IFC4.3 IfcWindowTypePartitioningEnum TRIPLE_PANEL_LEFT/RIGHT put one tall panel beside
// two stacked ones, so a full-height vertical divider crosses the wall at every cut height.
describe('WindowSymbolGenerator: TRIPLE_PANEL_LEFT / TRIPLE_PANEL_RIGHT dividers (#12634)', () => {
  const generator = new WindowSymbolGenerator();
  const center = { x: 3, y: 2 };
  const wall = { x: 1, y: 0 };
  const across = { x: 0, y: 1 };
  const thickness = 0.3;
  /** Lines across the wall strictly between the jambs. */
  const dividers = (lines: Line2D[]) =>
    lines.filter((l) => Math.abs(l.start.x - l.end.x) < 1e-9 && Math.abs(l.start.x - center.x) < 0.5 - 1e-6);

  for (const partitioning of ['TRIPLE_PANEL_LEFT', 'TRIPLE_PANEL_RIGHT'] as const) {
    it(`${partitioning} draws one divider through the wall thickness`, () => {
      const result = generator.generateSymbol(center, 1, thickness, wall, across, partitioning);
      const found = dividers(result.lines);
      expect(found).toHaveLength(1);
      expect(Math.abs(found[0].start.y - found[0].end.y)).toBeCloseTo(thickness, 9);
      expect(found[0].start.x).toBeCloseTo(center.x, 9);
    });
  }

  it('SINGLE_PANEL still has no divider', () => {
    expect(dividers(generator.generateSymbol(center, 1, thickness, wall, across, 'SINGLE_PANEL').lines)).toEqual([]);
  });
});
