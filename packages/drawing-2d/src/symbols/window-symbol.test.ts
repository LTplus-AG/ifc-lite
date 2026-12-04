/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { describe, expect, it } from 'vitest';
import { WindowSymbolGenerator } from './window-symbol.js';
import type { Line2D, Point2D, WindowPartitioningType } from '../types.js';

describe('WindowSymbolGenerator: TRIPLE_PANEL_LEFT / RIGHT divider', () => {
  const generator = new WindowSymbolGenerator();
  const center: Point2D = { x: 10, y: 5 };
  const width = 3;
  const thickness = 0.3;
  // Non-axis-aligned so a swapped basis or a sign flip on one axis cannot hide.
  const wallDir: Point2D = { x: 0.6, y: 0.8 };
  const perp: Point2D = { x: -0.8, y: 0.6 };

  const draw = (p: WindowPartitioningType): Line2D[] =>
    generator.generateSymbol(center, width, thickness, wallDir, perp, p).lines;

  // A divider is a line crossing the wall thickness: its direction is parallel to perp.
  const dividers = (lines: Line2D[]): Line2D[] =>
    lines.filter((l) => {
      const dx = l.end.x - l.start.x;
      const dy = l.end.y - l.start.y;
      const len = Math.hypot(dx, dy);
      return Math.abs(len - thickness) < 1e-9 && Math.abs(dx * wallDir.x + dy * wallDir.y) < 1e-9;
    });
  // Signed distance of the line's midpoint from the window centre along the wall.
  const along = (l: Line2D): number =>
    ((l.start.x + l.end.x) / 2 - center.x) * wallDir.x + ((l.start.y + l.end.y) / 2 - center.y) * wallDir.y;

  // The jamb lines at the two ends are also wall-thickness crossings; the divider is the extra one.
  const inner = (p: WindowPartitioningType): Line2D[] =>
    dividers(draw(p)).filter((l) => Math.abs(Math.abs(along(l)) - width / 2) > 1e-9);

  it('draws one full-thickness divider at one third from the left edge for TRIPLE_PANEL_LEFT', () => {
    const d = inner('TRIPLE_PANEL_LEFT');
    expect(d).toHaveLength(1);
    expect(along(d[0])).toBeCloseTo(-width / 2 + width / 3, 9);
  });

  it('draws it at one third from the right edge for TRIPLE_PANEL_RIGHT', () => {
    const d = inner('TRIPLE_PANEL_RIGHT');
    expect(d).toHaveLength(1);
    expect(along(d[0])).toBeCloseTo(width / 2 - width / 3, 9);
  });

  it('keeps the centre divider for TRIPLE_PANEL_TOP and TRIPLE_PANEL_BOTTOM', () => {
    for (const p of ['TRIPLE_PANEL_TOP', 'TRIPLE_PANEL_BOTTOM'] as const) {
      const d = inner(p);
      expect(d).toHaveLength(1);
      expect(along(d[0])).toBeCloseTo(0, 9);
    }
  });

  it('draws no divider for a SINGLE_PANEL window', () => {
    expect(inner('SINGLE_PANEL')).toHaveLength(0);
  });
});
