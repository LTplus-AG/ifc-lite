/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import assert from 'node:assert/strict';
import test from 'node:test';
import { normaliseOsm } from './surroundings.js';

test('#15401 a way outline does not hide a lost building:part relation', () => {
  const ring = (r: number) => [[-r,-r],[r,-r],[r,r],[-r,r],[-r,-r]]
    .map(([x,y]) => ({ lat: 47 + y, lon: 8 + x }));
  const outline = { type: 'way', ref: 10, role: 'outline', geometry: ring(0.0003) };
  const part = { type: 'relation', ref: 2, role: 'part' };
  const group = { type: 'relation', id: 1, tags: { type: 'building', building: 'yes' },
    members: [outline, part] };
  const child = { type: 'relation', id: 2,
    tags: { type: 'multipolygon', 'building:part': 'yes', height: '14' },
    members: [{ type: 'way', ref: 11, role: 'outer', geometry: ring(0.0002) },
      { type: 'way', ref: 12, role: 'inner', geometry: ring(0.0001) }] };
  const { elements } = JSON.parse(normaliseOsm(JSON.stringify({ elements: [group, child] })));
  assert.deepEqual(elements[0].members, [outline, part]);
  assert.deepEqual(elements.slice(1), [child]);
});
