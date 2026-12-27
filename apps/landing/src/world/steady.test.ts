/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Color, Group, Matrix4, Texture, Vector2, type WebGLRenderer } from 'three';
import { Composer, type View } from './composer.js';
import type { Level } from './contract.js';
import type { Shot } from './shot.js';
import { LevelScene } from './scene.js';
import { makeTarget } from './quad.js';
import { holdAfter, lasting, Steady } from './steady.js';

const layerWith = (fade: Level['fade']): LevelScene =>
  new LevelScene({ root: new Group(), look: { exposure: 1, background: new Color(0), ink: 'light' }, fade, update() {}, dispose() {} });

/** The frame at p between two levels: the lower one leaves from 0.72 to 0.86, the upper one comes from 0.46 to 0.51. */
function shotAt(p: number, over: Partial<View> = {}, whole = false): Shot {
  const levels: Record<number, LevelScene> = { 3: layerWith({ out: [0.72, 0.86] }), 4: layerWith({ in: [-0.54, -0.49], whole }) };
  return new Composer({ layer: (k) => levels[k] ?? null }, { get: () => null, view: () => null }).compose({
    p, aspect: 1.6, orbit: { azimuth: 0, elevation: 0 }, nudge: { x: 0, y: 0 }, pointer: { x: 0, y: 0 }, time: 0, dt: 0, lap: 0,
    refine: 0, modeFrom: 'render', modeTo: 'render', wipe: 1, ...over,
  });
}

test('off while one level comes in or the other one leaves, on before, between and after', () => {
  for (const p of [3.1, 3.4, 3.55, 3.7, 3.9]) assert.equal(lasting(shotAt(p)), true, `on at p = ${p}`);
  for (const p of [3.47, 3.49, 3.5, 3.74, 3.8, 3.85]) assert.equal(lasting(shotAt(p)), false, `off at p = ${p}`);
});

test('a child that came in as a whole keeps it on while only the parent leaves, not while it comes in', () => {
  for (const p of [3.55, 3.74, 3.8, 3.85]) assert.equal(lasting(shotAt(p, {}, true)), true, `on at p = ${p}`);
  for (const p of [3.47, 3.49, 3.5]) assert.equal(lasting(shotAt(p, {}, true)), false, `off at p = ${p}`);
  assert.equal(lasting(shotAt(3.8, { modeTo: 'drawing' }, true)), false);
});

test('off in a drawing, on the way into one and out of it, and in the window onto the first level', () => {
  assert.equal(lasting(shotAt(3.2, { modeTo: 'drawing' })), false);
  assert.equal(lasting(shotAt(3.2, { modeTo: 'mesh', wipe: 0.4 })), false);
  assert.equal(lasting(shotAt(3.2, { modeFrom: 'drawing', wipe: 0.4 })), false);
  assert.equal(lasting(shotAt(3.2, { modeFrom: 'drawing', wipe: 1 })), true);
  assert.equal(lasting({ ...shotAt(3.55), portal: { window: 0.5, flood: 0 } }), false);
});

test('after a stop the last of the older pictures is gone within ten frames, and then for good', () => {
  let hold = 0;
  for (let frames = 1; frames < 20; frames += 1) hold = holdAfter(hold, true, frames);
  assert.equal(hold, 0.8);
  let last = hold;
  for (let k = 0; k < 10; k += 1) {
    hold = holdAfter(hold, false, 20 + k);
    assert.ok(hold < last && last - hold < 0.081);
    last = hold;
  }
  assert.ok(hold < 1e-9);
});

test('where the two extra buffers cannot be made the picture stays as it was, and nobody tries again', () => {
  for (const lacking of ['incomplete', 'out of memory']) {
    let made = 0;
    let errors = lacking === 'incomplete' ? [] : [0, 0x0505];
    const gl = {
      NO_ERROR: 0, FRAMEBUFFER: 0x8d40, FRAMEBUFFER_COMPLETE: 0x8cd5,
      getError: () => errors.shift() ?? 0,
      checkFramebufferStatus: () => (lacking === 'incomplete' ? 0x8cdd : 0x8cd5),
    };
    const renderer: Pick<WebGLRenderer, 'getContext' | 'setRenderTarget'> = {
      getContext: () => Object.assign(Object.create(null), gl),
      setRenderTarget: () => { made += 1; },
    };
    const steady = new Steady({ unprojection: { value: new Matrix4() }, reversed: { value: false } }, { has: () => true }, () => assert.fail('asked for another frame'));
    const source = makeTarget('picture');
    for (const width of [640, 640, 320]) {
      assert.equal(steady.draw(renderer as WebGLRenderer, shotAt(3.2), source, new Texture(), 1, new Vector2(width, 360)), source, lacking);
      errors = [];
    }
    assert.equal(made, 2, `${lacking}: once for each buffer`);
  }
});
