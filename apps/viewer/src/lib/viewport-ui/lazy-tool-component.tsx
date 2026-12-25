/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { useContext, useState, useSyncExternalStore, type ComponentType } from 'react';
import { isChunkLoadError } from '@/lib/chunk-load-error';
import { recoverChunkLoad } from '@/lib/chunk-version-skew';
import { captureUnavailableChunk, ChunkBoundaryContext } from '@/lib/lazy-chunk';

type AttemptSnapshot =
  | { status: 'idle' }
  | { status: 'loading'; promise: Promise<void> }
  | { status: 'loaded'; component: ComponentType }
  | { status: 'failed'; error: unknown };

interface AttemptStore {
  getSnapshot: () => AttemptSnapshot;
  subscribe: (onChange: () => void) => () => void;
}

const noopUnsubscribe = () => {};
const noopSubscribe = () => noopUnsubscribe;

export function lazyToolComponent(
  load: () => Promise<ComponentType>,
  chunk?: string,
): { Component: ComponentType; ready: () => Promise<void> } {
  let loaded: ComponentType | null = null;
  let pending: Promise<ComponentType> | null = null;

  const start = (): Promise<ComponentType> => {
    pending ??= load().then(
      (component) => { loaded = component; return component; },
      (error: unknown) => {
        pending = null;
        throw error; // a later open tries the network again
      },
    );
    return pending;
  };

  function createAttemptStore(hasBoundary: boolean): AttemptStore {
    if (loaded) {
      const settled: AttemptSnapshot = { status: 'loaded', component: loaded };
      return { getSnapshot: () => settled, subscribe: noopSubscribe };
    }
    let snapshot: AttemptSnapshot = { status: 'idle' };
    const listeners = new Set<() => void>();
    const notify = () => {
      for (const listener of listeners) listener();
    };
    const begin = () => {
      if (loaded) {
        if (snapshot.status !== 'loaded') snapshot = { status: 'loaded', component: loaded };
        return;
      }
      if (snapshot.status !== 'idle') return;
      const promise = start().then(
        (component) => {
          snapshot = { status: 'loaded', component };
          notify();
        },
        (error: unknown) => {
          snapshot = { status: 'failed', error };
          if (isChunkLoadError(error)) {
            recoverChunkLoad(error);
            if (!hasBoundary) {
              captureUnavailableChunk(error, chunk, 'lazy_chunk_unavailable');
              console.warn(`[lazy-tool] "${chunk ?? 'tool'}" unavailable; rendering nothing until retry/reload`, error);
            }
          }
          notify();
        },
      );
      snapshot = { status: 'loading', promise };
    };
    return {
      getSnapshot: () => snapshot,
      subscribe: (onChange) => {
        listeners.add(onChange);
        begin();
        return () => { listeners.delete(onChange); };
      },
    };
  }

  const Component: ComponentType = () => {
    const hasBoundary = useContext(ChunkBoundaryContext);
    const [store] = useState(() => createAttemptStore(hasBoundary));
    const snapshot = useSyncExternalStore(store.subscribe, store.getSnapshot, store.getSnapshot);

    if (loaded) {
      const Loaded = loaded;
      return <Loaded />;
    }
    if (snapshot.status === 'loading') throw snapshot.promise;
    if (snapshot.status === 'failed') {
      if (hasBoundary || !isChunkLoadError(snapshot.error)) throw snapshot.error;
      return null;
    }
    if (snapshot.status === 'loaded') {
      const Loaded = snapshot.component;
      return <Loaded />;
    }
    return null;
  };

  return { Component, ready: async () => { await start(); } };
}
