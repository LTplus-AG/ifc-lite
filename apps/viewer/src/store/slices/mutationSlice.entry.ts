/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Default (eager) entry for `mutationSlice`.
 *
 * Node unit tests import the store directly and invoke synchronous authoring
 * actions without mounting browser lazy hosts, so this default entry re-exports
 * the full slice directly. In the Vite browser bundle (`vite-aliases.ts`), this
 * specifier resolves to `mutationSlice.lazy.ts`, keeping `@ifc-lite/create`,
 * `@ifc-lite/sdk`, `@ifc-lite/parser`, `@ifc-lite/mutations`, and EXPRESS
 * schema tables off the cold startup path until a model loads or an editing
 * surface activates.
 */

import type { StoreApi } from '@/sdk/adapters/types';
import { getOrCreateMutationView } from '@/sdk/adapters/mutation-view';
export { createMutationSlice } from './mutationSlice.js';

export function isMutationAuthoringRuntimeLoaded(): boolean {
  return true;
}

export function ensureMutationAuthoringRuntime(): Promise<void> {
  return Promise.resolve();
}

export function ensureModelMutationView(store: StoreApi, modelId: string): void {
  getOrCreateMutationView(store, modelId);
}
