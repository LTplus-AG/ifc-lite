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

let cached: AuthoredGridModule | null = null;
let loading: Promise<void> | null = null;
const listeners = new Set<() => void>();

export function ensureAuthoredGridModuleLoaded(): void {
  if (cached || loading) return;
  loading = import('./authored-grid-meshes.js').then(
    (mod) => {
      cached = mod;
      for (const listener of listeners) listener();
    },
    (error: unknown) => {
      loading = null;
      console.warn('[authored-grid-meshes] Failed to load authored grid renderer:', error);
    },
  );
}

const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
};
const getSnapshot = () => cached;

export function useAuthoredGridModule(): AuthoredGridModule | null {
  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
}
