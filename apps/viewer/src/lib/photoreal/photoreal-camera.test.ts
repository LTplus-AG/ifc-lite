/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { orthoPullback } from './photoreal-camera';
import { PhotorealCamera } from './photoreal-projection';

const box = { min: [-10, -10, -10] as [number, number, number], max: [10, 10, 10] as [number, number, number] };
const down: [number, number, number] = [0, -1, 0];

describe('orthoPullback (#12386)', () => {
  it('keeps an ortho camera that already sees the whole model where it is', () => {
    assert.equal(orthoPullback([0, 100, 0], down, box), 0);
  });

  it('pulls an ortho camera inside the model back past its nearest point', () => {
    const back = orthoPullback([0, 0, 0], down, box);
    const radius = Math.hypot(20, 20, 20) / 2;
    assert.ok(back > radius, `pulled back ${back}, needs more than ${radius}`);
  });

  it('does nothing without bounds', () => {
    assert.equal(orthoPullback([0, 0, 0], down, null), 0);
  });

  it('clears the tracer near plane, not just the eye', () => {
    // Nearest point sits 1 cm in front of the eye; a 5 cm near plane would clip it.
    const bounds = { min: [-3, -4, -12], max: [3, 4, 12] } satisfies typeof box;
    const eye: [number, number, number] = [0, 13.01, 0];
    assert.equal(orthoPullback(eye, down, bounds), 0);
    const back = orthoPullback(eye, down, bounds, 0.05);
    assert.ok(back > 0.04, `pulled back ${back}`);
  });
});

describe('two-point Render perspective (#12386)', () => {
  it('shifts the image in NDC and keeps the shift in MuTracer’s camera clone', () => {
    const camera = new PhotorealCamera({ projection: 'perspective', fov: 42, aspect: 1.5 });
    const point = [0.5, 0.3, -2] as const;
    const project = (matrix: ReturnType<PhotorealCamera['getProjectionMatrix']>) => {
      const w = matrix[11] * point[2];
      return [
        (matrix[0] * point[0] + matrix[8] * point[2]) / w,
        (matrix[5] * point[1] + matrix[9] * point[2]) / w,
      ];
    };
    const centered = project(camera.getProjectionMatrix());
    camera.shiftX = 0.1;
    camera.shiftY = -0.3;
    const shifted = project(camera.clone().getProjectionMatrix());
    assert.ok(Math.abs(shifted[0] - centered[0] - 0.1) < 1e-7);
    assert.ok(Math.abs(shifted[1] - centered[1] + 0.3) < 1e-7);

    camera.projection = 'orthographic';
    const orthographic = camera.clone().getProjectionMatrix();
    camera.shiftX = camera.shiftY = 0;
    assert.deepEqual(orthographic, camera.getProjectionMatrix());
  });
});
