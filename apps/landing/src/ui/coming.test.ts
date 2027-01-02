/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import assert from 'node:assert/strict';
import { beforeEach, mock, test } from 'node:test';
import { AFTER, Coming, LEAST, type Waiting } from './coming.ts';

let now = 0;
/** What waits for the browser's next frame. While `held`, new shaders keep it from coming. */
let frames = new Map<number, () => void>();
let held = false;
let asked = 0;
mock.method(performance, 'now', () => now);
Object.assign(globalThis, {
  requestAnimationFrame: (next: () => void) => { frames.set(asked += 1, next); return asked; },
  cancelAnimationFrame: (one: number) => { frames.delete(one); },
});
beforeEach(() => {
  now = 5000;
  frames = new Map();
  held = false;
  mock.timers.reset();
  mock.timers.enable({ apis: ['setTimeout'] });
});
const frame = (): void => { for (const [one, next] of [...frames]) if (frames.delete(one)) next(); };
const pass = (ms: number): void => { for (let gone = 0; gone < ms; gone += 10) { now += 10; mock.timers.tick(10); if (!held) frame(); } };

/** A visitor at a stop whose level is not there, and what the page shows and says. */
function page() {
  const at: Waiting = { stop: 2, t: 0, scrolled: 2, mode: 'render', coming: true, flying: false };
  const seen: (string | null)[] = [];
  const heard: string[] = [];
  const coming = new Coming((mode) => seen.push(mode), (mode) => heard.push(mode));
  const picture = (change: Partial<Waiting> = {}): void => coming.frame(Object.assign(at, change));
  return { at, seen, heard, coming, picture };
}

test('it appears after a second at the stop, though no other picture comes, and goes with the first picture of the level', () => {
  const { seen, picture } = page();
  picture();
  pass(AFTER - 10);
  assert.deepEqual(seen, []);
  pass(10);
  assert.deepEqual(seen, ['render']);
  pass(20_000);
  picture({ coming: false });
  assert.deepEqual(seen, ['render', null], 'it goes in the same picture');
});

test('a level that comes within the second needs no word, and the time on the way does not count', () => {
  const { seen, picture } = page();
  for (let t = -0.5; t < -0.03; t += 0.02) { picture({ t }); pass(300); }
  picture({ t: 0 });
  pass(AFTER - 50);
  picture({ coming: false });
  pass(5000);
  assert.deepEqual(seen, []);
});

test('whoever only scrolls through sees and hears nothing', () => {
  const { seen, heard, picture } = page();
  for (let p = 1.5; p < 6.5; p += 0.01) { picture({ stop: Math.round(p), t: p - Math.round(p) }); pass(30); }
  assert.deepEqual([seen, heard], [[], []]);
});

test('a scroll that ends beside a stop has arrived too, and the last bit onto the stop does not begin the second again', () => {
  const { seen, picture } = page();
  for (let t = -0.4; t < 0.29; t += 0.03) { picture({ t }); pass(100); }
  assert.deepEqual(seen, []);
  pass(AFTER);
  assert.deepEqual(seen, ['render']);
  picture({ stop: 3, t: 0.015 });
  pass(AFTER / 2);
  picture({ t: 0 });
  pass(AFTER / 2);
  assert.deepEqual(seen, ['render', null, 'render']);
});

test('a small scroll at the same sheet leaves it there', () => {
  const { seen, picture } = page();
  picture();
  pass(3000);
  for (let t = 0; t < 0.3; t += 0.03) { picture({ t }); pass(100); }
  pass(3000);
  assert.deepEqual(seen, ['render']);
});

test('a page that is held up while its visitor scrolls says nothing, though no picture tells that they move', () => {
  const { at, seen, picture } = page();
  picture();
  held = true;
  for (let i = 0; i < 25; i += 1) { at.scrolled += 0.012; pass(100); }
  assert.deepEqual(seen, []);
  held = false;
  pass(AFTER);
  assert.deepEqual(seen, [], 'the second begins again');
  pass(20);
  assert.deepEqual(seen, ['render']);
});

test('laps that the page takes back by itself are no scrolling, nor is the last bit over the end of a lap', () => {
  const { at, seen, picture } = page();
  picture({ stop: 0, scrolled: 9.998 });
  pass(300);
  at.scrolled = 0.002;
  pass(AFTER - 300);
  assert.deepEqual(seen, ['render']);
});

test('whatever ends the wait also ends the look at the scroll that follows it', () => {
  const { seen, picture } = page();
  picture();
  held = true;
  pass(AFTER + 50);
  picture({ coming: false });
  held = false;
  pass(3000);
  assert.deepEqual(seen, []);
});

test('once there it stays half a second, unless the visitor goes on to another sheet', () => {
  const { seen, picture } = page();
  picture();
  pass(AFTER + 100);
  picture({ coming: false });
  assert.deepEqual(seen, ['render']);
  pass(LEAST - 110);
  assert.deepEqual(seen, ['render']);
  pass(10);
  assert.deepEqual(seen, ['render', null], 'it goes by itself, no other picture may come');
  picture({ stop: 3, coming: true });
  pass(AFTER + 100);
  picture({ stop: 4 });
  assert.deepEqual(seen, ['render', null, 'render', null]);
});

test('what is needed again before it has gone does not make it blink', () => {
  const { seen, picture } = page();
  picture();
  pass(AFTER + 100);
  picture({ coming: false });
  pass(100);
  picture({ mode: 'mesh', coming: true });
  pass(5000);
  assert.deepEqual(seen, ['render', 'mesh']);
});

test('another way of drawing has a second of its own from the click, and is there once it is shown', () => {
  const { seen, picture } = page();
  picture({ coming: false });
  pass(5000);
  picture({ mode: 'mesh', coming: true });
  pass(600);
  picture({ mode: 'drawing' });
  pass(AFTER - 10);
  assert.deepEqual(seen, []);
  pass(10);
  assert.deepEqual(seen, ['drawing']);
  pass(1000);
  picture({ coming: false });
  assert.deepEqual(seen, ['drawing', null]);
});

test('a flight ends it at once, and whatever was about to be said at the stop it leaves', () => {
  const { seen, heard, picture } = page();
  picture();
  pass(AFTER + 100);
  picture({ flying: true, t: 0.001 });
  assert.deepEqual(seen, ['render', null], 'not half a second later');
  for (let i = 0; i < 20; i += 1) { pass(100); picture({ t: 0.001 }); }
  assert.deepEqual([seen, heard], [['render', null], ['render']]);
  // Its last pictures may never come.
  pass(600);
  picture({ flying: false });
  pass(AFTER - 100);
  assert.deepEqual(seen, ['render', null], 'the second begins where it ends');
  pass(100);
  assert.deepEqual(seen, ['render', null, 'render']);
});

test('what the world has known since the last picture counts when the second is over', () => {
  // A flight, another stop, or a level that is there by then: the next picture may still be a long way off.
  for (const change of [{ flying: true }, { stop: 3 }, { coming: false }, { mode: 'mesh' }] satisfies Partial<Waiting>[]) {
    const { at, seen, heard, picture } = page();
    picture();
    pass(900);
    Object.assign(at, change);
    pass(3000);
    assert.deepEqual([seen, heard], [[], []], JSON.stringify(change));
  }
});

test('a click while it is there changes the word at once', () => {
  const { seen, picture } = page();
  picture();
  pass(3000);
  picture({ mode: 'mesh' });
  assert.deepEqual(seen, ['render', 'mesh']);
});

test('a click back to what is there ends it at once, and not after its half second', () => {
  const { seen, picture } = page();
  picture({ mode: 'mesh' });
  pass(AFTER + 100);
  picture({ mode: 'render', coming: false });
  assert.deepEqual(seen, ['mesh', null]);
  pass(5000);
  assert.deepEqual(seen, ['mesh', null]);
});

test('nothing says for ever that something is coming: not for a lost level, until it is tried again, nor on a closed page', () => {
  const { seen, picture, coming } = page();
  picture();
  pass(3000);
  picture({ coming: false });
  pass(30_000);
  assert.deepEqual(seen, ['render', null]);
  picture({ coming: true });
  pass(AFTER);
  assert.deepEqual(seen, ['render', null, 'render']);
  coming.end();
  assert.deepEqual(seen, ['render', null, 'render', null]);
  picture({ stop: 3 });
  coming.end();
  pass(5000);
  assert.equal(seen.length, 4, 'a timer went on');
});

test('it is read out once for each stop', () => {
  const { heard, picture } = page();
  picture();
  pass(3000);
  picture({ mode: 'mesh' });
  picture({ coming: false });
  picture({ coming: true });
  pass(3000);
  picture({ stop: 3, mode: 'render' });
  pass(3000);
  picture({ stop: 2 });
  pass(3000);
  assert.deepEqual(heard, ['render', 'render']);
});
