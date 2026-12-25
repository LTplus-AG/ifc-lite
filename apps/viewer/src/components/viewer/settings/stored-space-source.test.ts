/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import '@/test/setup-dom.js';
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { StoredSpace } from '@/lib/storage/in-use-lock';
import { createStoredSpaceSource } from './stored-space-source.js';

const space = (used: number): StoredSpace => ({ used, free: 0, inUse: 0, unchecked: 0 });
const settle = () => new Promise(done => setTimeout(done, 0));

/** A source whose measurements are answered by hand, in any order. */
function byHand() {
  const asked: Array<(used: number) => void> = [];
  const source = createStoredSpaceSource(() => new Promise(done => { asked.push(used => done(space(used))); }));
  return { source, asked };
}
const lookAgain = () => {
  window.dispatchEvent(new Event('focus'));
  document.dispatchEvent(new Event('visibilitychange'));
};

describe('the measured space of the stored models (#14851)', () => {
  it('ignores an older measurement that answers after a newer one', async () => {
    const { source, asked } = byHand();
    let told = 0;
    const stop = source.subscribe(() => { told++; });
    void source.measure();
    assert.equal(asked.length, 2);
    asked[1](2);
    await settle();
    asked[0](1);
    await settle();
    assert.deepEqual([source.current(), told], [space(2), 1]);
    stop();
  });

  it('measures for the first who looks, and no more once nobody does', async () => {
    const { source, asked } = byHand();
    const stops = [source.subscribe(() => {}), source.subscribe(() => {})];
    assert.equal(asked.length, 1, 'the second one gets the same measurement');
    stops[0]();
    lookAgain();
    assert.equal(asked.length, 3, 'someone still looks');
    stops[1]();
    lookAgain();
    assert.equal(asked.length, 3, 'nobody looks');
    source.subscribe(() => {})();
    assert.equal(asked.length, 4, 'looking again measures again');
  });
});
