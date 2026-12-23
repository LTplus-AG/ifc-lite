/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * What the session's georeferencing edits change. The edits alone do not tell: undo and typing the old value back both
 * leave that value behind as an entry (#14719). The answer depends on who asks: the IFCX note compares with the values
 * the panel shows, the count of a STEP export with the records that export edits.
 */

import { EntityExtractor, extractGeoreferencingOnDemand, getAttributeNamesAcrossSchemas, type IfcDataStore } from '@ifc-lite/parser';
import { getIfcLengthUnitScale, mergeMapConversion, mergeProjectedCRS, type GeorefMutationDataLike } from './effective-georef';

/** A cleared text field is an absent one. */
const stated = (value: unknown): unknown => (value === '' || value === null ? undefined : value);

/** An angle typed back returns its axis with the error of cos and sin: 90 degrees gives 6e-17 for 0. */
const AXIS_TOLERANCE = 1e-8;
const AXES: ReadonlySet<string> = new Set(['xAxisAbscissa', 'xAxisOrdinate']);

function sameShown(field: string, edited: unknown, shown: unknown): boolean {
  if (AXES.has(field) && typeof edited === 'number' && typeof shown === 'number') return Math.abs(edited - shown) <= AXIS_TOLERANCE;
  return stated(edited) === stated(shown);
}

function differs(edited: object | undefined, shown: object | undefined): boolean {
  const values = shown as Record<string, unknown> | undefined;
  return Object.entries(edited ?? {}).some(([field, value]) => !sameShown(field, value, values?.[field]));
}

/**
 * Whether the edits change the georeferencing the panel shows for the file. Undo restores a shown value, so a missing
 * coordinate of an existing conversion is 0, and a missing rotation or scale is the default the panel shows for it.
 * Without a data store there is nothing to compare with, and every entry counts.
 */
export function changesGeoreferencing(
  dataStore: IfcDataStore | null | undefined, edits: GeorefMutationDataLike | undefined,
): boolean {
  if (!edits) return false;
  const file = dataStore ? extractGeoreferencingOnDemand(dataStore) : null;
  const conversion = mergeMapConversion(file?.mapConversion, undefined);
  return differs(edits.mapConversion, conversion && {
    ...conversion, xAxisAbscissa: conversion.xAxisAbscissa ?? 1, xAxisOrdinate: conversion.xAxisOrdinate ?? 0, scale: conversion.scale ?? 1,
  }) || differs(edits.projectedCRS, mergeProjectedCRS(file?.projectedCRS, undefined, getIfcLengthUnitScale(dataStore)));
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
