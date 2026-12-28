/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Cold-boot lazy facade for `authored-grid-meshes.ts`, aliased in
 * `vite-aliases.ts`. Keeps `@ifc-lite/create`'s grid extractor out of the
 * initial viewer boot bundle until authored mutation/editor state exists.
 */

import { useSyncExternalStore } from 'react';

export type AuthoredGridModule = typeof import('./authored-grid-meshes.js');

interface LoadState {
  readonly mod: AuthoredGridModule | null;
  readonly error: unknown;
}

const MAX_AUTO_RETRIES = 2;
const RETRY_BASE_MS = 1000;

let state: LoadState = { mod: null, error: null };
let loading: Promise<void> | null = null;
let autoRetries = 0;
let retryTimer: ReturnType<typeof setTimeout> | null = null;
const listeners = new Set<() => void>();

function notify(): void {
  for (const listener of listeners) listener();
}

function clearRetryTimer(): void {
  if (retryTimer !== null) {
    clearTimeout(retryTimer);
    retryTimer = null;
  }
}

function startLoad(isAutoRetry: boolean): void {
  if (state.mod || loading) return;
  clearRetryTimer();
  if (!isAutoRetry) autoRetries = 0;
  if (state.error !== null) {
    state = { mod: null, error: null };
    notify();
  }
  loading = import('./authored-grid-meshes.js').then(
    (mod) => {
      loading = null;
      autoRetries = 0;
      state = { mod, error: null };
      notify();
    },
    (error: unknown) => {
      loading = null;
      state = { mod: null, error };
      console.warn('[authored-grid-meshes] Failed to load authored grid renderer:', error);
      notify();
      if (listeners.size > 0 && autoRetries < MAX_AUTO_RETRIES) {
        autoRetries += 1;
        retryTimer = setTimeout(() => {
          retryTimer = null;
          if (!state.mod && listeners.size > 0) startLoad(true);
        }, RETRY_BASE_MS * autoRetries);
      }
    },
  );
}

export function ensureAuthoredGridModuleLoaded(): void {
  startLoad(false);
}

export function getAuthoredGridLoadError(): unknown {
  return state.error;
}

const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
    if (listeners.size === 0) clearRetryTimer();
  };
};
const getSnapshot = () => state;

export function useAuthoredGridModule(): AuthoredGridModule | null {
  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot).mod;
}
