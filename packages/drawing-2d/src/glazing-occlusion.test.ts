/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * A translucent pane must not occlude in the hidden-line stage: what lies
 * behind glass (the far side of a frame, a mullion behind a glazed door) is
 * seen through it, so it is not drawn hidden.
 */

import { describe, it, expect } from 'vitest';
import type { MeshData } from '@ifc-lite/geometry';
import { Drawing2DGenerator } from './drawing-generator.js';
import type { DrawingLine, SectionConfig } from './types.js';

const GEN_OPTIONS = {
  useGPU: false,
  mergeLines: false,
  includeProjection: true,
  includeEdges: true,
  includeHiddenLines: true,
} as const;

/** Axis-aligned box in world coordinates, wound outward. */
function box(
  expressId: number,
  ifcType: string,
  min: [number, number, number],
  max: [number, number, number],
  alpha: number,
): MeshData {
  const [x0, y0, z0] = min;
  const [x1, y1, z1] = max;
  const positions = new Float32Array([
    x0, y0, z0, x1, y0, z0, x1, y1, z0, x0, y1, z0,
    x0, y0, z1, x1, y0, z1, x1, y1, z1, x0, y1, z1,
  ]);
  const indices = new Uint32Array([
    0, 2, 1, 0, 3, 2, 4, 5, 6, 4, 6, 7, 0, 1, 5, 0, 5, 4,
    3, 7, 6, 3, 6, 2, 0, 4, 7, 0, 7, 3, 1, 2, 6, 1, 6, 5,
  ]);
  return {
    expressId,
    ifcType,
    modelIndex: 0,
    positions,
    normals: new Float32Array(positions.length),
    indices,
    color: [0.6, 0.8, 0.9, alpha],
  };
}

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
      box(PANE, 'IfcWindow', [0, 0, -3.01], [10, 10, -3], paneAlpha),
      box(MULLION, 'IfcWindow', [4.5, 1, -3.55], [5.5, 9, -3.05], 1),
    ],
    CONFIG,
    GEN_OPTIONS,
  );
  return drawing.lines;
}

const of = (all: DrawingLine[], id: number) =>
  all.filter((l) => l.category === 'projection' && l.entityId === id);

describe('hidden-line stage and translucent panes', () => {
  it('draws a mullion behind a transparent pane visible, and the pane itself too', async () => {
    const all = await lines(0.3);
    const mullion = of(all, MULLION);
    expect(mullion.length).toBeGreaterThan(0);
    expect(of(all, PANE).length).toBeGreaterThan(0);
    expect(mullion.every((l) => l.visibility === 'visible')).toBe(true);
  });

  it('still hides a mullion behind an opaque pane (no over-correction)', async () => {
    const all = await lines(1);
    const mullion = of(all, MULLION);
    expect(mullion.length).toBeGreaterThan(0);
    expect(mullion.every((l) => l.visibility === 'hidden')).toBe(true);
  });

  it('treats alpha just under the opaque threshold as glass and 0.999 as opaque', async () => {
    const nearlyOpaque = of(await lines(0.998), MULLION);
    expect(nearlyOpaque.length).toBeGreaterThan(0);
    expect(nearlyOpaque.every((l) => l.visibility === 'visible')).toBe(true);
    const opaque = of(await lines(0.999), MULLION);
    expect(opaque.every((l) => l.visibility === 'hidden')).toBe(true);
  });
});
