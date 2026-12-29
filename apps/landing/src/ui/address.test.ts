/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import assert from 'node:assert/strict';
import { beforeEach, mock, test } from 'node:test';
import { STOPS } from '../world/journey.ts';
import { Address } from './address.ts';

/** Time goes by in small steps, as it does where nothing hangs. */
const pass = (ms: number): void => { for (let gone = 0; gone < ms; gone += 20) mock.timers.tick(20); };

/** The page as a visitor has it: a sheet, a depth that is open on all of them, and an address bar. */
function page(hash = '', stop = 0) {
  const now = { hash, stop, depth: '', busy: false, written: 0 };
  const reading = { stop: () => now.stop, addressOf: (at: number) => `#${STOPS[at].id}${now.depth && `-${now.depth}`}`, busy: () => now.busy };
  const address = new Address(reading, {
    hash: () => now.hash,
    replace: (next) => {
      now.hash = next;
      now.written += 1;
    },
  });
  const press = (depth: string): void => {
    now.depth = depth;
    address.changed();
    pass(400);
  };
  /** With a picture: every frame tells the sheet. */
  const frame = (to: number): void => {
    now.stop = to;
    address.at(to);
  };
  const go = (to: number): void => {
    frame(to);
    pass(400);
  };
  return { now, address, press, frame, go };
}

beforeEach(() => {
  mock.timers.reset();
  mock.timers.enable({ apis: ['setTimeout'] });
});

test('a depth is in the address from the moment it opens until it closes', () => {
  const { now, press } = page('#storey', 3);
  press('how');
  assert.equal(now.hash, '#storey-how');
  press('proof');
  assert.equal(now.hash, '#storey-proof');
  press('');
  assert.equal(now.hash, '#storey');
});

test('an open depth stays in the address from sheet to sheet', () => {
  const { now, press, go } = page('', 0);
  press('what');
  assert.equal(now.hash, '#site-what');
  go(1);
  assert.equal(now.hash, '#city-what');
});

test('the first sheet has the bare address, and nothing is written where nothing changes', () => {
  const { now, press, go } = page('', 0);
  press('');
  assert.equal(now.written, 0);
  go(1);
  assert.equal(now.hash, '#city');
  go(0);
  assert.equal(now.hash, '');
  assert.equal(now.written, 2);
});

test('an anchor of the page before this one stays until something else is read', () => {
  const { now, press } = page('#perf', 1);
  press('proof');
  assert.equal(now.hash, '#perf');
  press('how');
  assert.equal(now.hash, '#city-how');
});

test('sheets that only fly past, and quick presses, are not written one by one', () => {
  const { now, frame } = page('#site', 0);
  for (const stop of [1, 2, 3]) {
    frame(stop);
    pass(100);
  }
  pass(400);
  assert.deepEqual([now.hash, now.written], ['#storey', 1]);
});

/** A flight that ends when the test says so. */
function flight() {
  let end = (_arrived: boolean): void => {};
  const under = new Promise<boolean>((resolve) => { end = resolve; });
  return { under, end };
}

test('a link that opens a depth on the way keeps its address during the flight', async () => {
  const { now, address, press, go } = page('#storey-how', 0);
  const { under, end } = flight();
  const landed = address.during(under);
  press('how');
  go(2);
  assert.equal(now.written, 0);
  go(3);
  end(true);
  assert.equal(await landed, true);
  pass(400);
  assert.deepEqual([now.hash, now.written], ['#storey-how', 0]);
});

test('a flight that ends because the next one began does not let go of the address', async () => {
  const { now, address, go } = page('#bolt', 0);
  const [first, second] = [flight(), flight()];
  const [one, two] = [address.during(first.under), address.during(second.under)];
  first.end(false);
  await one;
  go(2);
  assert.equal(now.written, 0);
  second.end(true);
  await two;
  go(6);
  assert.deepEqual([now.hash, now.written], ['#bolt', 0]);
});

test('a link followed before the first picture keeps its address, though no frame has told the sheet', async () => {
  const { now, address } = page('#bolt', 0);
  const { under, end } = flight();
  const landed = address.during(under);
  now.stop = 6;
  end(true);
  await landed;
  pass(400);
  assert.deepEqual([now.hash, now.written], ['#bolt', 0]);
});

test('closing the index puts back the address of the sheet behind it, at once', () => {
  for (const [name, stop, depth, expected] of [['#index', 3, '', '#storey'], ['#guides', 2, '', '#building'], ['#modules', 6, 'how', '#bolt-how'], ['#credits', 5, 'proof', '#node-proof'], ['#docs', 1, '', '#city'], ['#index', 0, '', '']] as const) {
    const { now, address } = page(name, stop);
    now.depth = depth;
    address.uncovered();
    assert.equal(now.hash, expected);
  }
});

test('a link in the index leads on: closing it does not take its address away', () => {
  const { now, address } = page('#bolt-what', 3);
  now.busy = true;
  address.uncovered();
  pass(400);
  assert.deepEqual([now.hash, now.written], ['#bolt-what', 0]);
});

test('scrolling on inside a sheet keeps the address waiting, resting lets it go', () => {
  const { now, address, frame } = page('#site', 0);
  frame(1);
  for (let n = 0; n < 20; n += 1) {
    address.scrolled();
    pass(100);
  }
  assert.equal(now.written, 0);
  pass(300);
  assert.deepEqual([now.hash, now.written], ['#city', 1]);
  // On inside the same sheet: there is nothing more to write.
  for (let n = 0; n < 5; n += 1) {
    address.scrolled();
    pass(500);
  }
  assert.equal(now.written, 1);
});

test('a page that hangs in the middle of a scroll writes nothing when it goes on', () => {
  const { now, address, frame } = page('#site', 0);
  frame(1);
  for (let n = 0; n < 5; n += 1) {
    mock.timers.tick(5000);
    address.scrolled();
  }
  assert.equal(now.written, 0);
  pass(400);
  assert.deepEqual([now.hash, now.written], ['#city', 1]);
});

test('leaving the page writes what is waiting, once', () => {
  const { now, address, frame } = page('#site', 0);
  frame(4);
  pass(100);
  address.leave();
  assert.deepEqual([now.hash, now.written], ['#space', 1]);
  address.leave();
  pass(400);
  assert.equal(now.written, 1);
});

test('leaving right after a flight writes where it has led to, as soon as a frame has told it', async () => {
  const { now, address, frame } = page('#site', 0);
  const { under, end } = flight();
  const landed = address.during(under);
  // The sheet changes half way, and the rest of the flight takes longer than the wait.
  frame(1);
  pass(600);
  end(true);
  await landed;
  frame(1);
  address.leave();
  assert.deepEqual([now.hash, now.written], ['#city', 1]);
});

test('leaving the page takes no address away: not that of a flight, not that of the index, not that of a link just followed', async () => {
  const { now, address, frame } = page('#bolt', 0);
  const { under, end } = flight();
  const landed = address.during(under);
  frame(2);
  address.leave();
  assert.deepEqual([now.hash, now.written], ['#bolt', 0]);
  // The flight has ended, and the world has not told its new sheet yet.
  end(true);
  await landed;
  address.leave();
  assert.deepEqual([now.hash, now.written], ['#bolt', 0]);

  const behind = page('#index', 0);
  behind.frame(3);
  behind.now.busy = true;
  behind.address.leave();
  assert.deepEqual([behind.now.hash, behind.now.written], ['#index', 0]);
});
