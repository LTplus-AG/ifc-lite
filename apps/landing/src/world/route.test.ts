/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { STOPS } from './journey.js';
import { onwardAt, across, COUNT, direction, poseIn, type Pose, restAt, scaleInto, UPRIGHT, wrap } from './route.js';
import { LAPS, ScrollMap } from './scroll-map.js';

const near = (actual: number, expected: number, tolerance: number, what: string): void =>
  assert.ok(Math.abs(actual - expected) <= tolerance, `${what}: ${actual} is not ${expected}`);

const eye = (pose: Pose): number[] => direction(pose.azimuth, pose.elevation).map((v, i) => v * pose.distance + pose.focus[i]);

for (const [screen, aspect] of [['wide', 1.6], ['upright', 0.46]] as const) {
  test(`every rest pose is exactly the one the route states, on any lap, ${screen}`, () => {
    for (const lap of [-3, 0, 1, 40]) {
      STOPS.forEach((stop, i) => {
        const k = i + lap * COUNT;
        const pose = poseIn(k, k, aspect);
        const { turn, scale, right, up } = (aspect < UPRIGHT && stop.upright) || { turn: 0, scale: 1, right: 0, up: 0 };
        near(pose.distance, stop.distance / scale, stop.distance * 1e-9, `${stop.id} distance`);
        near(pose.azimuth, stop.azimuth - turn, 1e-9, `${stop.id} azimuth`);
        near(pose.elevation, stop.elevation, 1e-9, `${stop.id} elevation`);
        near(pose.fov, stop.fov, 1e-9, `${stop.id} fov`);
        // Seen from the camera the origin stands right of and above the middle, by level units drawn at this scale.
        const aside = across(pose.azimuth, pose.elevation, right / scale, up / scale);
        near(Math.hypot(...pose.focus.map((v, axis) => v + aside[axis])), 0, 1e-9, `${stop.id} has its origin in place`);
      });
    }
  });

  test(`the zoom only ever goes deeper, through every stop and through the loop, ${screen}`, () => {
    let before = Number.POSITIVE_INFINITY;
    for (let p = 0; p <= 2 * COUNT; p += 0.01) {
      // Measured in the units of stop 0 of the first lap, which the second lap is a tiny part of.
      const { distance } = poseIn(0, p, aspect);
      assert.ok(distance < before, `backs up at p = ${p.toFixed(2)}`);
      before = distance;
    }
  });

  test(`position and velocity on screen are continuous at every stop and at the loop, ${screen}`, () => {
    const h = 1e-5;
    for (let k = 0; k <= COUNT; k += 1) {
      const [a, b, c, d] = [-2 * h, -h, h, 2 * h].map((o) => poseIn(k, k + o, aspect));
      const size = STOPS[wrap(k)].distance;
      const track = (get: (pose: Pose) => number, scale: number, what: string): void => {
        near(get(c), get(b), scale * 1e-3, `${what} jumps at ${k}`);
        const [left, right] = [(get(b) - get(a)) / h, (get(d) - get(c)) / h];
        near(right, left, scale * 0.01, `${what} changes speed at ${k}`);
      };
      track((q) => Math.log(q.distance), 1, 'zoom');
      track((q) => q.azimuth, 60, 'azimuth');
      track((q) => q.elevation, 60, 'elevation');
      track((q) => q.fov, 40, 'fov');
      for (const axis of [0, 1, 2]) {
        track((q) => q.focus[axis], size, `focus ${axis}`);
        track((q) => eye(q)[axis], size, `camera ${axis}`);
      }
    }
  });

  test(`a child sits exactly inside its parent: both see a shared point in the same direction, ${screen}`, () => {
    for (let k = 1; k <= COUNT; k += 1) {
      const { origin } = STOPS[wrap(k)];
      const scale = scaleInto(k);
      const inChild = [0.7, -0.4, 1.3].map((v) => v * STOPS[wrap(k)].distance);
      const inParent = inChild.map((v, i) => v * scale + origin[i]);
      for (const f of [0.05, 0.4, 0.8, 0.999]) {
        const p = k - 1 + f;
        const [parent, child] = [poseIn(k - 1, p, aspect), poseIn(k, p, aspect)];
        const see = (pose: Pose, point: number[]): number[] => {
          const from = eye(pose);
          return point.map((v, i) => (v - from[i]) / pose.distance);
        };
        const [a, b] = [see(parent, inParent), see(child, inChild)];
        a.forEach((v, i) => near(b[i], v, 1e-9 * Math.max(1, Math.abs(v)), `stop ${k} at ${f}, axis ${i}`));
      }
    }
  });

  test(`a zoom never swings away from its target: the next origin closes in on its place, ${screen}`, () => {
    for (let k = 0; k < COUNT; k += 1) {
      // Distance of the next origin from where it will rest in the picture, in half picture heights.
      const goal = restAt(k + 1, aspect);
      const off = (f: number): number => {
        const pose = poseIn(k + 1, k + f, aspect);
        // What the route asks for on the way (`onward`) is not a swing.
        const aside = across(pose.azimuth, pose.elevation, goal.right, goal.up - onwardAt(k, f).down);
        return Math.hypot(...pose.focus.map((v, axis) => v / pose.distance + aside[axis])) / Math.tan((pose.fov * Math.PI) / 360);
      };
      // Leaving a stop at the speed it was reached lets the target hang back a little; a twentieth of the picture
      // height over a whole stretch is not seen as a swing.
      let outward = 0;
      let before = off(0);
      for (let f = 0.01; f <= 1; f += 0.01) {
        const now = off(f);
        outward += Math.max(0, now - before);
        before = now;
      }
      assert.ok(outward < 0.1, `on the way to stop ${k + 1} the target moves out by ${outward}`);
      assert.ok(off(1) < 1e-9, `stop ${k + 1} ends in place`);
    }
  });

  test(`coordinates stay near 1 where a level is drawn, so float precision never shows, ${screen}`, () => {
    for (let p = 0; p < COUNT; p += 0.05) {
      const pose = poseIn(Math.round(p), p, aspect);
      assert.ok(Math.abs(Math.log10(pose.distance / STOPS[wrap(Math.round(p))].distance)) < 1.6, `p = ${p}`);
    }
  });
}

for (const screen of [560, 900, 1440]) {
  const map = new ScrollMap(screen);

  test(`scroll and position are inverse at ${screen} px, on every lap`, () => {
    for (let y = map.lap * 0.1; y < map.lap * (LAPS - 0.1); y += 137) near(map.toY(map.toP(y)), y, 0.01, `y ${y}`);
  });

  test(`scrolling down always goes deeper, and speed has no jump, at ${screen} px`, () => {
    const start = map.lap * 2;
    let before = map.toP(start);
    let speed = map.toP(start + 1) - before;
    for (let y = start + 1; y < start + 2 * map.lap; y += 1) {
      const now = map.toP(y);
      assert.ok(now > before, `stands still at ${y}`);
      const next = now - before;
      assert.ok(Math.abs(next - speed) < 0.02 / screen, `speed jumps at ${y}: ${speed} then ${next}`);
      speed = next;
      before = now;
    }
  });

  test(`half a screen of scrolling around a stop stays close to it at ${screen} px`, () => {
    for (let k = 0; k < COUNT; k += 1) {
      const y = map.toY(k);
      const drift = map.toP(y + screen / 4) - map.toP(y - screen / 4);
      assert.ok(drift > 0.02 && drift < 0.16, `stop ${k} moves ${drift}`);
    }
  });

  test(`moving by whole laps changes only the lap at ${screen} px`, () => {
    for (let y = 0; y <= map.height - screen; y += 911) {
      const laps = map.lapsAway(y);
      const moved = y - laps * map.lap;
      assert.equal(map.lapsAway(moved), 0);
      assert.ok(moved >= 0 && moved <= map.height - screen, 'lands inside the document');
      near(map.toP(moved), map.toP(y) - laps * COUNT, 1e-9, 'position');
    }
  });

  test(`text of a stop is centred on screen when the camera rests there, at ${screen} px`, () => {
    for (let k = 0; k < COUNT; k += 1) {
      for (const lap of [-1, 0, 2]) {
        const p = k + lap * COUNT;
        const { top, height } = map.section(k, p);
        const middle = map.toY(p) + screen / 2;
        assert.ok(top < middle && middle < top + height, `stop ${k} lap ${lap}`);
        assert.deepEqual(map.section(k, p + 0.4), map.section(k, p), 'stays put while it is read');
      }
    }
  });
}
