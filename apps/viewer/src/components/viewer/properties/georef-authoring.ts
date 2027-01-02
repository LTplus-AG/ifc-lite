/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { inferMapUnitScaleFromLabel, normalizeMapUnitName, type GeoreferenceInfo, type MapConversion, type ProjectedCRS } from '@ifc-lite/parser';
import { toast } from '@/components/ui/toast';
import type { useTranslation } from '@/i18n';
import { posthog } from '@/lib/analytics';
import {
  foreignPositionFields,
  mergeMapConversion,
  mergeProjectedCRS,
  hasUnreadableProjectUnit,
  resolveEpsetMapUnitScale,
  type GeorefMutationDataLike,
} from '@/lib/geo/effective-georef';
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
  const model = () => useViewerStore.getState().models.get(modelId);
  const askedModel = model();
  const askedFor = askedModel?.ifcDataStore;
  const drop = () => {
    if (!isCurrent()) return;
    onDropped?.();
    toast.error(t('properties.georef.changeNotSaved'));
  };
  void ensureMutationAuthoringRuntime().then(() => {
    const current = model();
    if (!current || (askedFor !== undefined ? current.ifcDataStore !== askedFor : !askedModel)) drop();
    else if (isCurrent()) action();
  }, (error: unknown) => {
    console.warn('[georef] mutation authoring runtime unavailable:', error);
    drop();
  });
}

/**
 * Merge a model's file georeference with session mutations, preserving
 * IFC2x3 `ePSet_MapConversion` map-unit scaling and foreign-position masking.
 */
export function mergeEffectiveGeoref(
  georef: GeoreferenceInfo | null,
  mutations: GeorefMutationDataLike | undefined,
  lengthUnitScale: number,
) {
  const baseCRS = mergeProjectedCRS(georef?.projectedCRS, mutations?.projectedCRS, lengthUnitScale);
  const mergedCRS = baseCRS
    ? { ...baseCRS, mapUnitScale: resolveEpsetMapUnitScale(georef?.source, baseCRS.mapUnitScale, lengthUnitScale) }
    : undefined;
  const mergedConversion = hasUnreadableProjectUnit(georef) ? undefined : mergeMapConversion(
    georef?.mapConversion,
    mutations?.mapConversion,
    mutations?.explicitMapConversion,
    mutations?.implicitMapConversion,
    foreignPositionFields(georef, mergedCRS),
  );
  return { mergedCRS, mergedConversion };
}

/**
 * Read the model's current effective CRS and MapConversion from live store state.
 * Called inside deferred `withGeorefMutationRuntime` callbacks so queued edits
 * record the live previous value and preserve positions written while loading (#15338).
 */
export function readLiveGeoref(
  georef: GeoreferenceInfo | null,
  modelId: string,
  lengthUnitScale: number,
) {
  const mutations = useViewerStore.getState().georefMutations.get(modelId);
  return { mutations, ...mergeEffectiveGeoref(georef, mutations, lengthUnitScale) };
}

/** Default MapConversion field writes that preserve any live coordinate values already written. */
export function defaultMapConversionFields(liveConversion?: MapConversion) {
  return [
    { field: 'eastings', value: liveConversion?.eastings ?? 0, oldValue: liveConversion?.eastings },
    { field: 'northings', value: liveConversion?.northings ?? 0, oldValue: liveConversion?.northings },
    { field: 'orthogonalHeight', value: liveConversion?.orthogonalHeight ?? 0, oldValue: liveConversion?.orthogonalHeight },
    { field: 'xAxisAbscissa', value: liveConversion?.xAxisAbscissa ?? 1, oldValue: liveConversion?.xAxisAbscissa },
    { field: 'xAxisOrdinate', value: liveConversion?.xAxisOrdinate ?? 0, oldValue: liveConversion?.xAxisOrdinate },
    // The store computes Scale from the project and map units when creating a conversion (#14602).
    ...(liveConversion?.scale === undefined ? [] : [{ field: 'scale', value: liveConversion.scale, oldValue: liveConversion.scale }]),
  ];
}

/** Pre-warm the authoring runtime when an editable georef section or dialog opens. */
export function preloadGeorefMutationRuntime(): void {
  if (isMutationAuthoringRuntimeLoaded()) return;
  void ensureMutationAuthoringRuntime().catch((error: unknown) => {
    console.warn('[georef] mutation authoring runtime unavailable:', error);
  });
}

export function beginGeorefEdit(modelId: string, t: ReturnType<typeof useTranslation>['t']) {
  return beginEdit(modelId, t, 'georef');
}

/** Site attributes are independent of the model's projected CRS and map conversion. */
export function beginSiteEdit(modelId: string, t: ReturnType<typeof useTranslation>['t']) {
  return beginEdit(modelId, t, 'site');
}

// Placement still requires Model. Only enter on an explicit write, and keep
// the panel the user was working in visible when Model opens its inspector.
function beginEdit(modelId: string, t: ReturnType<typeof useTranslation>['t'], target: 'georef' | 'site') {
  const state = useViewerStore.getState();
  const permission = dataMutationPermission(state, modelId);
  if (!permission.allowed) {
    toast.error(t(mutationDenialKey(permission.reason)));
    return false;
  }
  const refused = target === 'georef' ? georefEditRefusal(getModelForRef(state, modelId)?.ifcDataStore) : null;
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
  modelId: string, t: ReturnType<typeof useTranslation>['t'], verticalCrs: string, originalVerticalDatum: string | undefined,
): void {
  withGeorefMutationRuntime(modelId, t, () => {
    const state = useViewerStore.getState();
    const wasEditing = state.editEnabled;
    const liveOldValue = state.georefMutations.get(modelId)?.projectedCRS?.verticalDatum ?? originalVerticalDatum;
    if (!saveGeorefField(modelId, t, 'projectedCRS', 'verticalDatum', verticalCrs, liveOldValue)) return;
    posthog.capture('georeference_set', { method: 'crs_field', entity: 'projectedCRS', field: 'verticalDatum' });
    if (!wasEditing) useViewerStore.getState().exitModelWorkspace();
  });
}

const EPSG_UNIT_CODES: Readonly<Record<string, string>> = {
  M: 'METRE', KM: 'KILOMETRE', FT: 'FOOT', FTUS: 'US SURVEY FOOT', IN: 'INCH', YD: 'YARD',
  LK: 'LINK', LKCLA: "CLARKE'S LINK", FTGC: 'GOLD COAST FOOT', FTCLA: "CLARKE'S FOOT",
  YDCLA: "CLARKE'S YARD", YDCL: "CLARKE'S YARD", YDIND: 'INDIAN YARD', YDSE: 'BRITISH YARD (SEARS 1922)',
  GLM: 'GERMAN LEGAL METRE', CHSE: 'BRITISH CHAIN (SEARS 1922)', 'CHSE(T)': 'BRITISH CHAIN (SEARS 1922 TRUNCATED)',
  FTSE: 'BRITISH FOOT (SEARS 1922)',
};

export function epsgFields(result: EpsgResult, original?: ProjectedCRS) {
  const raw = result.unit.trim();
  const mapped = EPSG_UNIT_CODES[raw.toUpperCase()];
  const normalized = mapped ?? normalizeMapUnitName(raw);
  const mapUnit = mapped ?? (inferMapUnitScaleFromLabel(normalized) !== undefined ? normalized : raw);
  const values = {
    name: `EPSG:${result.code}`, description: result.name, geodeticDatum: result.datum,
    mapProjection: result.projection, mapUnit,
  };
  return (Object.keys(values) as Array<keyof typeof values>).flatMap(field => {
    const value = values[field];
    return value ? [{ field, value, oldValue: original?.[field] }] : [];
  });
}
