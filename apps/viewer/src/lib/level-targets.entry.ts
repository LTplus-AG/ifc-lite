/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Default (eager) entry for `level-targets.ts` used by Node unit tests.
 * In the Vite browser bundle (`vite-aliases.ts`), this resolves to
 * `level-targets.lazy.ts`, loading on demand when Exploded mode activates.
 */

import * as levelTargets from './level-targets.js';

export type LevelTargetsModule = typeof levelTargets;

export function useLevelTargetsModule(): LevelTargetsModule | null {
  return levelTargets;
}

export function ensureLevelTargetsLoaded(): void {
  // Already loaded eagerly in the Node test environment.
}

export function getLevelTargetsLoadError(): unknown {
  return null;
}
