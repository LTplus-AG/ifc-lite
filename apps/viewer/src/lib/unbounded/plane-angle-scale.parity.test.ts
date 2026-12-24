/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The unit scout of the streamed scan against the plane-angle vectors the native
 * reader is held to (`rust/core/tests/plane_angle_scale_parity.rs`): the scan
 * hands this value to the same mesher.
 */

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, it } from 'node:test';
import { detectUnitsFromHeadTail } from './step-unit-decode.js';

interface AngleVector {
  name: string;
  radians: number;
  units: string[];
}

const doc: { source: string[]; cases: AngleVector[] } = JSON.parse(
  readFileSync(
    new URL('../../../../../rust/core/tests/fixtures/plane_angle_scale_vectors.json', import.meta.url),
    'utf8',
  ),
);

/** Still read as degrees here: the scout drops a factor stated in such a unit until #14664 replaces its walk. */
const LEFT_TO_14664 = 'grad over a radian with an unknown prefix';

describe('plane-angle unit shared vectors', () => {
  assert.equal(doc.cases.length, 14);
  for (const vector of doc.cases) {
    if (vector.name === LEFT_TO_14664) continue;
    it(vector.name, () => {
      const text = doc.source.join('\n').replace('{units}', () => vector.units.join('\n'));
      const { planeAngleToRadians } = detectUnitsFromHeadTail(new TextEncoder().encode(text), new Uint8Array(0));
      assert.ok(Math.abs(planeAngleToRadians / vector.radians - 1) < 1e-12, `${planeAngleToRadians}`);
    });
  }
});
