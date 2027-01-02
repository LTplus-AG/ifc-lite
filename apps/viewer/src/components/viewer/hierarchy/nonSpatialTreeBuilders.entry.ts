/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Default (eager) entry for non-spatial hierarchy builders used by Node unit
 * tests. In Vite browser builds (`vite-aliases.ts`), this resolves to
 * `nonSpatialTreeBuilders.lazy.ts`.
 */

import * as impl from './nonSpatialTreeBuilders.impl.js';

export type NonSpatialTreeBuilders = typeof impl;

export function useNonSpatialTreeBuilders(_enabled: boolean): {
  builders: NonSpatialTreeBuilders | undefined;
  ready: boolean;
  error: Error | null;
  retry: () => void;
} {
  return { builders: impl, ready: true, error: null, retry: () => {} };
}
