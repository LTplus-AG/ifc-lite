/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { IfcDataStore, MapConversion, ProjectedCRS } from '@ifc-lite/parser';
import { getEffectiveGeoreference, type GeorefMutationDataLike } from './effective-georef.js';
import { georefValueOrder } from './georef-edit-order.js';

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

/**
 * The pending georeference values that differ from the file. Undo writes the value from before the edit back as a
 * pending value, so a pending value alone does not mean that an edit is in effect. `pendings` holds the values under
 * each id of the model; of several values of one field the one written last counts.
 */
export function pendingGeorefFields(
  dataStore: IfcDataStore | null | undefined, pendings: readonly (GeorefMutationDataLike | undefined)[],
): PendingGeorefField[] {
  if (!pendings.some(Boolean)) return [];
  const file = getEffectiveGeoreference(dataStore);
  const changed = (entity: PendingGeorefField['entity'], fields: readonly string[]): PendingGeorefField[] => fields.flatMap(field => {
    let newest: { value: string | number; order: number } | undefined;
    for (const pending of pendings) {
      const values = pending?.[entity], value = (values as Record<string, string | number | undefined> | undefined)?.[field];
      const order = georefValueOrder(values, field);
      if (value !== undefined && (!newest || order > newest.order)) newest = { value, order };
    }
    const fileValue = (file?.[entity] as Record<string, string | number | undefined> | undefined)?.[field];
    return !newest || newest.value === fileValue ? [] : [{ entity, field, value: newest.value, fileValue }];
  });
  return [...changed('projectedCRS', PROJECTED_CRS_FIELDS), ...changed('mapConversion', MAP_CONVERSION_FIELDS)];
}
