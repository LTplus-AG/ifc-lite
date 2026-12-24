/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { useContext, useRef, type ComponentType } from 'react';
import { isChunkLoadError } from '@/lib/chunk-load-error';
import { recoverChunkLoad } from '@/lib/chunk-version-skew';
import { captureUnavailableChunk, ChunkBoundaryContext } from '@/lib/lazy-chunk';

export function lazyToolComponent(
  load: () => Promise<ComponentType>,
  chunk?: string,
): { Component: ComponentType; ready: () => Promise<void> } {
  let loaded: ComponentType | null = null;
  let pending: Promise<ComponentType> | null = null;
  let suspendedFailure: unknown = null;
  const start = (): Promise<ComponentType> => {
    pending ??= load().then(
      (component) => { loaded = component; return component; },
      (error: unknown) => {
        pending = null;
        if (isChunkLoadError(error)) {
          recoverChunkLoad(error);
          captureUnavailableChunk(error, chunk, 'lazy_chunk_unavailable');
          console.warn(`[lazy-tool] "${chunk ?? 'tool'}" unavailable; rendering nothing until retry/reload`, error);
        }
        throw error; // a later open tries the network again
      },
    );
    return pending;
  };
  const Component: ComponentType = () => {
    const hasBoundary = useContext(ChunkBoundaryContext);
    const mountedFailure = useRef<unknown>(null);
    if (suspendedFailure !== null && mountedFailure.current === null) {
      mountedFailure.current = suspendedFailure;
      suspendedFailure = null;
    }
    if (mountedFailure.current !== null && !hasBoundary) return null;
    if (!loaded) {
      const started = start().catch((error: unknown) => {
        if (isChunkLoadError(error) && !hasBoundary) {
          suspendedFailure = error;
          return null;
        }
        throw error;
      });
      throw started;
    }
    const Loaded = loaded;
    return <Loaded />;
  };
  return { Component, ready: async () => { await start(); } };
}
