/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * KHR_gaussian_splatting `sortingMethod: "cameraDistance"` orders splats back to
 * front by the length of the vector from the splat to the camera position. These
 * tests drive the installed (patched) `SplatRenderer`'s own visible-row and sort
 * code, with no GPU: only the CPU sort path runs.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { CommandEncoder, Device } from '@luma.gl/core';
import { SplatRenderer, sortSplatReferences, type SplatRendererProps, type SplatSortReference } from '@luma.gl/splats';
import { MathUtils } from './math.js';

/** The CPU sort internals the tests drive; the batches are stand-ins for GPU data. */
interface SortInternals {
  batches: unknown[];
  cachedReferences: unknown[][];
  getVisibleSplatReferences(): SplatSortReference[];
}

/**
 * Camera at the origin looking down -Z with a wide (120 degree) horizontal FOV.
 * Row 0 is on axis 10 m away. Row 1 is near the right frustum edge: 9 m along
 * the view axis (in front of row 0 by projected depth) but 17.5 m from the
 * camera (behind row 0 by camera distance). Row 2 is on axis 20 m away.
 */
const POSITIONS = new Float32Array([0, 0, -10, 15, 0, -9, 0, 0, -20]);
const CAMERA: [number, number, number] = [0, 0, 0];
/** Reverse-Z as the viewer draws it: 60 degree vertical FOV, aspect 3, so 120 degrees across. */
const PROJECTION = MathUtils.perspectiveReverseZ(Math.PI / 3, 3, 0.1, 1000).m;

function sortedRows(props: SplatRendererProps): number[] {
  const renderer = new SplatRenderer({ type: 'webgpu' } as unknown as Device, {
    modelViewProjectionMatrix: PROJECTION, cameraPosition: CAMERA, depthConvention: 'reverse', ...props,
  });
  const internals = renderer as unknown as SortInternals;
  const rows = POSITIONS.length / 3;
  internals.batches.push({
    length: rows, rowIndexBase: 0, sourceBatchIndex: 0,
    source: {
      positions: POSITIONS, scales: new Float32Array(rows * 3), rotations: new Float32Array(rows * 4),
      colors: new Float32Array(rows * 4).fill(1), opacities: new Float32Array(rows).fill(1),
    },
  });
  internals.cachedReferences.push([]);
  const references = internals.getVisibleSplatReferences();
  return sortSplatReferences(references, 'global').map((reference) => reference.rowIndex);
}

test('the edge splat is inside the frustum, near its right edge', () => {
  const ndcX = (PROJECTION[0] * POSITIONS[3]) / -POSITIONS[5]; // clip.w = -z_view
  assert.ok(ndcX > 0.9 && ndcX < 1, `ndc x ${ndcX}`);
});

test('projected depth (upstream default) draws the edge splat last although it is farther than row 0', () => {
  assert.deepEqual(sortedRows({}), [2, 0, 1]);
});

test('camera-distance sort follows KHR_gaussian_splatting cameraDistance, back to front', () => {
  const expected = [0, 1, 2].sort((left, right) => distance(right, CAMERA) - distance(left, CAMERA));
  assert.deepEqual(expected, [2, 1, 0]);
  assert.deepEqual(sortedRows({ sortMetric: 'camera-distance' }), expected);
});

test('camera-distance order does not depend on the depth convention', () => {
  assert.deepEqual(sortedRows({ sortMetric: 'camera-distance', depthConvention: 'standard' }), [2, 1, 0]);
});

test('camera-distance is measured from the camera position, not the origin', () => {
  const camera: [number, number, number] = [0, 0, -30];
  const expected = [0, 1, 2].sort((left, right) => distance(right, camera) - distance(left, camera));
  assert.deepEqual(expected, [1, 0, 2]);
  assert.deepEqual(sortedRows({ sortMetric: 'camera-distance', cameraPosition: camera }), expected);
});

test('a camera-position-only change re-sorts under camera-distance, and only then', () => {
  for (const [sortMetric, resorts] of [['camera-distance', 1], ['projected-depth', 0]] as const) {
    const renderer = new SplatRenderer({ type: 'webgpu' } as unknown as Device, { sortMetric });
    let sorts = 0;
    const internals = renderer as unknown as SortInternals & { rebuildDrawRuns(): void };
    internals.getVisibleSplatReferences = () => { sorts++; return []; };
    internals.rebuildDrawRuns = () => {};
    renderer.setProps({ cameraPosition: [1, 2, 3] });
    renderer.predraw({} as CommandEncoder); // no model yet, so only the CPU update runs
    assert.equal(sorts, resorts, sortMetric);
  }
});

function distance(row: number, camera: readonly [number, number, number]): number {
  const [x, y, z] = [POSITIONS[row * 3] - camera[0], POSITIONS[row * 3 + 1] - camera[1], POSITIONS[row * 3 + 2] - camera[2]];
  return Math.sqrt(x * x + y * y + z * z);
}
