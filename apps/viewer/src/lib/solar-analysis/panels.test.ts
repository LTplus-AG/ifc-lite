/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import assert from 'node:assert/strict';
import test from 'node:test';
import { evaluateLayout, optimise } from './reference/panels.js';
import type { PanelSpec, Surface } from './types.js';

function rectangle(x: number, y: number, w: number, h: number) {
  return [x, y, x + w, y, x + w, y + h, x, y, x + w, y + h, x, y + h];
}

function roof(key: string, width: number, height: number, ac: number[], triangles = rectangle(0, 0, width, height)): Surface {
  return {
    key, width, height, triangles, nx: ac.length, ny: 1, id: 1, model: 'model', guid: key, name: key,
    u: [1, 0, 0], v: [0, 0, 1], normal: [0, 1, 0], origin: [0, 0, 0],
    areas: ac.map(() => width * height / ac.length), values: { ac, hours: [], shadow: [] },
  };
}

const spec: PanelSpec = { count: 2, width: 2, height: 1, watts: 430, margin: 0, gap: 0 };

test('Fixed positions retain their footprint and weight AC by intersection area and rating', () => {
  const roofA = roof('roof', 4, 2, [100, 300]);
  const panel = { key: 'roof', x: 1.5, y: 0, width: 2, height: 1, energy: -1 };
  const scenario = { ...spec, watts: 860 };
  assert.deepEqual(evaluateLayout([roofA], scenario, [panel]), [{ ...panel, energy: 500 }]);
  assert.deepEqual(evaluateLayout([roof('roof', 4, 2, [0, 200])], scenario, [panel]), [{ ...panel, energy: 300 }]);
  assert.equal(panel.energy, -1);
});

test('Full-footprint containment detects an interior hole even when all four corners are on the roof', () => {
  const triangles = [
    ...rectangle(0, 0, 4, 0.8), ...rectangle(0, 1.2, 4, 0.8),
    ...rectangle(0, 0.8, 1.9, 0.4), ...rectangle(2.1, 0.8, 1.9, 0.4),
  ];
  const face = roof('roof', 4, 2, [100], triangles);
  const module = { key: 'roof', x: 1, y: 0.5, width: 2, height: 1, energy: 100 };
  assert.throws(() => evaluateLayout([face], spec, [module]), /footprint/);
  const nearHole = { ...module, x: 0.85, y: 0.6, width: 1, height: 0.8 };
  const smaller = { ...spec, width: 1, height: 0.8 };
  assert.equal(evaluateLayout([face], smaller, [nearHole]).length, 1);
  assert.throws(() => evaluateLayout([face], { ...smaller, margin: 0.1 }, [nearHole]), /footprint/);
});

test('Placement tries rotation, honors exclusions, pins, setbacks and spacing', () => {
  const faces = [roof('excluded', 10, 10, [1000]), roof('narrow', 1.2, 4.4, [100])];
  const constraints = { ...spec, margin: 0.1, gap: 0.2 };
  const pinned = { key: 'narrow', x: 0.1, y: 0.1, width: 1, height: 2, energy: -1 };
  const result = optimise(faces, constraints, ['excluded'], [pinned]);
  assert.equal(result.length, 2);
  assert.deepEqual(result[0], { ...pinned, energy: 100 });
  assert.ok(Math.abs(result[1].y - 2.3) < 1e-12);
  assert.deepEqual({ ...result[1], y: pinned.y }, { ...pinned, energy: 100 });
  assert.deepEqual(evaluateLayout(faces, constraints, result), result);
  assert.throws(() => evaluateLayout(faces, constraints, [pinned, { ...pinned, y: 2.2 }]), /gap/);
});

test('Optimisation ranks faces and bounds candidate generation before visiting the grid', () => {
  assert.equal(optimise([roof('dim', 4, 4, [20]), roof('sun', 4, 4, [200])], spec)
    .filter((panel) => panel.key === 'sun').length, 2);
  assert.throws(() => optimise([roof('huge', 10000, 10000, [20])], spec), /candidate budget/);
});

test('Placement does not treat missing AC data as zero', () => {
  const face = roof('roof', 4, 2, [100]);
  face.values.ac = [];
  assert.throws(() => optimise([face], spec), /no usable AC data/); // #13854
  delete face.values.ac;
  assert.throws(() => optimise([face], spec), /no usable AC data/); // #13854
  const panel = { key: 'roof', x: 0, y: 0, width: 2, height: 1, energy: 0 };
  assert.throws(() => evaluateLayout([face], spec, [panel]), /no usable AC data/);
});

test('A clipped final cell does not shift the grid under a fixed panel', () => {
  const face = roof('roof', 1.5, 1, [100, 400]);
  face.cellSize = 1;
  face.areas = [1, 0.5];
  const module = { key: 'roof', x: 0.5, y: 0, width: 1, height: 1, energy: 0 };
  const [scored] = evaluateLayout([face], { ...spec, width: 1 }, [module]);
  // The panel covers the last half metre of cell one and all of cell two.
  assert.equal(scored.energy, 250);
});

test('Overlapping footprints leave real openings uncovered (#13854)', () => {
  const panel = { key: 'roof', x: 0, y: 0, width: 2, height: 1, energy: 0 };
  const left = rectangle(0, 0, 1, 1);
  const right = rectangle(1, 0, 1, 1);
  const solid = roof('roof', 2, 1, [100], [...left, ...right, ...left]);
  const opening = roof('roof', 2, 1, [100], [...left, ...left]);
  assert.deepEqual(evaluateLayout([solid], spec, [panel]), [{ ...panel, energy: 100 }]);
  assert.throws(() => evaluateLayout([opening], spec, [panel]), /footprint/);
});

test('#13854 invalid AC in a covered cell is not a placement failure', () => {
  const face = roof('roof', 2, 1, [100, NaN]);
  assert.throws(() => optimise([face], spec), /no usable AC data/);
});

test('#13854 searches for a module between narrow roof extensions', () => {
  const face = roof('strip', 4, 1, [100], [
    ...rectangle(0, 0, 1, 0.2), ...rectangle(1, 0, 2, 1), ...rectangle(3, 0, 1, 0.2),
  ]);
  face.areas = [2.4];
  const result = optimise([face], { ...spec, count: 1 });
  assert.deepEqual(result.map(p => [p.x, p.y]), [[1, 0]]);
});

test('#13854 a high-yield offset must not prevent a full row', () => {
  const ac = Array.from({ length: 18 }, (_, i) => i >= 5 && i < 9 ? 100 : i >= 12 && i < 16 ? 90 : 0);
  const face = roof('strip', 9, 1, ac);
  const panels = optimise([face], { ...spec, count: 4 });
  assert.equal(panels.length, 4);
  assert.deepEqual(evaluateLayout([face], { ...spec, count: 4 }, panels), panels);
});

test('#13854 packs rows and columns between off-grid pins with clearance', () => {
  for (const vertical of [false, true]) {
    for (const gap of [0, 0.25]) {
      const span = 10 + 3 * gap;
      const face = roof('strip', vertical ? 1 : span, vertical ? span : 1, [100]);
      const settings = { ...spec, gap, count: 4 };
      const expected = [0, 1, 2, 3].map(i => 1 + i * (2 + gap));
      const pins = [expected[0], expected[3]].map(at => ({
        key: face.key, x: vertical ? 0 : at, y: vertical ? at : 0,
        width: vertical ? 1 : 2, height: vertical ? 2 : 1, energy: 0,
      }));
      const result = optimise([face], settings, [], pins);
      assert.deepEqual(result.map(p => vertical ? p.y : p.x).sort((a, b) => a - b), expected);
      assert.deepEqual(evaluateLayout([face], settings, result), result);
    }
  }
});

test('#13854 fills a square roof with mixed module orientations', () => {
  const face = roof('square', 3, 3, [100]);
  const settings = { ...spec, count: 4 };
  const layout = optimise([face], settings);
  assert.equal(layout.length, 4);
  assert.equal(new Set(layout.map(panel => panel.width)).size, 2);
  // Check every pair here, because the optimiser and evaluateLayout share one overlap test.
  layout.forEach((a, i) => layout.slice(i + 1).forEach(b => assert.ok(
    a.x + a.width <= b.x || b.x + b.width <= a.x || a.y + a.height <= b.y || b.y + b.height <= a.y,
    `${JSON.stringify(a)} overlaps ${JSON.stringify(b)}`)));
  assert.deepEqual(evaluateLayout([face], settings, layout), layout);
});

test('#14190 a panel edge that rounds past a cell boundary does not read the next cell', () => {
  const face = { ...roof('strip', 0.6, 0.3, [100, -1]), cellSize: 0.3 };
  const panel = { key: 'strip', x: 0.1, y: 0, width: 0.2, height: 0.3, energy: 0 };
  assert.ok(panel.x + panel.width > face.cellSize);
  const [placed] = evaluateLayout([face], { ...spec, width: 0.2, height: 0.3, count: 1 }, [panel]);
  assert.ok(Math.abs(placed.energy - 100) < 1e-9);
});

// #14190 follow-ups, mirrored in rust/solar/src/panels/tests_14190.rs.
const square = (size: number, count: number): PanelSpec => ({ count, width: size, height: size, watts: 430, margin: 0, gap: 0 });
const at = (x: number, y: number, size: number, energy: number) => ({ key: 'roof', x, y, width: size, height: size, energy });

test('#14190 one panel on an oversized uniform roof reaches its peak', () => {
  // 350 x 350 one-metre positions exceed the 100,000 candidate budget.
  assert.deepEqual(optimise([roof('roof', 350, 350, [100])], square(1, 1)), [at(0, 0, 1, 100)]);
  // With slack, the centred grid origin is probed first, as in the WASM engine.
  assert.deepEqual(optimise([roof('roof', 350.5, 350, [100])], square(1, 1)), [at(0.25, 0, 1, 100)]);
  // Smaller 250 x 250 uniform roof (exceeds budget only after diagonal offsets) also succeeds.
  assert.deepEqual(optimise([roof('roof', 250, 250, [100])], square(1, 1)), [at(0, 0, 1, 100)]);
  // Cumulative candidate overflow across roofs probes the second roof too, matching Rust.
  assert.deepEqual(
    optimise([roof('first', 150, 150, [50, 100]), roof('second', 200, 200, [150])], square(1, 1)),
    [{ key: 'second', x: 0, y: 0, width: 1, height: 1, energy: 150 }],
  );
  // Per-axis offset overflow: 40000 x 1 grid has 3 starts -> 120000 x offsets (> MAX_CANDIDATES).
  assert.deepEqual(optimise([roof('roof', 40_000.5, 1, [100])], square(1, 1)), [at(0.25, 0, 1, 100)]);
  assert.deepEqual(optimise([roof('roof', 1, 40_000.5, [100])], square(1, 1)), [at(0, 0.25, 1, 100)]);
  // Non-square panel: portrait origin misses a cutout, rotated origin fits at peak.
  const notched = roof('roof', 500, 500, [100], [
    ...rectangle(0, 0, 500, 1.5),
    ...rectangle(1.5, 1.5, 498.5, 498.5),
  ]);
  assert.deepEqual(
    optimise([notched], { count: 1, width: 1, height: 2, watts: 430, margin: 0, gap: 0 }),
    [{ key: 'roof', x: 0, y: 0, width: 2, height: 1, energy: 100 }],
  );
  // Earlier orientation overflows remaining budget, then later orientation enumerates a peak placement.
  const rectSpec = { count: 1, width: 1, height: 2, watts: 430, margin: 0, gap: 0 };
  assert.deepEqual(
    optimise([
      roof('a1', 49_990, 2, [100]),
      roof('a2', 49_990, 2, [100]),
      roof('b', 10, 3, [150], rectangle(0, 0, 10, 1)),
    ], rectSpec),
    [{ key: 'b', x: 0, y: 0, width: 2, height: 1, energy: 150 }],
  );
  // Rounding-aware peak comparison: (3 * 100.1) / 3 = 100.09999999999998 still reaches peak 100.1.
  const wideSpec = { count: 1, width: 3, height: 1, watts: 430, margin: 0, gap: 0 };
  const rounded = optimise([roof('roof', 999, 1000, new Array<number>(999).fill(100.1))], wideSpec);
  assert.equal(rounded.length, 1);
  assert.ok(Math.abs(rounded[0].energy - 100.1) < 1e-12);
});

test('#14190 oversized roofs without a peak probe keep the candidate budget', () => {
  assert.throws(() => optimise([roof('roof', 350, 350, [100])], square(1, 2)), /candidate budget/);
  // The origin lies in the weaker half.
  assert.throws(() => optimise([roof('roof', 350, 350, [50, 100])], square(1, 1)), /candidate budget/);
  assert.throws(() => optimise([roof('roof', 40_000.5, 1, [50, 100])], square(1, 1)), /candidate budget/);
  assert.throws(() => optimise([roof('roof', 40_000.5, 1, [100])], square(1, 2)), /candidate budget/);
  // Genuine small yield deficit (1e-6 relative) still rejects.
  const deficit = new Array<number>(999).fill(100);
  deficit[998] = 100.0001;
  assert.throws(
    () => optimise([roof('roof', 999, 1000, deficit)], { count: 1, width: 3, height: 1, watts: 430, margin: 0, gap: 0 }),
    /candidate budget/,
  );
  // Earlier orientation overflow + later enumeration that never reaches peak still rejects.
  const rectSpec = { count: 1, width: 1, height: 2, watts: 430, margin: 0, gap: 0 };
  const nonPeakStrip = {
    ...roof('b', 10, 3, [50, 150], rectangle(0, 0, 10, 1)),
    nx: 1, ny: 2,
  };
  assert.throws(
    () => optimise([roof('a1', 49_990, 2, [100]), roof('a2', 49_990, 2, [100]), nonPeakStrip], rectSpec),
    /candidate budget/,
  );
  // The origin is off the roof.
  const half = roof('roof', 350, 350, [100], rectangle(175, 0, 175, 350));
  assert.throws(() => optimise([half], square(1, 1)), /candidate budget/);
});

test('#14190 grid validation accepts the producer\'s rounded column count', () => {
  const check = (width: number, nx: number, cellSize: number) => evaluateLayout(
    [{ ...roof('roof', width, 0.1, new Array<number>(nx).fill(100)), cellSize }], square(0.1, 1), [at(0, 0, 0.1, 0)]);
  // 0.30000000000000004 / 0.1 rounds up to 3.0000000000000004, so nx = 4.
  const width = 0.1 + 0.2;
  assert.equal(Math.ceil(width / 0.1), 4);
  assert.ok(Math.abs(check(width, 4, 0.1)[0].energy - 100) < 1e-9);
  assert.throws(() => check(width, 3, 0.1), /Invalid grid/);
  assert.equal(check(0.3, 3, 0.1).length, 1);
  // A column past the face, or one short of it, stays invalid.
  assert.throws(() => check(1, 2, 1), /Invalid grid/);
  assert.throws(() => check(1.5, 1, 1), /Invalid grid/);
});

test('#14190 an overflowing setback area never fits an empty face', () => {
  const face = roof('roof', 3e155, 3e155, [100], []);
  const settings = { ...square(1e141, 1), margin: 1e155 };
  assert.throws(() => evaluateLayout([face], settings, [at(1e155, 1e155, 1e141, 0)]), /footprint/);
  assert.throws(() => optimise([face], settings), /candidate budget/);
});
