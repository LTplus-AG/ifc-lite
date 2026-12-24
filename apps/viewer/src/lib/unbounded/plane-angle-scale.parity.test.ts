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
import { describe, it, mock } from 'node:test';
import { detectUnitsFromHeadTail } from './step-unit-decode.js';

interface AngleVector {
  name: string;
  radians: number;
  units: string[];
  /** The assigned units when there are others than #3. */
  assigned?: string;
  /** An SI prefix in the chain that IFC does not define: the unit is read without it and reported. */
  unknownPrefix?: string;
}

const doc: { source: string[]; cases: AngleVector[]; geometryCases: AngleVector[] } = JSON.parse(
  readFileSync(
    new URL('../../../../../rust/core/tests/fixtures/plane_angle_scale_vectors.json', import.meta.url),
    'utf8',
  ),
);

describe('plane-angle unit shared vectors', () => {
  let ran = 0;
  for (const vector of [...doc.cases, ...doc.geometryCases]) {
    it(vector.name, () => {
      ran++;
      const text = doc.source.join('\n').replace('(#3)', vector.assigned ?? '(#3)').replace('{units}', () => vector.units.join('\n'));
      const warn = mock.method(console, 'warn', (..._args: unknown[]) => undefined);
      const { planeAngleToRadians } = detectUnitsFromHeadTail(new TextEncoder().encode(text), new Uint8Array(0));
      warn.mock.restore();
      assert.ok(Math.abs(planeAngleToRadians / vector.radians - 1) < 1e-12, `${planeAngleToRadians}`);
      const prefixes = warn.mock.calls.flatMap(call => /SI prefix "(.*?)"/.exec(String(call.arguments[0]))?.[1] ?? []);
      assert.deepEqual(prefixes, vector.unknownPrefix === undefined ? [] : [vector.unknownPrefix]);
    });
  }
  it('has run every case of both lists', () => {
    assert.ok(doc.cases.length > 0 && doc.geometryCases.length > 0);
    assert.equal(ran, doc.cases.length + doc.geometryCases.length);
  });
});
