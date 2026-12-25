/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import assert from 'node:assert/strict';
import { afterEach, beforeEach, mock, test } from 'node:test';
import { watchContext } from './context-loss.js';

class Tab extends EventTarget {
  hidden = false;
  turn(hidden: boolean): void {
    this.hidden = hidden;
    this.dispatchEvent(new Event('visibilitychange'));
  }
}

class Canvas extends EventTarget {
  marked = false;
  toggleAttribute(_name: string, on = !this.marked): boolean {
    return (this.marked = on);
  }
}

function watch() {
  const [canvas, page, stop, told] = [new Canvas(), new Tab(), new AbortController(), [] as string[]];
  const pictured = watchContext(canvas, stop.signal, { lost: () => told.push('lost'), back: () => told.push('back'), gone: () => told.push('gone') }, page);
  const lose = (): Event => {
    const event = new Event('webglcontextlost', { cancelable: true });
    canvas.dispatchEvent(event);
    return event;
  };
  return { canvas, page, stop, told, lose, pictured, restore: () => canvas.dispatchEvent(new Event('webglcontextrestored')) };
}

beforeEach(() => mock.timers.enable({ apis: ['setTimeout'] }));
afterEach(() => mock.timers.reset());

test('a context that comes back in time is taken up again, as often as it happens', () => {
  const { canvas, told, lose, restore, pictured } = watch();
  for (let i = 0; i < 3; i += 1) {
    assert.ok(lose().defaultPrevented, 'without that the browser never gives it back');
    mock.timers.tick(5000);
    assert.ok(canvas.marked);
    restore();
    assert.ok(canvas.marked, 'the card is back, but nothing is drawn yet');
    pictured();
    assert.ok(!canvas.marked);
    mock.timers.tick(60_000);
  }
  assert.deepEqual(told, ['lost', 'back', 'lost', 'back', 'lost', 'back']);
});

test('one that stays away is given up after six seconds', () => {
  const { told, lose } = watch();
  lose();
  mock.timers.tick(5999);
  assert.deepEqual(told, ['lost']);
  mock.timers.tick(1);
  assert.deepEqual(told, ['lost', 'gone']);
});

test('a hidden tab does not count: the visitor comes back to the picture', () => {
  const { page, told, lose, restore } = watch();
  page.turn(true);
  lose();
  mock.timers.tick(3_600_000);
  page.turn(false);
  mock.timers.tick(1500);
  restore();
  mock.timers.tick(60_000);
  assert.deepEqual(told, ['lost', 'back']);
});

test('nothing is told once the world has ended', () => {
  const { stop, told, lose } = watch();
  lose();
  stop.abort();
  mock.timers.tick(60_000);
  assert.deepEqual(told, ['lost']);
});
