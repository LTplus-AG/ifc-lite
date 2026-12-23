/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * What the session's georeferencing edits change. The edits alone do not tell: undo and typing the old value back both
 * leave that value behind as an entry (#14719). The answer depends on who asks: the IFCX note compares with the values
 * the panel shows, the count of a STEP export with the records that export edits.
 */

import type { TranslationKey } from '@/i18n';
import { computeAngleToGridNorth, EntityExtractor, extractGeoreferencingOnDemand, getAttributeNamesAcrossSchemas, type IfcDataStore, type MapConversion } from '@ifc-lite/parser';
import { getIfcLengthUnitScale, mergeMapConversion, mergeProjectedCRS, type GeorefMutationDataLike } from './effective-georef';
import { resolveMapAxisDirection } from './map-axis-direction';

/** A cleared text field is an absent one. */
const stated = (value: unknown): unknown => (value === '' || value === null ? undefined : value);

function differs(edited: object | undefined, shown: object | undefined): boolean {
  const values = shown as Record<string, unknown> | undefined;
  return Object.entries(edited ?? {}).some(([field, value]) => stated(value) !== stated(values?.[field]));
}

type Axis = Partial<Pick<MapConversion, 'xAxisAbscissa' | 'xAxisOrdinate'>>;

/** The axis of a conversion that is not rotated. */
const UNROTATED = { xAxisAbscissa: 1, xAxisOrdinate: 0 };
/** An angle typed back returns its axis with the error of cos and sin: 90 degrees gives 6e-17 for 0. */
const TOLERANCE = 1e-8;

/**
 * Whether both state the same rotation; one axis value without the other states none. -180 and 180 degrees are the same.
 * An axis the viewer refuses because it has no direction, such as (0, 0), is only the same as another refused one.
 */
function sameRotation(a: Axis, b: Axis): boolean {
  const refused = ({ xAxisAbscissa, xAxisOrdinate }: Axis): boolean => resolveMapAxisDirection(xAxisAbscissa, xAxisOrdinate) === null;
  if (refused(a) !== refused(b)) return false;
  const degrees = ({ xAxisAbscissa, xAxisOrdinate }: Axis): number => computeAngleToGridNorth(xAxisAbscissa, xAxisOrdinate) ?? 0;
  return Math.abs(Math.sin((degrees(a) - degrees(b)) * Math.PI / 360)) <= TOLERANCE;
}

/**
 * Whether the edited axis values change what the conversion of the file states: its rotation, or a value the panel shows.
 * The rotation decides first, because the values alone do not tell: -1 without an ordinate is no rotation, -1 with
 * ordinate 0 is one of 180 degrees, and so is the step from 1e-9 to -1e-9.
 */
export function changesAxis(file: Axis | undefined, edited: Axis): boolean {
  const fields = (['xAxisAbscissa', 'xAxisOrdinate'] as const).filter(field => edited[field] !== undefined);
  if (fields.length === 0) return false;
  if (!file) return true;
  const after = { xAxisAbscissa: edited.xAxisAbscissa ?? file.xAxisAbscissa, xAxisOrdinate: edited.xAxisOrdinate ?? file.xAxisOrdinate };
  return !sameRotation(file, after)
    || fields.some(field => Math.abs(after[field]! - (file[field] ?? UNROTATED[field])) > TOLERANCE);
}

/**
 * Whether the edits change the georeferencing the panel shows for the file. Undo restores a shown value, so a missing
 * coordinate of an existing conversion is 0, and a missing scale is the default 1 the panel shows for it.
 * Without a data store there is nothing to compare with, and every entry counts.
 */
export function changesGeoreferencing(
  dataStore: IfcDataStore | null | undefined, edits: GeorefMutationDataLike | undefined,
): boolean {
  if (!edits) return false;
  const file = dataStore ? extractGeoreferencingOnDemand(dataStore) : null;
  const conversion = mergeMapConversion(file?.mapConversion, undefined);
  const { xAxisAbscissa, xAxisOrdinate, ...others } = edits.mapConversion ?? {};
  return changesAxis(conversion, { xAxisAbscissa, xAxisOrdinate })
    || differs(others, conversion && { ...conversion, scale: conversion.scale ?? 1 })
    || differs(edits.projectedCRS, mergeProjectedCRS(file?.projectedCRS, undefined, getIfcLengthUnitScale(dataStore)));
}

type DeletedEntities = { isDeleted(id: number): boolean } | null | undefined;

/** Whether writing `edited` over the file's first record of `types` changes it. Without a record a new one is written. */
function changesRecord(
  dataStore: IfcDataStore | null | undefined, view: DeletedEntities, types: readonly string[], edited: object | undefined,
): boolean {
  const entries = Object.entries(edited ?? {}).filter(([, value]) => value !== undefined);
  if (entries.length === 0) return false;
  // @raw-entity-enumeration-ok the record of the file that the STEP export edits in place; a deleted one is replaced by a new record
  const id = types.flatMap(type => dataStore?.entityIndex?.byType.get(type) ?? []).find(candidate => !view?.isDeleted(candidate));
  // @raw-entity-enumeration-ok point read of the record found above
  const ref = id === undefined ? undefined : dataStore?.entityIndex?.byId.get(id);
  const record = ref && dataStore?.source?.length ? new EntityExtractor(dataStore.source).extractEntity(ref) : null;
  if (!record) return true;
  const names = getAttributeNamesAcrossSchemas(record.type);
  return entries.some(([field, value]) => {
    const slot = names.indexOf(field.charAt(0).toUpperCase() + field.slice(1));
    if (slot < 0) return false; // no attribute of this record, so the export does not write it
    if (field === 'mapUnit' && value !== '') return true; // the export always writes a unit as a new record
    return (value === '' ? null : value) !== (record.attributes[slot] ?? null);
  });
}

/**
 * Whether a STEP export with these edits writes other georeferencing records than the file has. It reads the records
 * themselves: a value from property sets has none, so typing it back still writes new ones, and 0 replaces a missing
 * coordinate. `view` tells which records the session deleted.
 */
export function writesGeoreferencing(
  dataStore: IfcDataStore | null | undefined, edits: GeorefMutationDataLike | undefined, view: DeletedEntities,
): boolean {
  return changesRecord(dataStore, view, ['IFCMAPCONVERSION', 'IFCMAPCONVERSIONSCALED'], edits?.mapConversion)
    || changesRecord(dataStore, view, ['IFCPROJECTEDCRS'], edits?.projectedCRS);
}

/**
 * A model's pending georeferencing edits, as the warnings before they are lost count them, and the note to show when
 * the model's own file does not hold them. An edit counts whether or not that file can hold it: an IFC file has no
 * place for the factors of IfcMapConversionScaled on a plain IfcMapConversion, for example (#14804).
 */
export function pendingGeoreferencing(
  schemaVersion: string, dataStore: IfcDataStore | null | undefined, edits: GeorefMutationDataLike | undefined, view: DeletedEntities,
): { edited: boolean; leftOut: TranslationKey | null } {
  const isIfcx = schemaVersion === 'IFC5';
  if (!isIfcx && writesGeoreferencing(dataStore, edits, view)) return { edited: true, leftOut: null };
  const edited = changesGeoreferencing(dataStore, edits);
  return { edited, leftOut: !edited ? null : isIfcx ? 'exportDialog.ifcxGeorefNote' : 'exportDialog.georefNotWrittenNote' };
}
