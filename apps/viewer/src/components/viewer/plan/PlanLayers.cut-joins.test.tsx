/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The plan-cut overlay strokes a joined cut by its outline, as the 2D drawing does (#13061): two walls of one
 * material meeting at a mitred L show no line along the mitre, and each wall keeps its own filled, pickable path.
 */

import '@/test/setup-dom.js';
import { afterEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type { MeshData } from '@ifc-lite/geometry';
import { Drawing2DGenerator, type SectionConfig } from '@ifc-lite/drawing-2d';
import { cleanup, render } from '@/test/render.js';
import { CutLayer } from './PlanLayers';
import { mapPlanDrawing } from './usePlanCut';

type XZ = [number, number];

/** A vertical prism over the convex plan `footprint` (x, z), from y = 0 to 3. */
function prism(expressId: number, footprint: XZ[], materialId: number): MeshData {
  const n = footprint.length;
  const positions = new Float32Array([...footprint.flatMap(([x, z]) => [x, 0, z]), ...footprint.flatMap(([x, z]) => [x, 3, z])]);
  const indices: number[] = [];
  for (let i = 1; i + 1 < n; i++) indices.push(0, i + 1, i, n, n + i, n + i + 1);
  for (let i = 0; i < n; i++) {
    const j = (i + 1) % n;
    indices.push(i, j, n + j, i, n + j, n + i);
  }
  return {
    expressId, ifcType: 'IfcWall', modelIndex: 0, positions, normals: new Float32Array(positions.length),
    indices: new Uint32Array(indices), color: [0.7, 0.7, 0.7, 1], materialId,
  } as MeshData;
}

const PLAN: SectionConfig = {
  plane: { axis: 'y', position: 1.5, flipped: false },
  projectionDepth: 3, includeHiddenLines: false, creaseAngle: 30, scale: 100,
};

/** Two 0.2 m walls of material 7 at an L, mitred along x = z, through the plan cut's own mapping. */
async function planOfL(likeCuts?: false) {
  const generator = new Drawing2DGenerator();
  await generator.initialize();
  try {
    const drawing = await generator.generate([
      prism(1, [[0, 0], [4, 0], [4, 0.2], [0.2, 0.2]], 7),
      prism(2, [[0, 0], [0.2, 0.2], [0.2, 4], [0, 4]], 7),
    ], PLAN, {
      useGPU: false, includeProjection: false, includeEdges: false, includeHiddenLines: false, mergeLines: false,
      ...(likeCuts === false ? { likeCuts } : {}),
    });
    return mapPlanDrawing(drawing, (x, z) => [x, z]);
  } finally {
    generator.dispose();
  }
}

/** Screen frame: 100 px per metre, y flipped about 1000, so the mitre x = z lies on screen x + y = 1000. */
const FIT = { scale: 100, offX: 0, offY: 1000 };

const onMitre = (p: number[]) => Math.abs(p[0] + p[1] - 1000) < 0.5 && p[0] > -0.5 && p[0] < 20.5;

/**
 * The stroked segments of the cut layer along the mitre: its lines, and its paths' runs. A path or line is stroked
 * unless it or a group round it says `stroke="none"`.
 */
function mitreStrokes(ui: HTMLElement): number {
  let n = 0;
  for (const line of ui.querySelectorAll('line')) {
    if (line.closest('[stroke="none"]')) continue;
    const a = [Number(line.getAttribute('x1')), Number(line.getAttribute('y1'))];
    const b = [Number(line.getAttribute('x2')), Number(line.getAttribute('y2'))];
    if (onMitre(a) && onMitre(b) && Math.abs(a[0] - b[0]) > 0.5) n++;
  }
  for (const path of ui.querySelectorAll('path')) {
    if (path.closest('[stroke="none"]')) continue;
    const runs = (path.getAttribute('d') ?? '').split('M').filter(Boolean);
    for (const run of runs) {
      const closed = run.includes('Z');
      const pts = [...run.replace('Z', '').matchAll(/(-?[\d.]+)[ ,](-?[\d.]+)/g)].map((m) => [Number(m[1]), Number(m[2])]);
      const segs = pts.slice(1).map((p, i) => [pts[i], p]);
      if (closed && pts.length > 2) segs.push([pts[pts.length - 1], pts[0]]);
      for (const [a, b] of segs) {
        if (onMitre(a) && onMitre(b) && Math.abs(a[0] - b[0]) > 0.5) n++;
      }
    }
  }
  return n;
}

describe('plan-cut overlay of like cuts joined at a mitre (#13061)', () => {
  afterEach(cleanup);

  it('strokes no line along the mitre, and keeps one filled path per wall', async () => {
    const plan = await planOfL();
    const ui = render(<svg><CutLayer fit={FIT} polygons={plan.polygons} lines={plan.lines} axes={[]} /></svg>);
    assert.deepEqual([...ui.querySelectorAll('[data-plan-entity]')].map((p) => p.getAttribute('data-plan-entity')).sort(), ['1', '2']);
    assert.equal(mitreStrokes(ui), 0);
    // The open runs meet at the outer corner: round caps close it, as in the 2D drawing.
    assert.equal(ui.querySelector('[data-plan-layer="cut-outline"]')?.getAttribute('stroke-linecap'), 'round');
  });

  it('strokes the mitre when the walls are drawn one by one', async () => {
    const plan = await planOfL(false);
    const ui = render(<svg><CutLayer fit={FIT} polygons={plan.polygons} lines={plan.lines} axes={[]} /></svg>);
    assert.ok(mitreStrokes(ui) > 0);
  });
});
