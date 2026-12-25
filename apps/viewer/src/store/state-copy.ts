/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Commits a store write without enumerating the whole state again.
 *
 * zustand builds each new state with `Object.assign({}, state, patch)`. The
 * viewer state has over 1,700 own keys (every slice's fields and actions), more
 * than V8 keeps in an object with fast properties, so `Object.assign` has to
 * collect and sort the keys of a dictionary on every write. That enumeration,
 * not the copying, was about three quarters of the cost of an update. The keys
 * only change when a write adds one, so this middleware remembers them and
 * copies by name.
 *
 * The committed state is what zustand would have built: a new plain object
 * with the same own keys in the same order, so spreading or enumerating
 * `getState()` still sees every field and action.
 *
 * The remembered keys belong to one state object. Any other object found as
 * the current state (the initial one, or one installed with `replace`) is
 * enumerated afresh.
 *
 * Sits directly inside `withStoreChurnCounters`, so each write still passes
 * through the counted `set` exactly once, and outside the middlewares that
 * rewrite a patch.
 */

import type { StateCreator } from 'zustand';

/** The keys `Object.assign` would copy, in its order. */
function enumerableKeys<S extends object>(source: S): (keyof S)[] {
  const symbols = Object.getOwnPropertySymbols(source).filter((key) => Object.prototype.propertyIsEnumerable.call(source, key));
  return [...Object.keys(source), ...symbols] as (keyof S)[];
}

/** A getter in a patch may write to the store itself, in the middle of the write. */
function hasGetter(patch: object): boolean {
  return Reflect.ownKeys(patch).some((key) => Object.getOwnPropertyDescriptor(patch, key)?.get !== undefined);
}

export function withKeyedStateCopy<T extends object>(creator: StateCreator<T>): StateCreator<T> {
  return (set, get, api) => {
    let keysOf: T | undefined;
    let keys: (keyof T)[] = [];
    let known = new Set<keyof T>();

    const copyWith = (state: T, patch: T | Partial<T>): T => {
      if (state !== keysOf) {
        keys = enumerableKeys(state);
        known = new Set(keys);
        keysOf = state;
      }
      const next = {} as T;
      for (const key of keys) next[key] = state[key];
      for (const key of enumerableKeys<Partial<T>>(patch)) {
        next[key] = patch[key]!;
        if (known.has(key)) continue;
        known.add(key);
        keys.push(key);
      }
      keysOf = next;
      return next;
    };

    const keyedSet = (partial: T | Partial<T> | ((state: T) => T | Partial<T>), replace?: boolean) => {
      const patch = typeof partial === 'function' ? partial(get()) : partial;
      // Read after the updater ran: it may itself have written to the store.
      const state = get();
      const merges = !replace && !Object.is(patch, state) && typeof patch === 'object' && patch !== null && !hasGetter(patch);
      if (merges) {
        set(copyWith(state, patch), true);
        return;
      }
      // zustand itself installs, ignores or merges everything else. A state
      // that this replaces must not be kept in memory from here.
      if (!Object.is(patch, state)) keysOf = undefined;
      if (replace) set(patch as T, true);
      else set(patch);
    };
    api.setState = keyedSet;
    return creator(keyedSet, get, api);
  };
}
