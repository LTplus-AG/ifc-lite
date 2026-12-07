/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { it } from 'node:test';
import assert from 'node:assert/strict';
import { PhotorealParking } from './photoreal-park.js';

const item = () => ({ disposed: 0, dispose() { this.disposed++; } });

it('a stopped Render session stays warm for its owner, then is disposed (#12386)', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const parking = new PhotorealParking<ReturnType<typeof item>, string>(1000);
  const a = item();
  parking.park(a, 'viewport');
  t.mock.timers.tick(999);
  assert.equal(parking.take('viewport'), a, 'the same owner resumes it');
  assert.equal(a.disposed, 0);
  assert.equal(parking.take('viewport'), null, 'taken once');

  parking.park(a, 'viewport');
  t.mock.timers.tick(1000);
  assert.equal(a.disposed, 1, 'disposed when nobody resumes it in time');
  assert.equal(parking.take('viewport'), null);
});

it('a parked Render session never leaks to another owner (#12386)', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const parking = new PhotorealParking<ReturnType<typeof item>, string>(1000);
  const a = item();
  const b = item();
  parking.park(a, 'one');
  assert.equal(parking.take('two'), null);
  assert.equal(a.disposed, 1, 'another owner disposes it');

  parking.park(a, 'one');
  parking.park(b, 'one');
  assert.equal(a.disposed, 2, 'parking another replaces it');
  parking.clear();
  assert.equal(b.disposed, 1);
  t.mock.timers.tick(1000);
  assert.equal(b.disposed, 1, 'a cleared item is disposed once');
});
