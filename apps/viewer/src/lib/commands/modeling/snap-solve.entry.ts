/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Default (eager) entry for `snap-solve` used by Node unit tests. In Vite
 * browser builds (`vite-aliases.ts`), this resolves to `snap-solve.lazy.ts`
 * so `Viewport.tsx` does not pull `@ifc-lite/create`, `schema-tables`, or
 * `parser-lazy` before a modeling command runs.
 */

export {
  NO_MODIFIERS,
  modelSnapSources,
  pointerAim,
  solveCommandSnap,
  type CommandSnapInput,
  type PointerAim,
  type PointerModifiers,
} from './snap-solve.js';

export function isSnapSolveLoaded(): boolean { return true; }

export function hydrateSnapSolve(): Promise<void> {
  return Promise.resolve();
}
