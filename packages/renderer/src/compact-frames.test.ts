/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type { MeshData } from '@ifc-lite/geometry';
import { pageFrame } from './compact-frames.js';
import { MODEL_FRAME_REACH } from './scene-precision.js';

type Vec3 = [number, number, number];

/** A compact mesh of model `modelIndex` whose row box (f64, `origin + position`) is `box`; its geometry is never read. */
function paged(box: number[], modelIndex = 0): MeshData {
  return { modelIndex, compact: { payload: { bounds: new Float64Array(box) }, row: 0 } } as unknown as MeshData;
}

describe('pageFrame (#11907)', () => {
  const mesh = paged([1, 2, 3, 4, 5, 6]);
  const window: Vec3 = [-16 * 1024, -16 * 1024, -16 * 1024];

  it('is the model\'s shared bucket frame on the 2^-9 lattice', () => {
    const frame: Vec3 = [3.5, 1 / 512, -2];
    assert.deepEqual(pageFrame(new Map([[0, frame]]), mesh, window, 2 ** -10), frame);
    assert.deepEqual(pageFrame(new Map([[0, frame]]), mesh, window, 2 ** -14), frame);
  });

  it('is the model\'s own frame while it has none, for a mesh within reach, and records it for the buckets', () => {
    const shared = new Map<number, Vec3>();
    assert.deepEqual(pageFrame(shared, mesh, window, 2 ** -10), [0, 0, 0]);
    assert.deepEqual(shared.get(0), [0, 0, 0], 'a later far f32 batch draws in it too, not in a frame of its own');
    const far = paged([1500, 0, 0, 1501, 1, 1]);
    const empty = new Map<number, Vec3>();
    assert.equal(pageFrame(empty, far, [1500 * 1024, 0, 0], 2 ** -10), undefined, 'past MODEL_FRAME_REACH: the store origin');
    assert.equal(empty.size, 0, 'nothing recorded');
    const farther: Vec3 = [10_000 * 1024, 0, 0];
    assert.equal(pageFrame(new Map([[1, [0, 0, 0]]]), paged([1e4, 0, 0, 1e4 + 1, 1, 1], 1), farther, 2 ** -10), undefined, 'a shared frame past 2^23 steps from the window');
  });

  it('judges the mesh box against MODEL_FRAME_REACH, as the bucket path judges a compact mesh', () => {
    const at = (lo: number, hi: number) => paged([lo, 0, 0, hi, 1, 1]);
    assert.deepEqual(pageFrame(new Map(), at(MODEL_FRAME_REACH - 1, MODEL_FRAME_REACH), [1000 * 1024, 0, 0], 2 ** -10), [0, 0, 0]);
    assert.equal(pageFrame(new Map(), at(MODEL_FRAME_REACH - 1, MODEL_FRAME_REACH + 2 ** -10), [1000 * 1024, 0, 0], 2 ** -10), undefined, 'one step past it');
    assert.deepEqual(pageFrame(new Map(), at(-MODEL_FRAME_REACH, -MODEL_FRAME_REACH + 1), [-MODEL_FRAME_REACH * 1024, 0, 0], 2 ** -10), [0, 0, 0], 'the far side');
  });

  it('is undefined off the lattice or past the exact f32 range of the page window', () => {
    assert.equal(pageFrame(new Map([[0, [1 / 1024, 0, 0]]]), mesh, window, 2 ** -10), undefined, 'an authored (#6515) frame off the lattice');
    assert.equal(pageFrame(new Map([[0, [0, 0, 600]]]), mesh, window, 2 ** -14), undefined, '616 m from the window at 2^-14: past 2^23 steps');
    assert.deepEqual(pageFrame(new Map([[0, [0, 0, 600]]]), mesh, window, 2 ** -10), [0, 0, 600], 'the same offset is in range at 2^-10');
  });
});
