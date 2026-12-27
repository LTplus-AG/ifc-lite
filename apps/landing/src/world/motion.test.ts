/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Flight, Follow } from './motion.js';
import { wayTo } from './scroll.js';

test('a flight takes the short way round unless told otherwise', () => {
  assert.equal(wayTo(9, 1, 'near'), 2);
  assert.equal(wayTo(1, 9, 'near'), -2);
  assert.equal(wayTo(1, 9, 'deeper'), 8);
  assert.equal(wayTo(9, 1, 'back'), -8);
  assert.equal(wayTo(3, 3, 'near'), 0);
  assert.equal(wayTo(3, 3, 'deeper'), 10, 'deeper from a stop to itself is one whole lap');
  assert.equal(wayTo(-13, 7, 'near'), 0, 'positions on other laps count too');
});

test('following a stepped wheel is smooth, never overshoots and arrives', () => {
  const follow = new Follow(0, 13);
  let target = 0;
  let before = 0;
  for (let frame = 0; frame < 240; frame += 1) {
    if (frame < 60 && frame % 6 === 0) target += 0.05;
    follow.step(target, 1 / 60);
    assert.ok(follow.value >= before && follow.value <= target + 1e-12, `frame ${frame}`);
    assert.ok(follow.value - before < 0.02, `jumps at frame ${frame}`);
    before = follow.value;
  }
  assert.equal(follow.step(target, 1 / 60), false, 'says when there is nothing left to do');
  assert.equal(follow.value, target);
});

test('following does not depend on the frame rate', () => {
  const at = (rate: number): number => {
    const follow = new Follow(0, 13);
    for (let i = 0; i < rate * 0.2; i += 1) follow.step(1, 1 / rate);
    return follow.value;
  };
  assert.ok(Math.abs(at(30) - at(120)) < 1e-9);
});

test('a flight leaves and arrives at rest, moves one way only, and is straight again before it lands', () => {
  let arrived: boolean | null = null;
  const flight = new Flight(2.3, 5, (done) => { arrived = done; }, { x: 0.3, y: -0.2 }, 3);
  const steps = Array.from({ length: 300 }, () => flight.step(0.01));
  const speed = steps.map((s, i) => s.p - (i ? steps[i - 1].p : 2.3));
  assert.ok(speed.every((v) => v >= 0));
  assert.ok(speed[0] < 1e-4 && speed[299] < 1e-4);
  assert.ok(Math.abs(steps[299].p - 5) < 1e-12);
  assert.ok(steps.some((s) => s.nudge.x > 0.25), 'leans towards the click');
  assert.ok(steps.slice(245).every((s) => Math.abs(s.nudge.x) < 1e-3), 'and has let go in time');
  // Three hundred hundredths add up to a hair under three seconds.
  flight.step(0.01);
  assert.ok(flight.done);
  assert.equal(arrived, null, 'the owner reports arrival, not the flight');
});

test('moving a flight by a lap changes nothing but the lap', () => {
  const [a, b] = [0, 0].map(() => new Flight(8, 11, () => {}, { x: 0, y: 0 }, 2));
  a.step(0.7);
  b.step(0.7);
  b.shift(-10);
  assert.ok(Math.abs(a.step(0.4).p - 10 - b.step(0.4).p) < 1e-12);
});

test('the heading turns with the visitor, also a pixel at a time, but not with what a browser rounds away', () => {
  const follow = new Follow(3, 13);
  follow.went(-1e-4);
  assert.equal(follow.heading, 1, 'turned by a rounded offset');
  follow.went(1e-4);
  follow.went(-4e-4);
  assert.equal(follow.heading, 1, 'to and fro is not a way');
  for (let step = 0; step < 4; step += 1) {
    follow.went(-1e-4);
    follow.went(0);
  }
  assert.equal(follow.heading, -1);
  follow.went(0.01);
  assert.equal(follow.heading, 1);
});
