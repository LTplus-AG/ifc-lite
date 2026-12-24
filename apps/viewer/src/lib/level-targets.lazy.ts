/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Cold-boot lazy facade for `level-targets.ts`, aliased in `vite-aliases.ts`.
 * Keeps Exploded-view storey elevation and spatial-group helpers out of the
 * initial viewer boot bundle until Exploded mode is activated.
 */

import { useSyncExternalStore } from 'react';

export type LevelTargetsModule = typeof import('./level-targets.js');

let cached: LevelTargetsModule | null = null;
let loading: Promise<void> | null = null;
const listeners = new Set<() => void>();

export function ensureLevelTargetsLoaded(): void {
  if (cached || loading) return;
  loading = import('./level-targets.js').then(
    (mod) => {
      cached = mod;
      for (const listener of listeners) listener();
    },
    (error: unknown) => {
      loading = null;
      console.warn('[level-targets] Failed to load exploded level targets:', error);
    },
  );
}

const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
};
const getSnapshot = () => cached;

export function useLevelTargetsModule(): LevelTargetsModule | null {
  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
}
