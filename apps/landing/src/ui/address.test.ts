/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import assert from 'node:assert/strict';
import { beforeEach, mock, test } from 'node:test';
import { STOPS } from '../world/journey.ts';
import { Address } from './address.ts';

/** The page as a visitor has it: a sheet, a depth that is open on all of them, and an address bar. */
function page(hash = '', stop = 0) {
  const now = { hash, depth: '', busy: false, written: 0 };
  const address = new Address(stop, (at) => `#${STOPS[at].id}${now.depth && `-${now.depth}`}`, () => now.busy, {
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
  const go = (to: number): void => {
    address.at(to);
    mock.timers.tick(400);
  };
  return { now, address, press, go };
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
  const { now, address } = page('#site', 0);
  for (const stop of [1, 2, 3]) {
    address.at(stop);
    mock.timers.tick(100);
  }
  mock.timers.tick(400);
  assert.deepEqual([now.hash, now.written], ['#storey', 1]);
});

test('a link that opens a depth on the way keeps its address during the flight', () => {
  const { now, address, press, go } = page('#storey-how', 0);
  now.busy = true;
  press('how');
  go(2);
  assert.equal(now.written, 0);
  go(3);
  now.busy = false;
  address.changed();
  mock.timers.tick(400);
  assert.deepEqual([now.hash, now.written], ['#storey-how', 0]);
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
