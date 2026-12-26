/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { extractGeoreferencingOnDemand, type IfcDataStore, type MapConversion, type ProjectedCRS } from '@ifc-lite/parser';
import { foreignPositionFields, getEffectiveGeoreference, type GeorefMutationDataLike } from './effective-georef.js';

/** The georeference fields an edit can change. The others are record ids or follow from the file. */
export const MAP_CONVERSION_FIELDS = [
  'eastings', 'northings', 'orthogonalHeight', 'xAxisAbscissa', 'xAxisOrdinate', 'scale', 'factorX', 'factorY', 'factorZ',
] as const satisfies readonly (keyof MapConversion)[];
export const PROJECTED_CRS_FIELDS = [
  'name', 'description', 'geodeticDatum', 'verticalDatum', 'mapProjection', 'mapZone', 'mapUnit',
] as const satisfies readonly (keyof ProjectedCRS)[];

export interface PendingGeorefField {
  entity: 'projectedCRS' | 'mapConversion';
  field: string;
  value: string | number;
  /** What the file states, as the panel shows it. */
  fileValue?: string | number;
}

/** The store with the georeferencing its file states, minus any component a shared room cleared or omitted (#14805). */
export function asInFile<T extends IfcDataStore | null | undefined>(dataStore: T): T {
  if (!dataStore?.georeferencing || dataStore.sourceGeoreferencing === undefined) return dataStore;
  const source = dataStore.sourceGeoreferencing;
  const room = dataStore.georeferencing;
  const georeferencing = source ? {
    ...source,
    ...(room.mapConversion ? {} : { mapConversion: undefined }),
    ...(room.projectedCRS ? {} : { projectedCRS: undefined }),
  } : null;
  return { ...dataStore, georeferencing };
}

/**
 * The edits as changes of the file: what a shared room made of its georeferencing is one too, also when the pending
 * edits that said so are gone. Components omitted by the room stay absent rather than turning into empty overrides.
 */
export function editsOfFile(dataStore: IfcDataStore | null | undefined, edits: GeorefMutationDataLike | undefined): GeorefMutationDataLike | undefined {
  if (!dataStore?.georeferencing || dataStore.sourceGeoreferencing === undefined) return edits;
  const { mapConversion, projectedCRS } = dataStore.georeferencing;
  const mergedMap = mapConversion || edits?.mapConversion ? { ...mapConversion, ...edits?.mapConversion } : undefined;
  const mergedCrs = projectedCRS || edits?.projectedCRS ? { ...projectedCRS, ...edits?.projectedCRS } : undefined;
  if (!mergedMap && !mergedCrs) return undefined;
  const sourceUnstated = dataStore.sourceGeoreferencing?.mapConversion?.unstated ?? [];
  const roomUnstated = mapConversion?.unstated ?? [];
  const roomExplicit = sourceUnstated.filter((field) => mapConversion && !roomUnstated.includes(field));
  const localExplicit = edits?.explicitMapConversion ?? [];
  const implicit = (edits?.implicitMapConversion ?? []).filter((field) => !localExplicit.includes(field));
  const explicit = [...new Set([...roomExplicit.filter((field) => !implicit.includes(field)), ...localExplicit])];
  return {
    ...(mergedMap ? { mapConversion: mergedMap } : {}),
    ...(mergedCrs ? { projectedCRS: mergedCrs } : {}),
    ...(explicit.length ? { explicitMapConversion: explicit } : {}),
    ...(implicit.length ? { implicitMapConversion: implicit } : {}),
  };
}

/**
 * The pending georeference values that differ from the file. Undo writes the value from before the edit back as a
 * pending value, so a pending value alone does not mean that an edit is in effect. Explicitly supplied coordinates
 * (e.g. a deliberate 0 height) remain in effect, while auto-completed or undone coordinates on geographic/unstated
 * sources are omitted (#15192).
 */
export function pendingGeorefFields(
  dataStore: IfcDataStore | null | undefined, pending: GeorefMutationDataLike | undefined,
): PendingGeorefField[] {
  if (!pending) return [];
  const fileStore = asInFile(dataStore);
  const file = getEffectiveGeoreference(fileStore);
  const sourceGeoref = fileStore ? extractGeoreferencingOnDemand(fileStore) : null;
  // A room hands over whole records, also with the 0 that stands for a coordinate nobody stated.
  const shown = dataStore ? extractGeoreferencingOnDemand(dataStore)?.mapConversion : undefined;
  const sourceUnstated = sourceGeoref?.mapConversion?.unstated;
  const isGeographicSource = sourceGeoref?.projectedCRS?.kind === 'geographic' || sourceGeoref?.source === 'siteLocation';
  const effectiveCrs = pending.projectedCRS?.name !== undefined
    ? { name: pending.projectedCRS.name }
    : sourceGeoref?.projectedCRS;
  const foreign = foreignPositionFields(sourceGeoref, effectiveCrs);
  const isExplicit = (field: string): boolean =>
    pending.explicitMapConversion?.includes(field as keyof MapConversion) === true;
  const isImplicit = (field: string): boolean =>
    pending.implicitMapConversion?.includes(field as keyof MapConversion) === true;
  const isUnstated = (field: string, value: unknown): boolean =>
    shown?.unstated?.some((name) => name === field && value === shown[name]) === true;
  const isUnstatedInFile = (field: string): boolean =>
    sourceUnstated?.includes(field as NonNullable<MapConversion['unstated']>[number]) === true;
  const changed = (entity: PendingGeorefField['entity'], fields: readonly string[]): PendingGeorefField[] => fields.flatMap(field => {
    const value = (pending[entity] as Record<string, string | number | undefined> | undefined)?.[field];
    const fileValue = (file?.[entity] as Record<string, string | number | undefined> | undefined)?.[field];
    if (value === undefined) return [];
    if (entity === 'mapConversion') {
      if (isImplicit(field) && (isGeographicSource || isUnstatedInFile(field))) return [];
      if (isExplicit(field) && (foreign.includes(field) || isUnstatedInFile(field))) return [{ entity, field, value, fileValue }];
      if (isUnstated(field, value)) return [];
    }
    return value === fileValue ? [] : [{ entity, field, value, fileValue }];
  });
  return [...changed('projectedCRS', PROJECTED_CRS_FIELDS), ...changed('mapConversion', MAP_CONVERSION_FIELDS)];
}
