/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * What the session's georeferencing edits change. The edits alone do not tell: undo and typing the old value back both
 * leave that value behind as an entry (#14719). The answer depends on who asks: an IFCX export compares with the values
 * the panel shows, the count of a STEP export with the records that export edits.
 */

import type { TranslationKey } from '@/i18n';
import {
  declaresMapConversionScaled, isExpressibleMapUnit, resolveIfc5Georeference, type Ifc5Georeference, type Ifc5GeoreferenceLeftOut,
} from '@ifc-lite/export';
import type { MutablePropertyView } from '@ifc-lite/mutations';
import {
  computeAngleToGridNorth, EntityExtractor, extractGeoreferencingOnDemand, getAttributeNamesAcrossSchemas, parseSourceHeader,
  type IfcDataStore, type MapConversion,
} from '@ifc-lite/parser';
import { mapStepSchema } from '@/lib/export/artifact-naming';
import { getIfcLengthUnitScale, mergeMapConversion, mergeProjectedCRS, type GeorefMutationDataLike } from './effective-georef';
import { resolveMapAxisDirection } from './map-axis-direction';
import { asInFile, editsOfFile, MAP_CONVERSION_FIELDS, pendingGeorefFields, PROJECTED_CRS_FIELDS } from './pending-georef-fields';

/** A cleared text field is an absent one. */
const stated = (value: unknown): unknown => (value === '' || value === null ? undefined : value);

/** Whether one of `fields` differs. A room hands over whole records, whose ids and markers are no edits. */
function differs(fields: readonly string[], edited: object | undefined, shown: object | undefined): boolean {
  const values = shown as Record<string, unknown> | undefined;
  return Object.entries(edited ?? {}).some(([field, value]) => fields.includes(field) && stated(value) !== stated(values?.[field]));
}

/** The scale and the factors of a conversion, 1 where it states none. */
const scales = (conversion: MapConversion | undefined) => ({
  scale: conversion?.scale ?? 1, factorX: conversion?.factorX ?? 1, factorY: conversion?.factorY ?? 1, factorZ: conversion?.factorZ ?? 1,
});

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
 * coordinate of an existing conversion is 0, and a missing scale or factor is the default 1 the model is shown with.
 * Without a data store there is nothing to compare with, and every entry counts.
 */
export function changesGeoreferencing(
  dataStore: IfcDataStore | null | undefined, edits: GeorefMutationDataLike | undefined,
): boolean {
  if (!edits) return false;
  const file = dataStore ? extractGeoreferencingOnDemand(asInFile(dataStore)) : null;
  const conversion = mergeMapConversion(file?.mapConversion, undefined);
  const { xAxisAbscissa, xAxisOrdinate, ...others } = edits.mapConversion ?? {};
  return changesAxis(conversion, { xAxisAbscissa, xAxisOrdinate })
    || differs(MAP_CONVERSION_FIELDS, others, conversion && { ...conversion, ...scales(conversion) })
    || differs(PROJECTED_CRS_FIELDS, edits.projectedCRS, mergeProjectedCRS(file?.projectedCRS, undefined, getIfcLengthUnitScale(dataStore)));
}

type DeletedEntities = { isDeleted(id: number): boolean } | null | undefined;

const CONVERSIONS = ['IFCMAPCONVERSION', 'IFCMAPCONVERSIONSCALED'];
const FACTORS = ['factorX', 'factorY', 'factorZ'] as const;

/** The file's first record of `types`. */
function firstRecord(dataStore: IfcDataStore | null | undefined, view: DeletedEntities, types: readonly string[]) {
  // @raw-entity-enumeration-ok the record of the file that the STEP export edits in place; a deleted one is replaced by a new record
  const id = types.flatMap(type => dataStore?.entityIndex?.byType.get(type) ?? []).find(candidate => !view?.isDeleted(candidate));
  // @raw-entity-enumeration-ok point read of the record found above
  const ref = id === undefined ? undefined : dataStore?.entityIndex?.byId.get(id);
  return ref && dataStore?.source?.length ? new EntityExtractor(dataStore.source).extractEntity(ref) : null;
}

/** The STEP export writes the three factors together or not at all. */
const allFactors = (edited: Partial<MapConversion> | undefined): boolean => FACTORS.every(field => Number.isFinite(edited?.[field]));

/** Whether writing `edited` over the file's first record of `types` changes it. Without a record a new one is written. */
function changesRecord(
  dataStore: IfcDataStore | null | undefined, view: DeletedEntities, types: readonly string[], edited: object | undefined,
): boolean {
  const entries = Object.entries(edited ?? {}).filter(([, value]) => value !== undefined);
  if (entries.length === 0) return false;
  const record = firstRecord(dataStore, view, types);
  if (!record) return true;
  const names = getAttributeNamesAcrossSchemas(record.type);
  return entries.some(([field, value]) => {
    const slot = names.indexOf(field.charAt(0).toUpperCase() + field.slice(1));
    if (slot < 0) return false; // no attribute of this record, so the export does not write it
    if (FACTORS.some(factor => factor === field) && !allFactors(edited)) return false;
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
  return changesRecord(dataStore, view, CONVERSIONS, edits?.mapConversion)
    || changesRecord(dataStore, view, ['IFCPROJECTEDCRS'], edits?.projectedCRS);
}

/**
 * Whether the edits hold a value that a STEP file of `schemaVersion` does not get: a unit the export cannot write, which
 * leaves the CRS without one, or a changed factor. Only IfcMapConversionScaled has factors: the export fills those of
 * such a record, or writes a new one where the schema has the class. It does not turn the file's plain IfcMapConversion
 * into one.
 */
function losesValues(
  schemaVersion: string, dataStore: IfcDataStore | null | undefined, edits: GeorefMutationDataLike | undefined, view: DeletedEntities,
): boolean {
  const unit = edits?.projectedCRS?.mapUnit;
  if (unit && !isExpressibleMapUnit(unit)) return true;
  const edited = edits?.mapConversion;
  if (FACTORS.every(field => edited?.[field] === undefined)) return false;
  const shown = scales(dataStore ? extractGeoreferencingOnDemand(dataStore)?.mapConversion : undefined);
  if (FACTORS.every(field => (edited?.[field] ?? shown[field]) === shown[field])) return false;
  if (!allFactors(edited)) return true;
  const record = firstRecord(dataStore, view, CONVERSIONS);
  if (record) return record.type.toUpperCase() !== 'IFCMAPCONVERSIONSCALED';
  // The export keeps the file's own FILE_SCHEMA (IFC4X3_RC4, say) unless it converts to another schema.
  const target = mapStepSchema(schemaVersion);
  const header = dataStore?.schemaVersion !== target ? undefined
    : dataStore.sourceHeader ?? (dataStore.source?.length ? parseSourceHeader(dataStore.source) : undefined);
  return !declaresMapConversionScaled(header?.schemaIdentifiers?.[0] ?? target);
}

/** Why an IFCX file has no georeferencing, or not all of it (#14805). */
const IFCX_NOTES = {
  notCarried: 'exportDialog.ifcxGeoref.notCarried', epsgCode: 'exportDialog.ifcxGeoref.epsgCode', geographic: 'exportDialog.ifcxGeoref.geographic',
  mapUnit: 'exportDialog.ifcxGeoref.mapUnit', incomplete: 'exportDialog.ifcxGeoref.incomplete', invalid: 'exportDialog.ifcxGeoref.invalid',
  factors: 'exportDialog.ifcxGeoref.factors', recordEdits: 'exportDialog.ifcxGeoref.recordEdits',
} as const satisfies Record<Ifc5GeoreferenceLeftOut['reason'], TranslationKey>;

export const ifcxGeorefNotes = (leftOut: readonly Ifc5GeoreferenceLeftOut[]): TranslationKey[] => leftOut.map(({ reason }) => IFCX_NOTES[reason]);

/** The edits in effect, for an IFCX export. An undone edit leaves the 0 the panel shows for a coordinate the file does not state. */
export function ifcxGeorefEdits(dataStore: IfcDataStore | null | undefined, pending: GeorefMutationDataLike | undefined): GeorefMutationDataLike | undefined {
  const edits = editsOfFile(dataStore, pending);
  if (!changesGeoreferencing(dataStore, edits)) return undefined;
  const inEffect: { mapConversion: Record<string, unknown>; projectedCRS: Record<string, unknown> } = { mapConversion: {}, projectedCRS: {} };
  const file = dataStore ? extractGeoreferencingOnDemand(asInFile(dataStore)) : null;
  for (const { entity, field, value } of pendingGeorefFields(dataStore, edits)) {
    // A factor of 0 is shown as 1, which an undone edit leaves behind.
    if (value !== 1 || !file?.mapConversion?.zeroFactors?.some((name) => name === field)) inEffect[entity][field] = value;
  }
  return inEffect;
}

/**
 * The georeferencing an IFCX export writes, and what it leaves out. `changesOnly`: that of the edits alone. Without
 * `applyMutations` it is what the file itself states, whatever a shared room made of it.
 */
export function ifcxGeoreferencing(
  dataStore: IfcDataStore | null | undefined, edits: GeorefMutationDataLike | undefined, mutationView: MutablePropertyView | null | undefined, changesOnly: boolean, applyMutations = true,
): Ifc5Georeference {
  if (!dataStore) return { leftOut: [] };
  const applied = applyMutations ? { mutationView, georefMutations: ifcxGeorefEdits(dataStore, edits) } : {};
  return resolveIfc5Georeference({ dataStore, ...applied, applyMutations, changesOnly });
}

/**
 * A model's pending georeferencing edits. `edited` is what the warnings before they are lost count, `written` whether
 * the model's own file gets any of them, and `leftOut` the note to show when it does not get all. One edit can do both:
 * a plain IfcMapConversion takes new Eastings but not the factors changed beside them (#14804).
 */
export function pendingGeoreferencing(
  schemaVersion: string, dataStore: IfcDataStore | null | undefined, edits: GeorefMutationDataLike | undefined, view: MutablePropertyView | null | undefined,
): { edited: boolean; written: boolean; leftOut: TranslationKey | null } {
  if (schemaVersion === 'IFC5') {
    const changed = changesGeoreferencing(dataStore, editsOfFile(dataStore, edits)), none = { edited: false, written: false, leftOut: null };
    if (!changed && dataStore?.georeferencing !== null) return none;
    const { value, cleared = false, leftOut } = ifcxGeoreferencing(dataStore, edits, view, true);
    if (!changed && !cleared) return none;
    // Neither written nor left out is an edit that says the same in metres: the model's own file has it already.
    return { edited: true, written: cleared || value !== undefined, leftOut: ifcxGeorefNotes(leftOut)[0] ?? null };
  }
  const written = writesGeoreferencing(dataStore, edits, view);
  const leftOut = written ? losesValues(schemaVersion, dataStore, edits, view) : changesGeoreferencing(dataStore, edits);
  return { edited: written || leftOut, written, leftOut: leftOut ? 'exportDialog.georefNotWrittenNote' : null };
}
