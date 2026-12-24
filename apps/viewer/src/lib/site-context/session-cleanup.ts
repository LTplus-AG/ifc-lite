/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

// Store teardown must not import the planner or style switcher. Both use
// the viewer store, which is still being constructed when modelSlice loads.
type Cleanup = (modelId?: string) => void;
const cleanups = new Map<'plans' | 'drapes' | 'uncut-terrain', Cleanup>();

/** Each module owns its cache. Replacing a module also replaces its callback. */
export function registerSiteContextCleanup(key: 'plans' | 'drapes' | 'uncut-terrain', cleanup: Cleanup): void {
  cleanups.set(key, cleanup);
}

export function releaseSiteContextCaches(modelId?: string): void {
  for (const cleanup of cleanups.values()) cleanup(modelId);
}
