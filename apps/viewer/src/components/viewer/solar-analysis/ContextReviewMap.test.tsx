/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import '@/test/setup-dom.js';
import assert from 'node:assert/strict';
import { afterEach, test, type TestContext } from 'node:test';
import { cleanup, click, render, type } from '@/test/render.js';
import type { Building, ContextView, Snapshot } from '@/lib/solar-analysis/surroundings-types';
import type { Site } from '@/lib/solar-analysis/types';
import { ContextReview } from './ContextReview';
import { ContextReviewMap } from './ContextReviewMap';

const site: Site = {
  latitude: 52.37297,
  longitude: 4.89292,
  zone: 'Europe/Amsterdam',
  north: [0, 0, -1],
  east: [1, 0, 0],
};

function makeSnapshot(radius = 1000, terrainRadius = 2000, excluded: string[] = []): Snapshot {
  const size = 9;
  const step = terrainRadius / Math.floor(size / 2);
  return {
    latitude: site.latitude,
    longitude: site.longitude,
    acquired: '2026-12-26T12:00:00.000Z',
    osm: '{"elements":[]}',
    hash: 'test-hash',
    terrain: {
      near: { size, step, heights: Array<number>(size * size).fill(0) },
      far: { size: 3, step: 500, heights: Array<number>(9).fill(0) },
      elevation: 0,
      attribution: '',
    },
    settings: {
      origin: [0, 0, 0],
      radius,
      terrainRadius,
      horizonRadius: 50_000,
      excluded,
      overrides: {},
    },
  };
}

/** A rectangular prism mesh matching rust/solar/src/buildings/mesh.rs: 2 roof + 8 vertical wall triangles. */
function prismTriangles(x0: number, z0: number, x1: number, z1: number, height: number): number[] {
  const b00 = [x0, 0, z0];
  const b10 = [x1, 0, z0];
  const b11 = [x1, 0, z1];
  const b01 = [x0, 0, z1];
  const t00 = [x0, height, z0];
  const t10 = [x1, height, z0];
  const t11 = [x1, height, z1];
  const t01 = [x0, height, z1];
  return [
    // Two horizontal roof triangles (intentionally mixed windings).
    ...t00, ...t10, ...t11,
    ...t00, ...t01, ...t11,
    // Eight vertical wall triangles (each has zero projected area in XZ).
    ...b00, ...b10, ...t10, ...b00, ...t10, ...t00,
    ...b10, ...b11, ...t11, ...b10, ...t11, ...t10,
    ...b11, ...b01, ...t01, ...b11, ...t01, ...t11,
    ...b01, ...b00, ...t00, ...b01, ...t00, ...t01,
  ];
}

interface RecordedFill {
  fillStyle: string;
  triangles: number;
  points: Array<[number, number]>;
}

function mock2dCanvas(t: TestContext) {
  const buildingFills: RecordedFill[] = [];
  const allFills: RecordedFill[] = [];
  let fillRects = 0;
  let drawCalls = 0;
  let fillStyle = '';
  let currentSubpaths = 0;
  let currentPoints: Array<[number, number]> = [];

  const ctx = {
    get fillStyle() { return fillStyle; },
    set fillStyle(value: string) { fillStyle = value; },
    strokeStyle: '',
    lineWidth: 1,
    clearRect() { drawCalls++; },
    fillRect() { fillRects++; },
    beginPath() {
      currentSubpaths = 0;
      currentPoints = [];
    },
    moveTo(x: number, y: number) {
      currentSubpaths++;
      currentPoints.push([x, y]);
    },
    lineTo(x: number, y: number) {
      currentPoints.push([x, y]);
    },
    closePath() {},
    fill() {
      const entry: RecordedFill = { fillStyle, triangles: currentSubpaths, points: currentPoints };
      allFills.push(entry);
      if (fillStyle === '#9a3412') buildingFills.push(entry);
    },
    stroke() {},
  };

  const context = ctx as unknown as CanvasRenderingContext2D;
  t.mock.method(HTMLCanvasElement.prototype, 'getContext', (kind: string) => (kind === '2d' ? context : null));
  return {
    buildingFills,
    allFills,
    get fillRects() { return fillRects; },
    get drawCalls() { return drawCalls; },
  };
}

function button(root: HTMLElement, label: string) {
  return [...root.querySelectorAll('button')].find(el => el.textContent?.trim() === label);
}

afterEach(() => {
  cleanup();
});

// Regression tests for PR #15451: large-area Solar review map culling, bounded fill batching, and list memoization.
test('ContextReviewMap skips zero-area vertical wall triangles and off-canvas buildings while keeping positive winding', t => {
  const canvas = mock2dCanvas(t);
  const view: ContextView = {
    observerHeight: 3.5,
    horizon: [0, 0, 0, 0],
    roofs: [],
    buildings: [
      {
        key: 'way/in-view',
        name: 'In view',
        height: 15,
        estimated: false,
        duplicate: false,
        triangles: prismTriangles(10, -20, 30, 0, 15),
      },
      {
        key: 'way/off-canvas',
        name: 'Far outside radius',
        height: 12,
        estimated: false,
        duplicate: false,
        triangles: prismTriangles(1500, 1500, 1520, 1520, 12),
      },
      {
        key: 'way/excluded',
        name: 'Excluded',
        height: 10,
        estimated: false,
        duplicate: false,
        triangles: prismTriangles(-30, -30, -10, -10, 10),
      },
      {
        key: 'way/duplicate',
        name: 'Duplicate',
        height: 10,
        estimated: false,
        duplicate: true,
        triangles: prismTriangles(-60, -60, -40, -40, 10),
      },
    ],
  };

  const root = render(<ContextReviewMap view={view} snapshot={makeSnapshot(1000, 2000, ['way/excluded'])} site={site} />);

  // Only the 2 horizontal roof triangles of way/in-view should be emitted (8 vertical wall triangles
  // and the off-canvas, excluded, and duplicate buildings are all skipped).
  assert.equal(canvas.buildingFills.length, 1);
  assert.equal(canvas.buildingFills[0].triangles, 2);
  // Off-canvas terrain cells outside ±1000 m are culled (25 of 81 cells intersect [0, 512]).
  assert.ok(canvas.fillRects < 81, `expected off-canvas terrain culling, drew ${canvas.fillRects} rects`);

  // Every emitted triangle must have strictly positive projected winding for union fill.
  const pts = canvas.buildingFills[0].points;
  assert.equal(pts.length, 6);
  for (let i = 0; i < pts.length; i += 3) {
    const [a, b, c] = [pts[i], pts[i + 1], pts[i + 2]];
    const winding = (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);
    assert.ok(winding > 0, `expected positive winding, got ${winding}`);
  }

  // Switching to terrain overview (±2000 m) brings the 1500 m building onto the canvas (2 + 2 = 4 roof tris).
  const toggle = root.querySelector('input[type="checkbox"], button[role="checkbox"]');
  assert.ok(toggle);
  click(toggle);
  const lastFill = canvas.buildingFills.at(-1);
  assert.equal(lastFill?.triangles, 4);
});

test('ContextReviewMap splits large dense areas into bounded fill batches instead of one monolithic path', t => {
  const canvas = mock2dCanvas(t);
  const buildings: Building[] = [];
  // 1,200 buildings x (2 roof + 8 wall) = 12,000 triangles, 2,400 visible roof triangles.
  for (let i = 0; i < 1200; i++) {
    const col = i % 40;
    const row = Math.floor(i / 40);
    const x = -800 + col * 40;
    const z = -600 + row * 40;
    buildings.push({
      key: `way/${i}`,
      name: `Building ${i}`,
      height: 12,
      estimated: i % 5 === 0,
      duplicate: false,
      triangles: prismTriangles(x, z, x + 20, z + 20, 12),
    });
  }
  const view: ContextView = {
    observerHeight: 3.5,
    horizon: [0, 0, 0, 0],
    roofs: [],
    buildings,
  };

  render(<ContextReviewMap view={view} snapshot={makeSnapshot(1000, 2000)} site={site} />);

  const totalRendered = canvas.buildingFills.reduce((sum, fill) => sum + fill.triangles, 0);
  assert.equal(totalRendered, 2400);
  assert.ok(canvas.buildingFills.length > 1, `expected batched fills, got ${canvas.buildingFills.length}`);
  for (const fill of canvas.buildingFills) {
    assert.ok(fill.triangles > 0 && fill.triangles <= 512, `batch exceeded 512 triangles: ${fill.triangles}`);
  }
});

test('ContextReviewMap caps batch size inside a single giant building mesh', t => {
  const canvas = mock2dCanvas(t);
  const giantTriangles: number[] = [];
  for (let i = 0; i < 900; i++) {
    const x = -200 + (i % 30) * 10;
    const z = -200 + Math.floor(i / 30) * 10;
    giantTriangles.push(x, 10, z, x + 8, 10, z, x + 8, 10, z + 8);
  }
  const view: ContextView = {
    observerHeight: 3.5,
    horizon: [0, 0, 0, 0],
    roofs: [],
    buildings: [{
      key: 'relation/giant',
      name: 'Giant complex',
      height: 10,
      estimated: false,
      duplicate: false,
      triangles: giantTriangles,
    }],
  };

  render(<ContextReviewMap view={view} snapshot={makeSnapshot(1000, 2000)} site={site} />);

  assert.equal(canvas.buildingFills.reduce((sum, fill) => sum + fill.triangles, 0), 900);
  assert.ok(canvas.buildingFills.length >= 2, `expected giant building to split, got ${canvas.buildingFills.length}`);
  for (const fill of canvas.buildingFills) {
    assert.ok(fill.triangles <= 512, `giant building batch exceeded 512 triangles: ${fill.triangles}`);
  }
});

test('ContextReview paginates and searches a large building list without redrawing the map', t => {
  const canvas = mock2dCanvas(t);
  const buildings: Building[] = Array.from({ length: 120 }, (_, i) => ({
    key: `relation/${3581100 + i}`,
    name: i === 87 ? 'Courtyard hall' : `Building ${i}`,
    height: 18.3,
    estimated: i % 10 === 0,
    duplicate: false,
    triangles: prismTriangles(-100 + (i % 12) * 15, -100 + Math.floor(i / 12) * 15, -90 + (i % 12) * 15, -90 + Math.floor(i / 12) * 15, 18.3),
  }));
  const view: ContextView = {
    observerHeight: 3.5,
    horizon: [0, 0, 0, 0],
    roofs: [],
    buildings,
  };

  const root = render(<ContextReview view={view} snapshot={makeSnapshot(1000, 2000)} site={site} revise={() => {}} />);

  assert.equal(canvas.drawCalls, 1);
  assert.match(root.textContent ?? '', /1 \/ 4/);

  click(button(root, '→')!);
  assert.match(root.textContent ?? '', /2 \/ 4/);
  assert.equal(canvas.drawCalls, 1, 'pagination must not trigger a canvas redraw');

  const searchInput = root.querySelector<HTMLInputElement>('input[type="search"]');
  assert.ok(searchInput);
  type(searchInput, '3581187');
  assert.match(root.textContent ?? '', /Courtyard hall/);
  assert.equal(canvas.drawCalls, 1, 'filtering the list must not trigger a canvas redraw');
});
