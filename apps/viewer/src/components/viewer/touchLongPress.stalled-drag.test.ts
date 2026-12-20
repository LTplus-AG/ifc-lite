/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * A drag whose first move is held back by a stalled main thread must stay a
 * drag (#14238).
 *
 * `begin` arms a `HOLD_MS` timer on touchstart, and `useTouchControls` then runs
 * the synchronous pivot raycast. If that blocks the main thread past
 * `HOLD_MS`, the timer task is runnable before the finger's first `touchmove`,
 * which the browser holds back until the next frame (rAF-aligned input).
 * Firing the hold right away opened the Entity actions menu and swallowed the
 * orbit of an ordinary one-finger drag. Moves handled before the hold is
 * confirmed, which happens one frame later, must still cancel it.
 */

import { describe, it, beforeEach, afterEach, mock } from 'node:test';
import assert from 'node:assert/strict';
import { createTouchLongPress, forgetTouchLongPress, HOLD_MS } from './touchLongPress.js';

type FrameCallback = (time: number) => void;

let frames: FrameCallback[] = [];
const savedRaf = globalThis.requestAnimationFrame;
const savedCancel = globalThis.cancelAnimationFrame;

/** Run the frame: every callback queued so far, as the browser's next rAF turn. */
function flushFrame(): void {
  const due = frames;
  frames = [];
  for (const callback of due) callback(0);
}

function finger(clientX: number, clientY: number): Touch {
  return { identifier: 1, clientX, clientY } as unknown as Touch;
}

function harness() {
  const holds: Array<[number, number]> = [];
  const canvas = {} as HTMLCanvasElement;
  const press = createTouchLongPress(canvas, (x, y) => { holds.push([x, y]); });
  return { canvas, press, holds };
}

describe('touchLongPress: a drag delayed by a main-thread stall (#14238)', () => {
  beforeEach(() => {
    mock.timers.enable({ apis: ['setTimeout', 'Date'] });
    frames = [];
    globalThis.requestAnimationFrame = ((callback: FrameCallback) => frames.push(callback)) as typeof requestAnimationFrame;
    globalThis.cancelAnimationFrame = ((handle: number) => {
      frames[handle - 1] = () => {};
    }) as typeof cancelAnimationFrame;
  });
  afterEach(() => {
    mock.timers.reset();
    globalThis.requestAnimationFrame = savedRaf;
    globalThis.cancelAnimationFrame = savedCancel;
  });

  it('a 20 px move that lands after the timer ran, before the next frame, cancels the hold', () => {
    const { press, holds } = harness();
    press.begin(finger(100, 100));
    mock.timers.tick(HOLD_MS + 200); // the pivot raycast stalled the thread; the timer runs first
    assert.equal(press.move(finger(120, 100), 50), false, 'the move must reach the orbit, not be swallowed');
    flushFrame();
    assert.deepEqual(holds, [], 'no Entity actions menu for a drag');
    assert.equal(press.end(HOLD_MS + 200), false, 'the lift is not a hold');
  });

  it('a finger that rests is still a hold: it fires at the next frame and swallows later in-slop moves', () => {
    const { press, holds } = harness();
    press.begin(finger(100, 100));
    mock.timers.tick(HOLD_MS + 10);
    flushFrame();
    assert.deepEqual(holds, [[100, 100]]);
    assert.equal(press.move(finger(104, 100), HOLD_MS + 10), true);
    assert.equal(press.move(finger(160, 100), HOLD_MS + 10), true, 'after the menu opened, the finger no longer orbits');
    assert.equal(press.end(HOLD_MS + 10), true);
    assert.equal(holds.length, 1);
  });

  for (const duration of [50, HOLD_MS - 1]) it(`a ${duration} ms tap queued behind the timer stays a tap (#14277)`, () => {
    const { press, holds } = harness();
    press.begin(finger(100, 100));
    mock.timers.tick(HOLD_MS + 200);
    assert.equal(press.end(duration), false, 'the lift must reach tap selection');
    flushFrame();
    assert.deepEqual(holds, [], 'no menu at lift or at the pending frame');
  });

  it('a stationary hold whose touchstart arrived late opens once at lift, before the timer (#14277)', () => {
    const { press, holds } = harness();
    const touchStart = 1_000;
    mock.timers.tick(1_600); // The handler starts 600 ms after the finger landed.
    press.begin(finger(100, 100));
    mock.timers.tick(50);
    assert.deepEqual(holds, []);
    assert.equal(press.end(1_650 - touchStart), true, 'consume the 650 ms hold at lift');
    assert.deepEqual(holds, [[100, 100]]);
    mock.timers.tick(HOLD_MS);
    flushFrame();
    assert.deepEqual(holds, [[100, 100]], 'no delayed duplicate');
  });

  for (const kind of ['tap', 'drag', 'muted', 'cancelled', 'grab']) {
    it(`a lift before the timer never opens a menu for a ${kind} press (#14277)`, () => {
      const { canvas, press, holds } = harness();
      press.begin(finger(100, 100), { hold: kind !== 'grab' });
      mock.timers.tick(50);
      if (kind === 'drag') assert.equal(press.move(finger(120, 100), 50), false);
      if (kind === 'cancelled') press.cancel();
      if (kind === 'muted') forgetTouchLongPress(canvas, { button: 2, clientX: 100, clientY: 100 } as MouseEvent);
      // A muted hold consumes the lift without opening a second menu (#9223).
      assert.equal(press.end(kind === 'tap' ? 50 : 650), kind === 'muted');
      mock.timers.tick(HOLD_MS);
      flushFrame();
      assert.deepEqual(holds, []);
    });
  }

  it('a lift exactly at the threshold between the timer and the next frame opens the menu once (#14277)', () => {
    const { press, holds } = harness();
    press.begin(finger(100, 100));
    mock.timers.tick(HOLD_MS + 10);
    assert.equal(press.end(HOLD_MS), true);
    flushFrame();
    assert.deepEqual(holds, [[100, 100]]);
  });

  it('a new press before the pending frame drops the old hold: no menu for the new finger', () => {
    const { press, holds } = harness();
    press.begin(finger(100, 100));
    mock.timers.tick(HOLD_MS + 10);
    press.begin(finger(200, 200)); // lift and re-press within one frame
    flushFrame();
    assert.deepEqual(holds, [], 'the stale frame must not open a menu at the new press');
    mock.timers.tick(HOLD_MS + 10);
    flushFrame();
    assert.deepEqual(holds, [[200, 200]], 'the new press still holds on its own timer');
  });

  it('a move before HOLD_MS still cancels the hold as before', () => {
    const { press, holds } = harness();
    press.begin(finger(100, 100));
    mock.timers.tick(100);
    assert.equal(press.move(finger(120, 100), 100), false);
    mock.timers.tick(HOLD_MS);
    flushFrame();
    assert.deepEqual(holds, []);
  });
});
