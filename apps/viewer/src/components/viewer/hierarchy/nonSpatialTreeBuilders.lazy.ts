/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Browser lazy hook for non-spatial hierarchy grouping builders (`type`,
 * `ifc-type`, `material`, `groups`), mirroring `usePresentationLayerBuilder`.
 */

import { useSyncExternalStore } from 'react';
import type * as Impl from './nonSpatialTreeBuilders.impl.js';

export type NonSpatialTreeBuilders = typeof Impl;

interface Loaded { builders?: NonSpatialTreeBuilders; error: Error | null }

let state: Loaded = { error: null };
let pending: Promise<void> | undefined;
const listeners = new Set<() => void>();

function publish(next: Loaded): void {
  state = next;
  for (const listener of listeners) listener();
}

/** Requests the module unless it is here or on its way. A failed request is forgotten, so the next call asks again. */
function load(): void {
  if (state.builders || pending) return;
  if (state.error) publish({ error: null });
  pending = import('./nonSpatialTreeBuilders.impl.js').then(
    (builders) => { pending = undefined; publish({ builders, error: null }); },
    (error: unknown) => {
      pending = undefined;
      console.warn('[hierarchy] non-spatial tree builders unavailable:', error);
      publish({ error: error instanceof Error ? error : new Error(String(error)) });
    },
  );
}

function subscribeAndLoad(listener: () => void): () => void {
  listeners.add(listener);
  load();
  return () => { listeners.delete(listener); };
}
const subscribeToNothing = () => () => {};
const read = () => state;

/** A failed load ends in `error`, never in an endless `ready: false`; `retry` requests the module again. */
export function useNonSpatialTreeBuilders(enabled: boolean): {
  builders: NonSpatialTreeBuilders | undefined;
  ready: boolean;
  error: Error | null;
  retry: () => void;
} {
  const { builders, error } = useSyncExternalStore(enabled ? subscribeAndLoad : subscribeToNothing, read, read);
  return { builders, ready: !enabled || Boolean(builders), error: enabled ? error : null, retry: load };
}
