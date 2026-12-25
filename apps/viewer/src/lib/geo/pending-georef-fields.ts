/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { extractGeoreferencingOnDemand, type IfcDataStore, type MapConversion, type ProjectedCRS } from '@ifc-lite/parser';
import { getEffectiveGeoreference, type GeorefMutationDataLike } from './effective-georef.js';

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
  return mergedMap || mergedCrs ? { ...(mergedMap ? { mapConversion: mergedMap } : {}), ...(mergedCrs ? { projectedCRS: mergedCrs } : {}) } : undefined;
}

/**
 * The pending georeference values that differ from the file. Undo writes the value from before the edit back as a
 * pending value, so a pending value alone does not mean that an edit is in effect.
 */
export function pendingGeorefFields(
  dataStore: IfcDataStore | null | undefined, pending: GeorefMutationDataLike | undefined,
): PendingGeorefField[] {
  if (!pending) return [];
  const file = getEffectiveGeoreference(asInFile(dataStore));
  // A room hands over whole records, also with the 0 that stands for a coordinate nobody stated.
  const shown = dataStore ? extractGeoreferencingOnDemand(dataStore)?.mapConversion : undefined;
  const isUnstated = (field: string, value: unknown): boolean =>
    shown?.unstated?.some((name) => name === field && value === shown[name]) === true;
  const changed = (entity: PendingGeorefField['entity'], fields: readonly string[]): PendingGeorefField[] => fields.flatMap(field => {
    const value = (pending[entity] as Record<string, string | number | undefined> | undefined)?.[field];
    const fileValue = (file?.[entity] as Record<string, string | number | undefined> | undefined)?.[field];
    return value === undefined || value === fileValue || (entity === 'mapConversion' && isUnstated(field, value)) ? [] : [{ entity, field, value, fileValue }];
  });
  return [...changed('projectedCRS', PROJECTED_CRS_FIELDS), ...changed('mapConversion', MAP_CONVERSION_FIELDS)];
}
