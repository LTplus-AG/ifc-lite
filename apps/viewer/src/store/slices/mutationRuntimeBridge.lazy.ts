/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Cold-boot bridge for mutation-overlay-dependent helpers that are only needed
 * once `ensureMutationAuthoringRuntime()` hydrates `mutationSlice.js`.
 *
 * Pure read-only cold-boot classification (`structural-view.ts` and
 * `physical-objects.ts`) does NOT live here — it uses synchronous
 * `ifc-class-roles.ts` so cold-boot selectors are exact on the first call.
 *
 * Invariant for reactive callers (`effectiveScheduleGroups`, `isTurned` /
 * `resolveMoveInModelAxes`, `readEffectiveMetadataRecord`, etc.):
 * - All authoring panels/hosts (`PropertiesPanelHost`, `renderPanelBody`,
 *   `DeferredRuntimeProviders`, `collabSlice.session`) await
 *   `ensureMutationAuthoringRuntime()` (which awaits `hydrateMutationRuntimeBridge()`)
 *   before mounting or executing writes.
 * - If a cold read triggers `kickOffHydration(...)` before the bridge is ready
 *   (e.g. a view registered before `ensureMutationAuthoringRuntime()` finishes),
 *   `onMutationRuntimeBridgeHydrated` notifies `mutationSlice.lazy.ts` to bump
 *   `mutationVersion`, immediately recomputing every reactive selector/memo.
 */

import type { ClassificationSystemNames, EffectiveRelationshipOverlay, IfcDataStore } from '@ifc-lite/parser';
import type { IfcAttributeValue, MutablePropertyView } from '@ifc-lite/mutations';
import type { GeorefMutationDataLike } from '@/lib/geo/effective-georef';
import type { Move } from '@/lib/model-placement/displayed-move';
import type { resolve } from '@/i18n/registry';
import type { ViewerState } from '@/store';

type ImplMod = typeof import('./mutationRuntimeBridge.impl.js');

let bridge: ImplMod | null = null;
let loading: Promise<void> | null = null;
const hydrationListeners = new Set<() => void>();

const EMPTY_OVERLAY: EffectiveRelationshipOverlay = { relationships: [], supersededSourceIds: new Set() };

export function isMutationRuntimeBridgeLoaded(): boolean {
  return bridge !== null;
}

export function onMutationRuntimeBridgeHydrated(listener: () => void): () => void {
  if (bridge) {
    listener();
    return () => {};
  }
  hydrationListeners.add(listener);
  return () => { hydrationListeners.delete(listener); };
}

export function hydrateMutationRuntimeBridge(): Promise<void> {
  if (bridge) return Promise.resolve();
  loading ??= import('./mutationRuntimeBridge.impl.js').then(
    (mod) => {
      bridge = mod;
      const pending = [...hydrationListeners];
      hydrationListeners.clear();
      for (const listener of pending) listener();
    },
    (error: unknown) => {
      loading = null;
      throw error;
    },
  );
  return loading;
}

function kickOffHydration(caller: string): void {
  void hydrateMutationRuntimeBridge().catch((error: unknown) => {
    console.warn(`[mutationRuntimeBridge] Failed to hydrate for ${caller}:`, error);
  });
}

export function readEffectiveMetadataRecord(
  dataStore: IfcDataStore,
  expressId: number,
  mutationView?: MutablePropertyView | null,
): ReturnType<ImplMod['effectiveMetadataRecord']> {
  if (!bridge) {
    kickOffHydration('readEffectiveMetadataRecord');
    return null;
  }
  return bridge.effectiveMetadataRecord(dataStore, expressId, mutationView ?? undefined);
}

export function readEffectiveMutationRelationships(
  store: IfcDataStore,
  view: MutablePropertyView,
): EffectiveRelationshipOverlay {
  if (!bridge) {
    if (view.hasPendingChanges()) kickOffHydration('readEffectiveMutationRelationships');
    return EMPTY_OVERLAY;
  }
  return bridge.effectiveMutationRelationships(store, view);
}

export function checkEditsGeoreferencing(
  schemaVersion: string,
  dataStore: IfcDataStore | null | undefined,
  edits: GeorefMutationDataLike | undefined,
  view: { isDeleted(id: number): boolean } | null | undefined,
): boolean {
  if (bridge) return bridge.editsGeoreferencing(schemaVersion, dataStore, edits, view);
  if (edits) kickOffHydration('checkEditsGeoreferencing');
  if (schemaVersion === 'IFC5' && dataStore?.sourceGeoreferencing !== undefined) {
    const stated = dataStore.sourceGeoreferencing;
    if (stated && !(stated.source === 'siteLocation' && stated.projectedCRS?.name === 'EPSG:4326')) {
      if ((Boolean(stated.mapConversion) && !dataStore.georeferencing?.mapConversion)
        || (Boolean(stated.projectedCRS) && !dataStore.georeferencing?.projectedCRS)) {
        return true;
      }
    }
  }
  return Boolean(edits);
}

export function runAuthoredResourceCleanupPlan(
  dataStore: IfcDataStore,
  view: MutablePropertyView,
  candidates: ReadonlySet<number>,
  protectedValues: Iterable<IfcAttributeValue>,
): ReturnType<ImplMod['planAuthoredResourceCleanup']> {
  if (!bridge) {
    kickOffHydration('runAuthoredResourceCleanupPlan');
    return { entityIds: new Set(), retainedImageUris: new Set() };
  }
  return bridge.planAuthoredResourceCleanup(dataStore, view, candidates, protectedValues);
}

export function resolveMoveInModelAxes(
  state: Partial<Pick<ViewerState, 'models' | 'mutationViews'>>,
  modelId: string,
  expressId: number,
  move: Move,
  displayAxes = false,
): [number, number, number] {
  if (bridge) return bridge.moveInModelAxes(state, modelId, expressId, move, displayAxes);
  if (state.mutationViews?.get(modelId)) kickOffHydration('resolveMoveInModelAxes');
  return [move[0], move[2], -move[1]];
}

export function readEffectiveStoreyInventory(
  store: IfcDataStore,
  view: MutablePropertyView,
): ReturnType<ImplMod['readStoreyInventory']> | null {
  if (bridge) return bridge.readStoreyInventory(store, view);
  kickOffHydration('readEffectiveStoreyInventory');
  return null;
}

export function readStoreyAttachmentDisplay(
  s: ViewerState,
  modelId: string,
  entityId: number,
  value: unknown,
  t?: typeof resolve,
  propertyName?: string,
): ReturnType<ImplMod['storeyAttachmentDisplay']> {
  if (bridge) return bridge.storeyAttachmentDisplay(s, modelId, entityId, value, t, propertyName);
  kickOffHydration('readStoreyAttachmentDisplay');
  return null;
}

export function readEffectiveClassificationSystems(
  store: IfcDataStore,
  view?: MutablePropertyView | null,
): ClassificationSystemNames {
  if (bridge) return bridge.extractClassificationSystemsOnDemand(store, view ?? undefined);
  kickOffHydration('readEffectiveClassificationSystems');
  return { names: [], unresolved: false };
}
