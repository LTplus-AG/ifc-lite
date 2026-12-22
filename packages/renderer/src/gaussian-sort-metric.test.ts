/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * KHR_gaussian_splatting `sortingMethod: "cameraDistance"` orders splats back to
 * front by the length of the vector from the splat to the camera position. These
 * tests drive the installed (patched) `SplatRenderer`'s own visible-row and sort
 * code, with no GPU: only the CPU sort path runs. Deferred from #12083.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { CommandEncoder, Device } from '@luma.gl/core';
import { SplatRenderer, sortSplatReferences, type SplatRendererProps, type SplatSortReference } from '@luma.gl/engine/splats';
import { MathUtils } from './math.js';
// Namespace import: the adapter's metric is what the viewer draws with, so the tests use exactly it.
import * as lumaBackend from './gaussian/gaussian-luma-backend.js';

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

/** The adapter's per-frame choice; undefined (projected depth) if the adapter does not choose. */
function metricFor(modelViewProjection: ArrayLike<number>): SplatRendererProps['sortMetric'] {
  return (lumaBackend as { sortMetricFor?: (matrix: ArrayLike<number>) => SplatRendererProps['sortMetric'] }).sortMetricFor?.(modelViewProjection);
}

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

test('the viewer sorts by KHR_gaussian_splatting cameraDistance, back to front', () => {
  // Distances 20, 17.5, 10. The depth convention only feeds projected depth, so it must not matter.
  const sortMetric = metricFor(PROJECTION);
  assert.equal(sortMetric, 'camera-distance');
  assert.deepEqual(sortedRows({ sortMetric }), [2, 1, 0]);
  assert.deepEqual(sortedRows({ sortMetric, depthConvention: 'standard' }), [2, 1, 0]);
});

test('camera-distance is measured from the camera position, not the origin', () => {
  // From z = -30: row 1 is 25.8 away, row 0 is 20, row 2 is 10.
  assert.deepEqual(sortedRows({ sortMetric: 'camera-distance', cameraPosition: [0, 0, -30] }), [1, 0, 2]);
});

test('an orthographic view keeps exact view-axis order, including splats behind the eye', () => {
  // Ortho near can be negative, so splats behind `cameraPosition` are drawn. Eye at z = -15,
  // looking down -Z: row 1 (z -9) is behind it, row 0 (z -10) too, row 2 (z -20) in front.
  // View-axis order is 2, 0, 1; distance from the eye (5, 16.2, 5) would draw row 1 first.
  const orthographic = MathUtils.orthographicReverseZ(-30, 30, -10, 10, -50, 50).m;
  const sortMetric = metricFor(orthographic);
  assert.equal(sortMetric, 'projected-depth');
  const cameraPosition: [number, number, number] = [0, 0, -15];
  assert.deepEqual(sortedRows({ sortMetric, modelViewProjectionMatrix: orthographic, cameraPosition }), [2, 0, 1]);
  assert.deepEqual(sortedRows({ sortMetric: 'camera-distance', modelViewProjectionMatrix: orthographic, cameraPosition }), [1, 0, 2]);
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
