/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Store churn counters (#6957), as ONE middleware around the whole viewer
 * store rather than an edit per slice:
 *
 *   store.setState        every write, from a slice's `set` or `useViewerStore.setState`
 *   store.notifications   subscriber callbacks run by those writes; each one
 *                         re-evaluates that subscriber's selector, so this is the
 *                         selector re-evaluation count `useViewerStore(selector)` causes
 *
 * It must be the OUTERMOST middleware: inner ones (visibility invalidation)
 * replace `api.setState` with a wrapper that calls the `set` handed to them,
 * which is this counted one, so every write is counted exactly once. With
 * counters off each write pays one boolean test; subscriptions are wrapped
 * only while counters are on.
 */

import type { StateCreator } from 'zustand';
import { perfCount, perfCounters } from '@ifc-lite/load-trace';

export function withStoreChurnCounters<T>(creator: StateCreator<T>): StateCreator<T> {
  return (set, get, api) => {
    // zustand's setState is overloaded on `replace`; forward the caller's
    // arguments untouched rather than re-picking an overload.
    const countedSet: typeof set = (...args: unknown[]) => {
      perfCount('store.setState');
      Reflect.apply(set, undefined, args);
    };
    api.setState = countedSet;
    const subscribe = api.subscribe;
    api.subscribe = (listener) => subscribe(perfCounters.enabled
      ? (state, previous) => { perfCount('store.notifications'); listener(state, previous); }
      : listener);
    return creator(countedSet, get, api);
  };
}
