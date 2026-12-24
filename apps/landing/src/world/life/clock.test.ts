/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { AWAKE, LifeClock, presence, SLOWING, WAKING } from './clock.js';

/** Runs a clock in steps of a thirtieth of a second and returns the time it ends at, in milliseconds. */
function run(clock: LifeClock, from: number, seconds: number, each?: (now: number) => void): number {
  let now = from;
  for (let i = 0; i < Math.round(seconds * 30); i += 1) {
    now += 1000 / 30;
    clock.step(now);
    each?.(now);
  }
  return now;
}

test('it sleeps until something happens', () => {
  const clock = new LifeClock();
  const now = run(clock, 0, 5);
  assert.equal(clock.time, 0);
  assert.equal(clock.due(now), null);
});

test('input wakes it, and it asks for pictures at its own rate', () => {
  const clock = new LifeClock(30);
  clock.step(0);
  clock.poke(0);
  assert.notEqual(clock.due(0), null);
  const now = run(clock, 0, WAKING + 1);
  assert.equal(clock.speed, 1);
  assert.ok(Math.abs((clock.due(now) ?? 0) - 1000 / 30) < 1e-6);
  assert.ok(Math.abs((clock.due(now + 20) ?? 0) - (1000 / 30 - 20)) < 1e-6);
  assert.equal(clock.due(now + 200), 0);
});

test('it comes to a halt softly after a while without input, and stays asleep', () => {
  const clock = new LifeClock();
  clock.step(0);
  clock.poke(0);
  let previous = 0;
  let steepest = 0;
  const now = run(clock, 0, AWAKE + SLOWING + 1, () => {
    steepest = Math.max(steepest, Math.abs(clock.speed - previous));
    previous = clock.speed;
  });
  assert.equal(clock.speed, 0);
  assert.equal(clock.due(now), null);
  assert.ok(steepest < 0.06, `speed jumped by ${steepest}`);
  const asleep = clock.time;
  run(clock, now, 10);
  assert.equal(clock.time, asleep);
});

test('input while it slows down brings it back without a jump', () => {
  const clock = new LifeClock();
  clock.step(0);
  clock.poke(0);
  const now = run(clock, 0, AWAKE + SLOWING / 2);
  const speed = clock.speed;
  assert.ok(speed > 0.2 && speed < 0.8);
  clock.poke(now);
  clock.step(now + 33);
  assert.ok(clock.speed >= speed && clock.speed - speed < 0.06);
});

test('a hidden tab does not make the world leap', () => {
  const clock = new LifeClock();
  clock.step(0);
  clock.poke(0);
  const now = run(clock, 0, 3);
  const before = clock.time;
  clock.poke(now + 600_000);
  clock.step(now + 600_000);
  assert.ok(clock.time - before <= 0.12 + 1e-9);
});

test('with reduced motion nothing ever moves', () => {
  const clock = new LifeClock(30, true);
  clock.poke(0);
  const now = run(clock, 0, 5);
  assert.equal(clock.time, 0);
  assert.equal(clock.due(now), null);
  assert.equal(clock.awake, false);
});

test('life is whole at rest and gone before a neighbour shows', () => {
  assert.equal(presence(0), 1);
  assert.equal(presence(-0.005), 1);
  assert.equal(presence(0.09), 1);
  assert.equal(presence(0.3), 0);
  // The level before a stop is gone 0.07 before it at the latest: see `flood` in compose.ts and the levels' fade.out.
  assert.equal(presence(-0.07), 0);
  assert.ok(presence(-0.03) > 0 && presence(-0.03) < 1);
  assert.ok(presence(0.2) > 0 && presence(0.2) < 1);
});
