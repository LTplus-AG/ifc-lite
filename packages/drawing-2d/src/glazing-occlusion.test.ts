/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * A translucent pane must not occlude in the hidden-line stage: what lies
 * behind glass (the far side of a frame, a mullion behind a glazed door) is
 * seen through it, so it is not drawn hidden.
 */

import { describe, it, expect } from 'vitest';
import { Drawing2DGenerator } from './drawing-generator.js';
import { box } from './drawing-stream.fixtures.test.js';
import type { DrawingLine, SectionConfig } from './types.js';

const GEN_OPTIONS = {
  useGPU: false,
  mergeLines: false,
  includeProjection: true,
  includeEdges: true,
  includeHiddenLines: true,
} as const;

const CONFIG: SectionConfig = {
  // Elevation: looking down -z from the cut at z = 0.
  plane: { axis: 'z', position: 0, flipped: false },
  projectionDepth: 20,
  projectionBelowDepth: 20,
  projectionAboveDepth: 0.001,
  includeHiddenLines: true,
  creaseAngle: 30,
  scale: 100,
};

const PANE = 1;
const MULLION = 2;

/**
 * A pane (face at view depth 3) with a mullion box whose front face is 5 cm
 * behind it, entirely inside the pane's outline.
 */
async function lines(paneAlpha: number): Promise<DrawingLine[]> {
  const generator = new Drawing2DGenerator();
  await generator.initialize();
  const drawing = await generator.generate(
    [
      box(PANE, [0, 0, -3.01], [10, 10, -3], { ifcType: 'IfcWindow', color: [0.6, 0.8, 0.9, paneAlpha] }),
      box(MULLION, [4.5, 1, -3.55], [5.5, 9, -3.05], { ifcType: 'IfcWindow', color: [0.6, 0.8, 0.9, 1] }),
    ],
    CONFIG,
    GEN_OPTIONS,
  );
  return drawing.lines;
}

const of = (all: DrawingLine[], id: number) =>
  all.filter((l) => l.category === 'projection' && l.entityId === id);

describe('hidden-line stage and translucent panes', () => {
  // Below OPAQUE_ALPHA (0.999) the pane is glass and the mullion shows through;
  // at or above it the pane occludes as before.
  it.each([
    [0.3, 'visible'],
    [0.998, 'visible'],
    [0.999, 'hidden'],
    [1, 'hidden'],
  ] as const)('pane alpha %s draws the mullion behind it %s', async (alpha, visibility) => {
    const all = await lines(alpha);
    const mullion = of(all, MULLION);
    expect(of(all, PANE).length).toBeGreaterThan(0);
    expect(mullion.length).toBeGreaterThan(0);
    expect(mullion.every((l) => l.visibility === visibility)).toBe(true);
  });
});
