/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { ProjectedCRS } from '@ifc-lite/parser';
import { toast } from '@/components/ui/toast';
import type { useTranslation } from '@/i18n';
import { posthog } from '@/lib/analytics';
import { useViewerStore } from '@/store';
import { ensureMutationAuthoringRuntime, isMutationAuthoringRuntimeLoaded } from '@/store/slices/mutationSlice.entry';
import { findReferenceSpatialModel } from '@/hooks/ingest/federationAlign';
import { dataMutationPermission, mutationDenialKey, mutationPermission } from '@/store/mutation-permission';
import { georefEditRefusal } from '@/lib/geo/georef-edit-refusal';
import { shownRefusal } from '@/lib/refusal';
import { getModelForRef } from '@/sdk/adapters/model-compat';
import type { EpsgResult } from './epsg-lookup-results';

/**
 * Run a georeference write to `modelId` at once when the authoring runtime is loaded, else hydrate it first.
 * A write that had to wait is dropped silently once `isCurrent` says the user withdrew it. If the runtime
 * did not load, or the model was closed or replaced meanwhile, the user is told and `onDropped` runs instead.
 */
export function withGeorefMutationRuntime(
  modelId: string,
  t: ReturnType<typeof useTranslation>['t'],
  action: () => void,
  { isCurrent = () => true, onDropped }: { isCurrent?: () => boolean; onDropped?: () => void } = {},
): void {
  if (isMutationAuthoringRuntimeLoaded()) {
    action();
    return;
  }
  const source = () => useViewerStore.getState().models.get(modelId)?.ifcDataStore;
  const askedFor = source();
  const drop = () => {
    if (!isCurrent()) return;
    onDropped?.();
    toast.error(t('properties.georef.changeNotSaved'));
  };
  void ensureMutationAuthoringRuntime().then(() => {
    if (source() !== askedFor) drop();
    else if (isCurrent()) action();
  }, (error: unknown) => {
    console.warn('[georef] mutation authoring runtime unavailable:', error);
    drop();
  });
}

/** Pre-warm the authoring runtime when an editable georef section or dialog opens. */
export function preloadGeorefMutationRuntime(): void {
  if (isMutationAuthoringRuntimeLoaded()) return;
  void ensureMutationAuthoringRuntime().catch((error: unknown) => {
    console.warn('[georef] mutation authoring runtime unavailable:', error);
  });
}

// Placement still requires Model. Only enter on an explicit write, and keep
// the panel the user was working in visible when Model opens its inspector.
export function beginGeorefEdit(modelId: string, t: ReturnType<typeof useTranslation>['t']) {
  const state = useViewerStore.getState();
  const permission = dataMutationPermission(state, modelId);
  if (!permission.allowed) {
    toast.error(t(mutationDenialKey(permission.reason)));
    return false;
  }
  const refused = georefEditRefusal(getModelForRef(state, modelId)?.ifcDataStore);
  if (refused) {
    toast.error(shownRefusal(refused, t));
    return false;
  }
  if (!state.editEnabled && state.enterModelWorkspace({ modelId, startIn3D: true })) {
    if (state.sidebarActivePanel !== useViewerStore.getState().sidebarActivePanel) {
      state.showWorkspacePanel(state.sidebarActivePanel);
    }
  }
  const result = mutationPermission(useViewerStore.getState(), modelId);
  if (!result.allowed) toast.error(t(mutationDenialKey(result.reason)));
  return result.allowed;
}

export function isVerticalDatumTarget(modelId: string, siteContextModels = useViewerStore.getState().siteContextModels): boolean {
  const state = useViewerStore.getState();
  // Loaded surroundings have a height reference of their own; they must not stand in for the project's.
  const hosts = new Map([...state.models].filter(([id]) => !siteContextModels.has(id)));
  const referenceModelId = findReferenceSpatialModel({ ...state, models: hosts })?.modelId;
  if (referenceModelId) return referenceModelId === modelId;
  return hosts.size === 1 && hosts.has(modelId);
}

export function saveGeorefField(
  modelId: string,
  t: ReturnType<typeof useTranslation>["t"],
  entity: "projectedCRS" | "mapConversion",
  field: string,
  value: string | number,
  oldValue: string | number | undefined,
): boolean {
  if (!beginGeorefEdit(modelId, t)) return false;
  const setGeorefField = useViewerStore.getState().setGeorefField;
  if (!setGeorefField) return false;
  return !setGeorefField(modelId, entity, field, value, oldValue);
}

/** One-click height declaration for surroundings. The write needs the Model workspace, but it is no request to start modelling. */
export function declareVerticalDatum(
  modelId: string, t: ReturnType<typeof useTranslation>['t'], verticalCrs: string, oldValue: string | undefined,
): void {
  withGeorefMutationRuntime(modelId, t, () => {
    const wasEditing = useViewerStore.getState().editEnabled;
    if (!saveGeorefField(modelId, t, 'projectedCRS', 'verticalDatum', verticalCrs, oldValue)) return;
    posthog.capture('georeference_set', { method: 'crs_field', entity: 'projectedCRS', field: 'verticalDatum' });
    if (!wasEditing) useViewerStore.getState().exitModelWorkspace();
  });
}

export function epsgFields(result: EpsgResult, original?: ProjectedCRS) {
  const unit = result.unit.toUpperCase();
  const mapUnit = unit.includes('US') && (unit.includes('SURVEY') || unit.includes('FTUS'))
    ? 'US SURVEY FOOT'
    : unit === 'M' || unit.includes('METRE') || unit.includes('METER') ? 'METRE'
      : unit === 'FT' || unit.includes('FOOT') || unit.includes('FEET') ? 'FOOT' : result.unit;
  const values = {
    name: `EPSG:${result.code}`, description: result.name, geodeticDatum: result.datum,
    mapProjection: result.projection, mapUnit,
  };
  return (Object.keys(values) as Array<keyof typeof values>).flatMap(field => {
    const value = values[field];
    return value ? [{ field, value, oldValue: original?.[field] }] : [];
  });
}
