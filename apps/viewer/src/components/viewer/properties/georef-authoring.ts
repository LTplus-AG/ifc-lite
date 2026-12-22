/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { extractGeoreferencingOnDemand, type ProjectedCRS } from '@ifc-lite/parser';
import { toast } from '@/components/ui/toast';
import type { useTranslation } from '@/i18n';
import { posthog } from '@/lib/analytics';
import { useViewerStore } from '@/store';
import { findReferenceSpatialModel } from '@/hooks/ingest/federationAlign';
import { dataMutationPermission, mutationDenialKey, mutationPermission } from '@/store/mutation-permission';
import type { EpsgResult } from './epsg-lookup-results';
import { isGeographicCrsRecord } from './georef-notices';

// Placement still requires Model. Only enter on an explicit write, and keep
// the panel the user was working in visible when Model opens its inspector.
export function beginGeorefEdit(modelId: string, t: ReturnType<typeof useTranslation>['t']) {
  const state = useViewerStore.getState();
  const permission = dataMutationPermission(state, modelId);
  if (!permission.allowed) {
    toast.error(t(mutationDenialKey(permission.reason)));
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
  const dataStore = useViewerStore.getState().models.get(modelId)?.ifcDataStore;
  if (entity === "projectedCRS" && dataStore && isGeographicCrsRecord(extractGeoreferencingOnDemand(dataStore))) {
    toast.error(t('properties.georef.geographicCrsReadOnly'));
    return false;
  }
  if (!beginGeorefEdit(modelId, t)) return false;
  const setGeorefField = useViewerStore.getState().setGeorefField;
  if (!setGeorefField) return false;
  setGeorefField(modelId, entity, field, value, oldValue);
  return true;
}

/** One-click height declaration for surroundings. The write needs the Model workspace, but it is no request to start modelling. */
export function declareVerticalDatum(
  modelId: string, t: ReturnType<typeof useTranslation>['t'], verticalCrs: string, oldValue: string | undefined,
): void {
  const wasEditing = useViewerStore.getState().editEnabled;
  if (!saveGeorefField(modelId, t, 'projectedCRS', 'verticalDatum', verticalCrs, oldValue)) return;
  posthog.capture('georeference_set', { method: 'crs_field', entity: 'projectedCRS', field: 'verticalDatum' });
  if (!wasEditing) useViewerStore.getState().exitModelWorkspace();
}

/** The map zone an EPSG entry names ("UTM zone 32N", "California zone 3 (ftUS)", "Greenland zone 7 west"), if any. */
function mapZoneOf({ name, projection }: EpsgResult): string | undefined {
  return /\bzone ((?:\d{1,3}[A-Z]{0,2}|[IVX]+)(?: (?:west|east))?)(?![\w.])/.exec(`${name} ${projection ?? ''}`)?.[1];
}

/** `original` is the CRS the pick replaces: its map zone goes with it, its height reference was chosen separately and stays. */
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
  const fields: Array<{ field: keyof typeof values | 'mapZone'; value: string; oldValue?: string }> =
    (Object.keys(values) as Array<keyof typeof values>).flatMap(field => {
      const value = values[field];
      return value ? [{ field, value, oldValue: original?.[field] }] : [];
    });
  // Empty clears the attribute on export.
  const mapZone = mapZoneOf(result) ?? '';
  if (mapZone || original?.mapZone) fields.push({ field: 'mapZone', value: mapZone, oldValue: original?.mapZone });
  return fields;
}
