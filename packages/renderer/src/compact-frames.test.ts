/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type { MeshData } from '@ifc-lite/geometry';
import { pageFrame } from './compact-frames.js';

type Vec3 = [number, number, number];

describe('pageFrame (#11907)', () => {
  const mesh = { modelIndex: 0 } as MeshData;
  const window: Vec3 = [-16 * 1024, -16 * 1024, -16 * 1024];

  it('is the model\'s shared bucket frame on the 2^-9 lattice', () => {
    const frame: Vec3 = [3.5, 1 / 512, -2];
    assert.deepEqual(pageFrame(new Map([[0, frame]]), mesh, window, 2 ** -10), frame);
    assert.deepEqual(pageFrame(new Map([[0, frame]]), mesh, window, 2 ** -14), frame);
  });

  it('is the model\'s own frame while it has no shared one, for a window within the bucket path\'s reach', () => {
    assert.deepEqual(pageFrame(new Map(), mesh, window, 2 ** -10), [0, 0, 0]);
    const far: Vec3 = [2000 * 1024, 0, 0];
    assert.equal(pageFrame(new Map(), mesh, far, 2 ** -10), undefined, 'past MODEL_FRAME_REACH: the store origin');
    const farther: Vec3 = [10_000 * 1024, 0, 0];
    assert.equal(pageFrame(new Map([[1, [0, 0, 0]]]), { modelIndex: 1 } as MeshData, farther, 2 ** -10), undefined, 'a shared frame past 2^23 steps from the window');
  });

  it('is undefined off the lattice or past the exact f32 range of the page window', () => {
    assert.equal(pageFrame(new Map([[0, [1 / 1024, 0, 0]]]), mesh, window, 2 ** -10), undefined, 'an authored (#6515) frame off the lattice');
    assert.equal(pageFrame(new Map([[0, [0, 0, 600]]]), mesh, window, 2 ** -14), undefined, '616 m from the window at 2^-14: past 2^23 steps');
    assert.deepEqual(pageFrame(new Map([[0, [0, 0, 600]]]), mesh, window, 2 ** -10), [0, 0, 600], 'the same offset is in range at 2^-10');
  });
});
