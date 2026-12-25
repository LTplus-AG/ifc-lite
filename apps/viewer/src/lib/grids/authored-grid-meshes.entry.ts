/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Default (eager) entry for `authored-grid-meshes.ts` used by Node unit tests.
 * In the Vite browser bundle (`vite-aliases.ts`), this resolves to
 * `authored-grid-meshes.lazy.ts`, loading on demand once mutation state exists.
 */

import * as authoredGridMeshes from './authored-grid-meshes.js';

export type AuthoredGridModule = typeof authoredGridMeshes;

export function useAuthoredGridModule(): AuthoredGridModule | null {
  return authoredGridMeshes;
}

export function ensureAuthoredGridModuleLoaded(): void {
  // Already loaded eagerly in the Node test environment.
}

export function getAuthoredGridLoadError(): unknown {
  return null;
}
