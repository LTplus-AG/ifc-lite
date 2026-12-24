/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import assert from 'node:assert/strict';
import { beforeEach, test } from 'node:test';
import { Governor, type Machine, sizeUp } from './governor.js';

beforeEach(() => { Object.assign(globalThis, { devicePixelRatio: 1 }); });

const DESKTOP: Machine = { quality: 'high', files: 'high', phone: false, software: false };
const PHONE = sizeUp('Apple GPU', true, 390);

/** Feeds a governor frames whose length depends on the pixels it asks for. */
function run(cost: (ratio: number) => number, seconds: number, machine = DESKTOP, [width, height] = [1600, 900]): Governor {
  const governor = new Governor(machine, false);
  let now = 1200;
  while (now < 1200 + seconds * 1000) {
    const frame = cost(governor.ratio(width, height));
    now += frame;
    governor.frame(frame, now);
  }
  return governor;
}

test('a machine that keeps up draws every pixel', () => {
  assert.equal(run(() => 16.7, 20).ratio(1600, 900), 1);
});

test('a slow machine gets fewer pixels until it keeps up, and no fewer', () => {
  // 30 ms for the full picture, in proportion to its pixels.
  const ratio = run((r) => Math.max(16.7, 30 * r * r), 60).ratio(1600, 900);
  assert.ok(ratio < 0.86 && ratio > 0.65, `settled at ${ratio}`);
});

test('a screen that shows 30 pictures a second whatever is drawn keeps the full picture', () => {
  const governor = run(() => 33.3, 30);
  assert.equal(governor.ratio(1600, 900), 1);
  assert.deepEqual(governor.effects, { lens: true, occlusion: true, smaa: true, bloom: true, steady: true });
});

test('the calming of thin lines goes before the first pixel does, on a phone and on a computer', () => {
  Object.assign(globalThis, { devicePixelRatio: 3 });
  for (const machine of [DESKTOP, PHONE]) {
    const governor = new Governor(machine, false);
    const full = governor.ratio(390, 844);
    assert.equal(governor.effects.steady, true, `${machine.quality} starts with it`);
    const seen: string[] = [];
    for (let now = 1200; now < 12_000; now += 27) {
      governor.frame(27, now);
      const state = `${governor.effects.steady ? 'calm' : 'plain'}, ${governor.ratio(390, 844) < full ? 'fewer pixels' : 'every pixel'}`;
      if (seen.at(-1) !== state) seen.push(state);
    }
    assert.deepEqual(seen.slice(0, 3), ['calm, every pixel', 'plain, every pixel', 'plain, fewer pixels'], machine.quality);
  }
  for (const machine of [sizeUp('Mali-G52', true, 390), sizeUp('SwiftShader', false, 1080)]) assert.equal(new Governor(machine, false).effects.steady, false);
});

test('a slow start while files load is not held against a fast machine', () => {
  const governor = new Governor(DESKTOP, false);
  let now = 1200;
  for (let i = 0; i < 3000; i += 1) {
    const frame = i < 45 ? 28 : 16.7;
    now += frame;
    governor.frame(frame, now);
  }
  assert.equal(governor.ratio(1600, 900), 1);
});

test('a software renderer is never asked for more than a small picture, and gets no edge filter', () => {
  const governor = new Governor(sizeUp('ANGLE (Google, Vulkan (SwiftShader Device))', false, 1080), false);
  const ratio = governor.ratio(1920, 1080);
  assert.ok(1920 * 1080 * ratio * ratio < 0.36e6);
  assert.equal(governor.effects.smaa, false);
});

test('a phone starts at medium unless its chip is known to be weak, and always loads the small files', () => {
  for (const gpu of ['Apple GPU', 'Adreno (TM) 740', 'Adreno (TM) 650, or similar', 'ANGLE (ARM, Mali-G715, OpenGL ES 3.2)', 'Samsung Xclipse 920', '']) {
    assert.deepEqual(sizeUp(gpu, true, 390), { quality: 'medium', files: 'low', phone: true, software: false }, gpu);
  }
  for (const gpu of ['Adreno (TM) 506', 'Adreno (TM) 610', 'Mali-G52 MC2', 'Mali-T830', 'PowerVR Rogue GE8320']) {
    assert.equal(sizeUp(gpu, true, 390).quality, 'low', gpu);
  }
  assert.equal(sizeUp('Apple GPU', true, 820).files, 'medium', 'a tablet is no phone');
});

test('a fast phone draws two device pixels for each CSS pixel', () => {
  Object.assign(globalThis, { devicePixelRatio: 3 });
  assert.equal(run(() => 16.7, 20, PHONE, [390, 844]).ratio(390, 844), 2);
});

test('a phone that is far too slow is helped within two seconds', () => {
  Object.assign(globalThis, { devicePixelRatio: 3 });
  // 80 ms at two device pixels.
  const governor = run((r) => Math.max(16.7, 20 * r * r), 2, PHONE, [390, 844]);
  assert.ok(governor.ratio(390, 844) <= 1.2, `still at ${governor.ratio(390, 844)}`);
});

test('no phone or computer with a graphics chip ever loses the edge filter', () => {
  for (const machine of [DESKTOP, PHONE, sizeUp('Mali-G52', true, 390)]) {
    // Slower the more it draws, and hopeless even at the smallest size.
    const governor = run((r) => 40 + 100 * r * r, 60, machine);
    assert.equal(governor.effects.smaa, true, machine.quality);
    assert.equal(governor.effects.occlusion, false, 'the rest is given up first');
  }
});

test('a phone keeps its last pixels at 40 pictures a second, where a computer goes on to 60', () => {
  const cost = (r: number): number => Math.max(16.7, 10 + 20 * r * r);
  const [phone, computer] = [PHONE, { ...PHONE, phone: false }].map((machine) => run(cost, 60, machine).ratio(1600, 900));
  assert.ok(phone > computer, `${phone} against ${computer}`);
});

/** Frame times in milliseconds by pixel ratio and by the number of the frame. */
const STRUGGLES: Record<string, (ratio: number, frame: number) => number> = {
  'a steady 30 pictures a second': () => 33.3,
  'a steady 20 pictures a second': () => 50,
  'a slow phone': (r) => 6 + 20 * r * r,
  'a slow card': (r) => 8 + 24 * r * r,
  'a card that is far too slow': (r) => 40 + 100 * r * r,
  'one slow stretch while files load': (_, frame) => (frame > 200 && frame < 260 ? 90 : 16.7),
};
for (const [name, cost] of Object.entries(STRUGGLES)) {
  test(`${name}: the lens stays on, and occlusion goes at most once and for good`, () => {
    for (const machine of [DESKTOP, PHONE]) {
      const governor = new Governor(machine, false);
      let [now, gone] = [1200, false];
      for (let i = 0; now < 61_200; i += 1) {
        const frame = cost(governor.ratio(1600, 900), i);
        now += frame;
        governor.frame(frame, now);
        const { lens, occlusion } = governor.effects;
        const when = `${machine.quality} at ${Math.round(now)} ms`;
        assert.equal(lens, true, when);
        assert.ok(!(gone && occlusion), `occlusion is back, ${when}`);
        gone = !occlusion;
      }
    }
  });
}
