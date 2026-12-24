/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { SHARES } from './shaders/merge.js';

interface Shares {
  left(away: number, parentWeight: number, soft: number, farFirst: boolean): number;
  leftSky(parentWeight: number, farFirst: boolean): number;
  veiled(share: number, alpha: number, behind: number): number;
  thinned(share: number, alpha: number): number;
}

/** The shader's own text as JavaScript: only its types are taken off. */
const { left, leftSky, veiled, thinned } = new Function(`
  const { log, max } = Math;
  const smoothstep = (a, b, x) => { const k = Math.min(1, Math.max(0, (x - a) / (b - a))); return k * k * (3 - 2 * k); };
  ${SHARES.replace(/^float (\w+)\((.*)\) \{/gm, (_, name: string, inputs: string) => `function ${name}(${inputs.replace(/float |bool /g, '')}) {`).replace(/\bfloat /g, 'const ')}
  return { left, leftSky, veiled, thinned };`)() as Shares;

const CLEAN = 0.02;
const SOFT = 1.5;
/** Camera distances from the child's origin: beside the house, the town, the hills, the Alps. */
const PLACES = [0.05, 0.5, 3, 12, 60];
/** The parent weight at which a place has half changed, on the way from 1 to 0. */
const turn = (away: number, farFirst: boolean): number => {
  for (let weight = 1; weight >= 0; weight -= 0.0005) if (left(away, weight, CLEAN, farFirst) >= 0.5) return weight;
  return -1;
};

for (const farFirst of [false, true]) {
  const name = farFirst ? 'far first' : 'near first';

  test(`all parent at weight 1 and all child at weight 0, ${name}`, () => {
    for (const soft of [CLEAN, SOFT]) {
      for (const away of PLACES) {
        assert.equal(left(away, 1, soft, farFirst), 0, `${away} at the start`);
        assert.equal(left(away, 0, soft, farFirst), 1, `${away} at the end`);
      }
    }
    assert.equal(leftSky(1, farFirst), 0);
    assert.equal(leftSky(0, farFirst), 1);
  });

  test(`a place changes once and never back, ${name}`, () => {
    for (const away of PLACES) {
      let before = 0;
      for (let weight = 1; weight >= 0; weight -= 0.01) {
        const share = left(away, weight, CLEAN, farFirst);
        assert.ok(share >= before - 1e-12, `${away} at ${weight}`);
        before = share;
      }
    }
  });
}

test('the near place goes first by default, the far one with far first', () => {
  const [near, far] = [false, true].map((farFirst) => PLACES.map((away) => turn(away, farFirst)));
  for (let i = 1; i < PLACES.length; i += 1) {
    assert.ok(near[i] < near[i - 1], `by default ${PLACES[i]} goes after ${PLACES[i - 1]}`);
    assert.ok(far[i] > far[i - 1], `with far first ${PLACES[i]} goes before ${PLACES[i - 1]}`);
  }
});

test('with far first the sky has changed before the hills in front of it go', () => {
  assert.equal(leftSky(turn(3, true), true), 1);
  assert.ok(leftSky(turn(12, true), true) > 0.6);
});

test('a veiled child shows by its alpha, and never leaves a hole where the parent has gone', () => {
  assert.equal(veiled(1, 1, 0), 1, 'the finished house hides the city');
  assert.equal(veiled(1, 0, 0), 0, 'ground that is not there yet shows the city');
  assert.equal(veiled(1, 0.4, 0), 0.4, 'the edge of the ring is soft');
  for (const alpha of [0, 0.4, 1]) {
    for (const away of PLACES) assert.equal(veiled(1, alpha, left(away, 0, CLEAN, true)), 1, 'nothing jumps when the city is dropped');
  }
});

test('a child shows through a parent that blends away, and nothing jumps when the last of it goes', () => {
  assert.equal(thinned(0, 1), 0, 'a whole wall hides the room');
  assert.equal(thinned(0, 0.4), 0.6);
  assert.equal(thinned(0, 0), 1, 'as if the wall were not there');
  assert.equal(thinned(1, 1), 1, 'where the child is in front it stays');
});
