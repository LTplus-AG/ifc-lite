/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { IfcDataStore, MapConversion, ProjectedCRS } from '@ifc-lite/parser';
import { getEffectiveGeoreference, type GeorefMutationDataLike } from './effective-georef.js';
import { mapConversionRotation } from './map-conversion-rotation.js';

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

/** A conversion without an axis is not rotated. Undoing a rotation there leaves this axis as pending values. */
const UNROTATED: Readonly<Record<string, number>> = { xAxisAbscissa: 1, xAxisOrdinate: 0 };

/**
 * The pending georeference values that differ from the file. Undo writes the value from before the edit back as a
 * pending value, so a pending value alone does not mean that an edit is in effect.
 */
export function pendingGeorefFields(
  dataStore: IfcDataStore | null | undefined, pending: GeorefMutationDataLike | undefined,
): PendingGeorefField[] {
  if (!pending) return [];
  const file = getEffectiveGeoreference(dataStore);
  const sameRotation = file?.mapConversion !== undefined
    && mapConversionRotation({ ...file.mapConversion, ...pending.mapConversion }) === mapConversionRotation(file.mapConversion);
  const changed = (
    entity: PendingGeorefField['entity'], fields: readonly string[], values: object | undefined, fileValues: object | undefined,
  ): PendingGeorefField[] => {
    const now = { ...values } as Record<string, string | number | undefined>;
    const before = { ...fileValues } as Record<string, string | number | undefined>;
    return fields.flatMap(field => {
      const value = now[field], fileValue = before[field] ?? (sameRotation ? UNROTATED[field] : undefined);
      return value === undefined || value === fileValue ? [] : [{ entity, field, value, fileValue: before[field] }];
    });
  };
  return [
    ...changed('projectedCRS', PROJECTED_CRS_FIELDS, pending.projectedCRS, file?.projectedCRS),
    ...changed('mapConversion', MAP_CONVERSION_FIELDS, pending.mapConversion, file?.mapConversion),
  ];
}
