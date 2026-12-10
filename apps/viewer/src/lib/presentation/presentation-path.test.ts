/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { before, after, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type { CameraViewpoint } from '@/store/types';
import { presentationStepMs } from './playback';
import { presentationFrameCount, presentationPath } from './presentation-path';

const vp = (x: number, extra: Partial<CameraViewpoint> = {}): CameraViewpoint => ({
  position: { x, y: 0, z: 10 }, target: { x, y: 0, z: 0 }, up: { x: 0, y: 1, z: 0 }, fov: 0.8, projectionMode: 'perspective', ...extra,
});
const near = (a: number, b: number, eps = 1e-9) => Math.abs(a - b) < eps;

describe('presentationPath (#12438)', () => {
  // animateToWithUp polls for completion with requestAnimationFrame; the sampler drives update() itself.
  let raf: unknown;
  before(() => { raf = Reflect.get(globalThis, 'requestAnimationFrame'); Reflect.set(globalThis, 'requestAnimationFrame', () => 0); });
  after(() => Reflect.set(globalThis, 'requestAnimationFrame', raf));

  it('opens on the first camera and eases position like playback', () => {
    // 1000 frames per second: frame n is n ms.
    const { frames } = presentationPath([{ viewpoint: vp(0), transitionMs: null }, { viewpoint: vp(20), transitionMs: 1000 }], 1000);
    const second = presentationStepMs({ transitionMs: null });
    assert.equal(frames[0].position.x, 0, 'the opening view does not tween in');
    assert.equal(frames[second].position.x, 0, 'the tween starts where the camera was');
    assert.ok(near(frames[second + 500].position.x, 20 * (1 - 0.5 ** 3)), 'easeOutCubic halfway');
    assert.equal(frames[second + 1000].position.x, 20);
    assert.equal(frames.at(-1)?.position.x, 20, 'the last view holds to the end of its step');
  });

  it('lasts the sum of the playback steps', () => {
    const views = [{ viewpoint: vp(0), transitionMs: 300 }, { viewpoint: null, transitionMs: null }, { viewpoint: vp(5), transitionMs: 0 }];
    const { durationMs, frames } = presentationPath(views, 24);
    assert.equal(durationMs, views.reduce((sum, view) => sum + presentationStepMs(view), 0));
    assert.equal(frames.length, Math.ceil((durationMs * 24) / 1000));
    assert.equal(presentationFrameCount(views, 24), frames.length);
  });

  it('counts oversized sequences without allocating camera frames (#12438)', () => {
    assert.equal(presentationFrameCount([{ viewpoint: null, transitionMs: 1e9 }], 30), 0);
    assert.ok(presentationFrameCount([{ viewpoint: vp(0), transitionMs: 1e9 }], 30) >= 30_000_000);
  });

  it('shows the opening camera and the end even when the rate is coarser than the sequence', () => {
    // 1 fps over 2 × 280 ms: one frame by the rate, but frame 0 is the opening camera and the last lands the end.
    const { durationMs, frames } = presentationPath([{ viewpoint: vp(0), transitionMs: 100 }, { viewpoint: vp(20), transitionMs: 100 }], 1);
    assert.ok(durationMs < 1000);
    assert.deepEqual(frames.map((frame) => frame.position.x), [0, 20]);
  });

  it('derives an ortho size the way the camera does when a view saves none', () => {
    const fov = 0.8;
    const { frames } = presentationPath([
      { viewpoint: vp(0, { fov }), transitionMs: null },
      { viewpoint: vp(0, { projectionMode: 'orthographic', fov: 1.2 }), transitionMs: 0 },
    ], 100);
    const last = frames.at(-1)!;
    assert.equal(last.projectionMode, 'orthographic');
    // Camera.setProjectionMode sizes the view from the distance and the fov before setFOV.
    assert.ok(near(last.orthoSize!, 10 * Math.tan(fov / 2), 1e-6), `${last.orthoSize}`);
    assert.equal(last.fov, 1.2);
  });

  it('gives a non-finite transition the default, as the playback step does', () => {
    const { frames } = presentationPath([{ viewpoint: vp(0), transitionMs: null }, { viewpoint: vp(20), transitionMs: Number.POSITIVE_INFINITY }], 1000);
    const second = presentationStepMs({ transitionMs: null });
    assert.ok(near(frames[second + 350].position.x, 20 * (1 - 0.5 ** 3)), 'halfway through the default 700 ms');
    assert.equal(frames.at(-1)?.position.x, 20);
  });

  it('lands each view before the next starts, even when no frame falls in the settle gap', () => {
    // 2 fps: frames at 0, 500, 1000, 1500, 2000 ms; views start at 0, 880, 1760.
    const { frames } = presentationPath([{ viewpoint: vp(0), transitionMs: null }, { viewpoint: vp(20), transitionMs: 700 }, { viewpoint: vp(40), transitionMs: 700 }], 2);
    // At 2000 ms the third tween is 240/700 in, from x=20 (not from B's 1500 ms pose).
    assert.ok(near(frames[4].position.x, 20 + 20 * (1 - (1 - 240 / 700) ** 3)), `${frames[4].position.x}`);
  });

  it('ends on the last view landed, even at a rate coarser than the settle gap', () => {
    const { frames } = presentationPath([{ viewpoint: vp(0), transitionMs: null }, { viewpoint: vp(20), transitionMs: 700 }], 2);
    assert.equal(frames.at(-1)?.position.x, 20);
  });

  it('opens on the first camera even after views without one', () => {
    const { frames } = presentationPath([{ viewpoint: null, transitionMs: null }, { viewpoint: vp(7), transitionMs: null }], 10);
    assert.ok(frames.every((frame) => frame.position.x === 7));
  });

  it('sizes an orthographic opening view without a saved size from its own pose', () => {
    const { frames } = presentationPath([{ viewpoint: vp(0, { projectionMode: 'orthographic', fov: 0.6 }), transitionMs: null }], 10);
    assert.ok(near(frames[0].orthoSize!, 10 * Math.tan(0.3), 1e-6), `${frames[0].orthoSize}`);
  });

  it('refuses a sequence without cameras or a bad frame rate', () => {
    assert.throws(() => presentationPath([{ viewpoint: null, transitionMs: null }], 30), /saved camera/);
    assert.throws(() => presentationPath([{ viewpoint: vp(0), transitionMs: null }], 0), RangeError);
  });
});
