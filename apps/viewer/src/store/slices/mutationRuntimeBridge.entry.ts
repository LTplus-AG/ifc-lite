/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Default (eager) entry for mutation- and schema-backed runtime helpers used
 * by Node unit tests. In the Vite browser bundle (`vite-aliases.ts`), this
 * resolves to `mutationRuntimeBridge.lazy.ts`, hydrated by
 * `ensureMutationAuthoringRuntime()`.
 */

import type { IfcDataStore } from '@ifc-lite/parser';
import type { MutablePropertyView } from '@ifc-lite/mutations';
import { readStoreyInventory } from '@ifc-lite/create';

export { effectiveMetadataRecord as readEffectiveMetadataRecord, extractClassificationSystemsOnDemand as readEffectiveClassificationSystems } from '@ifc-lite/parser';
export { effectiveMutationRelationships as readEffectiveMutationRelationships } from '@/sdk/adapters/query-overlay-relations';
export { editsGeoreferencing as checkEditsGeoreferencing } from '@/lib/geo/georef-changes';
export { planAuthoredResourceCleanup as runAuthoredResourceCleanupPlan } from '@ifc-lite/export';
export { moveInModelAxes as resolveMoveInModelAxes } from '@/lib/model-placement/parent-axes';
export { storeyAttachmentDisplay as readStoreyAttachmentDisplay } from '@/lib/actions/storey-attachment-display';

export function readEffectiveStoreyInventory(
  store: IfcDataStore,
  view: MutablePropertyView,
): ReturnType<typeof readStoreyInventory> | null {
  return readStoreyInventory(store, view);
}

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
