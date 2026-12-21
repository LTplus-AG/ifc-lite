/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { colour, domain, matches, mean } from './metrics.js';
import type { Surface } from './types.js';

test('weatherless roof mean maps to a neutral colour (#13853)', () => {
  const roof = { areas: [1], values: { hours: [5], shadow: [0] } } satisfies Pick<Surface, 'areas' | 'values'>;
  assert.deepEqual(colour(mean(roof, 'ac'), [0, 1]), [98, 107, 120]);
});

test('colour domain excludes nonfinite samples and stays finite for unavailable AC (#13853)', () => {
  const face = { areas: [1, 1], values: { hours: [2, 3], shadow: [1, 0], ac: [NaN, 4.5] } };
  assert.equal(mean(face, 'ac'), 4.5);
  assert.equal(mean({ ...face, areas: [0, 1] }, 'ac'), 4.5);
  assert.ok(Number.isNaN(mean({ ...face, areas: [1, 0] }, 'ac')));
  assert.deepEqual(domain({ metric: 'ac', faces: [face] }), [4, 5]);
  assert.deepEqual(domain({ metric: 'ac', faces: [{ ...face, values: { hours: [2, 3], shadow: [1, 0] } }] }), [0, 1]);
});

test('#13853 equal half-cell areas can cover opposite sides of a roof', () => {
  const face: Surface = { key:'a',id:1,model:'m',guid:'g',name:'roof',origin:[0,0,0],
    u:[1,0,0],v:[0,0,-1],normal:[0,1,0],width:1,height:1,nx:1,ny:1,areas:[0.5],
    triangles:[0,0,1,0,0,1],values:{hours:[1],shadow:[0]} };
  const strips = { ...face, width: 2, nx: 2, areas: [0.25, 0.25],
    triangles: [0,0, 0.5,0, 0,1, 1.5,0, 2,0, 2,1] };
  assert.ok(!matches({ ...strips, cellSize: 1 }, { ...strips, cellSize: 1.1 }));
  const anonymous = { ...face, guid: '' };
  assert.ok(matches(anonymous, structuredClone(anonymous)));
  assert.ok(!matches(anonymous, { ...anonymous, model: 'other' }));
  assert.ok(!matches(anonymous, { ...anonymous, id: 2 }));
  assert.ok(matches(face, structuredClone(face)));
  assert.ok(!matches(face, {...face,triangles:[1,0,1,1,0,1]}));
});
