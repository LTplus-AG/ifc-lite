/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Default (eager) entry for mutation- and schema-backed runtime helpers used
 * by Node unit tests. In the Vite browser bundle (`vite-aliases.ts`), this
 * resolves to `mutationRuntimeBridge.lazy.ts`, hydrated by
 * `ensureMutationAuthoringRuntime()`.
 */

export { effectiveMetadataRecord as readEffectiveMetadataRecord } from '@ifc-lite/parser';
export { effectiveMutationRelationships as readEffectiveMutationRelationships } from '@/sdk/adapters/query-overlay-relations';
export { editsGeoreferencing as checkEditsGeoreferencing } from '@/lib/geo/georef-changes';
export { planAuthoredResourceCleanup as runAuthoredResourceCleanupPlan } from '@ifc-lite/export';
export { moveInModelAxes as resolveMoveInModelAxes } from '@/lib/model-placement/parent-axes';

export function isMutationRuntimeBridgeLoaded(): boolean {
  return true;
}

export function hydrateMutationRuntimeBridge(): Promise<void> {
  return Promise.resolve();
}

export function onMutationRuntimeBridgeHydrated(listener: () => void): () => void {
  listener();
  return () => {};
}
