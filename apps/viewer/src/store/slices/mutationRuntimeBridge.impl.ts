/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Lazy implementation target for `mutationRuntimeBridge.lazy.ts`.
 * Uses static named imports (never dynamic namespace imports of barrel
 * packages) so Rolldown tree-shakes unused exports and eager schema-table
 * constants from `@ifc-lite/parser` and `@ifc-lite/export`.
 */

export { effectiveMetadataRecord, extractClassificationSystemsOnDemand } from '@ifc-lite/parser';
export { effectiveMutationRelationships } from '@/sdk/adapters/query-overlay-relations';
export { editsGeoreferencing } from '@/lib/geo/georef-changes';
export { planAuthoredResourceCleanup } from '@ifc-lite/export';
export { moveInModelAxes } from '@/lib/model-placement/parent-axes';
export { readStoreyInventory } from '@ifc-lite/create';
export { storeyAttachmentDisplay } from '@/lib/actions/storey-attachment-display';
