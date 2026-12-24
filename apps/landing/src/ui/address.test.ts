/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import assert from 'node:assert/strict';
import { beforeEach, mock, test } from 'node:test';
import { STOPS } from '../world/journey.ts';
import { Address } from './address.ts';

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
    mock.timers.tick(400);
  };
  /** With a picture: every frame tells the sheet. */
  const frame = (to: number): void => {
    now.stop = to;
    address.at(to);
  };
  const go = (to: number): void => {
    frame(to);
    mock.timers.tick(400);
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
    mock.timers.tick(100);
  }
  mock.timers.tick(400);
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
  mock.timers.tick(400);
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
  mock.timers.tick(400);
  assert.deepEqual([now.hash, now.written], ['#bolt', 0]);
});

test('closing the index puts back the address of the sheet behind it, at once', () => {
  for (const [name, stop, depth, expected] of [['#index', 3, '', '#storey'], ['#credits', 5, 'proof', '#node-proof'], ['#docs', 1, '', '#city'], ['#index', 0, '', '']] as const) {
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
  mock.timers.tick(400);
  assert.deepEqual([now.hash, now.written], ['#bolt-what', 0]);
});
