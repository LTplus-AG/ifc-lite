/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The store churn counters (#6957) wrap every store write and notification.
 * The wrapper must stay transparent: forward `replace` (zustand's setState is
 * overloaded on it) and both listener arguments, while counting each write and
 * each notification once. Typed without casts in the #13379 cleanup.
 */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createStore } from 'zustand/vanilla';
import { diffCounters, perfCounters } from '@ifc-lite/load-trace';
import { withStoreChurnCounters } from './perf-churn.js';

describe('withStoreChurnCounters', () => {
  it('counts each write and notification, forwarding replace and both listener arguments', () => {
    type S = { a: number; b?: number };
    // A one-way, process-wide switch, safe because node:test runs each file in
    // its own process. Enable before subscribing so the counting listener
    // wrapper is used.
    perfCounters.enable();
    const store = createStore<S>()(withStoreChurnCounters<S>(() => ({ a: 1, b: 2 })));
    const seen: Array<[number, number]> = [];
    store.subscribe((state, previous) => seen.push([state.a, previous.a]));
    const before = perfCounters.read();
    store.setState({ a: 3 });
    assert.deepEqual(store.getState(), { a: 3, b: 2 }, 'a write without replace is forwarded as a merge, not forced to replace');
    store.setState({ a: 4 }, true);
    assert.deepEqual(store.getState(), { a: 4 }, 'replace is forwarded, so the omitted key is dropped');
    // #13805: returning the same state counts as a write without notifying subscribers.
    store.setState(state => state, false);
    assert.deepEqual(seen, [[3, 1], [4, 3]], 'the counting listener wrapper passes state and previous through');
    assert.deepEqual(diffCounters(perfCounters.read(), before), { 'store.setState': 3, 'store.notifications': 2 }, 'each write and each notification is counted once');
  });
});
