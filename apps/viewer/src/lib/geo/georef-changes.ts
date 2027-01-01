/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * What the session's georeferencing edits change. The edits alone do not tell: undo and typing the old value back both
 * leave that value behind as an entry (#14719). The answer depends on who asks: an IFCX export compares with the values
 * the panel shows, the count of a STEP export with the records that export edits.
 *
 * The viewer counts the pending changes from its start on, so this module is part of the startup code. What a file makes
 * of the edits is in `georef-in-file.ts`, which loads with an export.
 */

import {
  computeAngleToGridNorth, EntityExtractor, extractGeoreferencingOnDemand, georeferenceLengthUnitScale, getAttributeNamesAcrossSchemas,
  type IfcDataStore, type MapConversion,
} from '@ifc-lite/parser';
import type { MutablePropertyView, NewEntity } from '@ifc-lite/mutations';
import { foreignPositionFields, getIfcLengthUnitScale, mergeMapConversion, mergeProjectedCRS, type GeorefMutationDataLike } from './effective-georef';
import { resolveMapAxisDirection } from './map-axis-direction';
import { asInFile, editsOfFile, MAP_CONVERSION_FIELDS, PROJECTED_CRS_FIELDS } from './pending-georef-fields';

/** A cleared text field is an absent one. */
const stated = (value: unknown): unknown => (value === '' || value === null ? undefined : value);

/** Whether one of `fields` differs. A room hands over whole records, whose ids and markers are no edits. */
function differs(fields: readonly string[], edited: object | undefined, shown: object | undefined): boolean {
  const values = shown as Record<string, unknown> | undefined;
  return Object.entries(edited ?? {}).some(([field, value]) => fields.includes(field) && stated(value) !== stated(values?.[field]));
}

/** The scale and the factors of a conversion, 1 where it states none. */
export const scales = (conversion: MapConversion | undefined) => ({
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
  dataStore: IfcDataStore | null | undefined, edits: GeorefMutationDataLike | undefined, schemaVersion?: string,
): boolean {
  if (!edits) return false;
  const file = dataStore ? extractGeoreferencingOnDemand(asInFile(dataStore)) : null;
  const conversion = mergeMapConversion(file?.mapConversion, undefined);
  const lengthUnitScale = georeferenceLengthUnitScale(file, getIfcLengthUnitScale(dataStore));
  const shownCrs = mergeProjectedCRS(file?.projectedCRS, undefined, lengthUnitScale);
  // In IFCX, an absent MapUnit resolves to metres unless an IFC2X3 ePSet uses a non-metre project length unit;
  // clearing MapUnit on a file whose unit is already metres changes nothing in the exported IFCX file.
  const crsEdits = schemaVersion === 'IFC5'
    && edits.projectedCRS?.mapUnit === ''
    && shownCrs?.mapUnitResolved !== false
    && shownCrs?.mapUnitScale === 1
    && (file?.source !== 'ePSetMapConversion' || lengthUnitScale === 1)
    ? { ...edits.projectedCRS, mapUnit: shownCrs.mapUnit }
    : edits.projectedCRS;
  const { xAxisAbscissa, xAxisOrdinate, ...rawOthers } = edits.mapConversion ?? {};
  const isGeographicSource = file?.projectedCRS?.kind === 'geographic' || file?.source === 'siteLocation';
  const sourceUnstated = file?.mapConversion?.unstated;
  const isUnstated = (field: string): boolean =>
    sourceUnstated?.includes(field as NonNullable<MapConversion['unstated']>[number]) === true;
  const effectiveCrs = crsEdits?.name !== undefined ? { name: crsEdits.name } : file?.projectedCRS;
  const foreign = foreignPositionFields(file, effectiveCrs);
  if (schemaVersion === 'IFC5' && edits.explicitMapConversion?.some((field) =>
    edits.mapConversion?.[field] !== undefined && (foreign.includes(field) || isUnstated(field)))) {
    return true;
  }
  const others = schemaVersion === 'IFC5' && edits.implicitMapConversion?.length
    ? Object.fromEntries(Object.entries(rawOthers).filter(([field]) =>
      !(edits.implicitMapConversion!.includes(field as keyof MapConversion) && (isGeographicSource || isUnstated(field)))))
    : rawOthers;
  return changesAxis(conversion, { xAxisAbscissa, xAxisOrdinate })
    || differs(MAP_CONVERSION_FIELDS, others, conversion && { ...conversion, ...scales(conversion) })
    || differs(PROJECTED_CRS_FIELDS, crsEdits, shownCrs);
}

export type SessionEdits = (Pick<MutablePropertyView, 'isDeleted'>
  & Partial<Pick<MutablePropertyView, 'getAttributeMutationsForEntity' | 'getPositionalMutationsForEntity' | 'getNewEntity' | 'getNewEntitiesOfType'>>) | null | undefined;

export const CONVERSIONS = ['IFCMAPCONVERSION', 'IFCMAPCONVERSIONSCALED'];
export const FACTORS = ['factorX', 'factorY', 'factorZ'] as const;

/** STEP visits the source records and then the session's creations within each class. */
function liveRecords(dataStore: IfcDataStore | null | undefined, view: SessionEdits, type: string) {
  const records: { expressId: number; created?: NewEntity }[] = [];
  // @raw-entity-enumeration-ok only the requested class, followed by its session records in creation order
  for (const id of dataStore?.entityIndex?.byType.get(type) ?? []) {
    if (!view?.isDeleted(id)) records.push({ expressId: id });
  }
  for (const created of view?.getNewEntitiesOfType?.(type) ?? []) {
    if (!view?.isDeleted(created.expressId)) records.push({ expressId: created.expressId, created });
  }
  return records;
}

/** The live record `preferred` when it is one of `types`, else the first in STEP export order. */
export function editedRecord(dataStore: IfcDataStore | null | undefined, view: SessionEdits, types: readonly string[], preferred?: number) {
  const records = types.flatMap(type => liveRecords(dataStore, view, type));
  const record = records.find(({ expressId }) => expressId === preferred) ?? records[0];
  if (!record) return null;
  if (record.created) return { ...record.created, created: true };
  // @raw-entity-enumeration-ok point read of the record found above
  const ref = dataStore?.entityIndex?.byId.get(record.expressId);
  return ref && dataStore?.source?.length ? new EntityExtractor(dataStore.source).extractEntity(ref) : null;
}

type EditedRecord = ReturnType<typeof editedRecord>;

/** The TargetCRS the STEP export reads from the file's conversion: an edit of that attribute wins, a positional one first. */
function targetCrs(view: SessionEdits, conversion: EditedRecord): number | undefined {
  if (!conversion) return undefined;
  const slot = getAttributeNamesAcrossSchemas(conversion.type).indexOf('TargetCRS');
  const positional = view?.getPositionalMutationsForEntity?.(conversion.expressId);
  const named = view?.getAttributeMutationsForEntity?.(conversion.expressId).find(({ name }) => name === 'TargetCRS');
  // Parsed references are numbers. Creation payloads and later edits use STEP tokens such as "#33".
  const source = conversion.attributes[slot];
  if (!positional?.has(slot) && !named && !('created' in conversion)) return typeof source === 'number' ? source : undefined;
  const value = positional?.has(slot) ? positional.get(slot) : named ? named.value : source;
  const id = typeof value === 'string' ? Number(/^#(\d+)$/.exec(value.trim())?.[1]) : NaN;
  return Number.isSafeInteger(id) && id > 0 ? id : undefined;
}

/**
 * What a CRS edit does to the file's conversion (#14602). The STEP export edits the IfcProjectedCRS it targets, or links it
 * to the only or new one when its target does not exist. It refuses all georeferencing edits of the model, as
 * `refuseUnreachableCrsEdit` does, when the target is another CRS (an IfcGeographicCRS), when there are several to choose
 * from, or when an edit of TargetCRS by position would replace the link.
 */
function crsEditOnConversion(dataStore: IfcDataStore | null | undefined, view: SessionEdits, conversion: EditedRecord, target: number | undefined): 'edited' | 'linked' | 'refused' {
  if (!conversion) return 'edited';
  const crs = liveRecords(dataStore, view, 'IFCPROJECTEDCRS');
  if (target !== undefined) {
    if (crs.some(({ expressId }) => expressId === target)) return 'edited';
    // @raw-entity-enumeration-ok point read: whether the TargetCRS is still a record of the file or the session
    if ((dataStore?.entityIndex?.byId.has(target) && !view?.isDeleted(target)) || view?.getNewEntity?.(target)) return 'refused';
  }
  const slot = getAttributeNamesAcrossSchemas(conversion.type).indexOf('TargetCRS');
  return crs.length > 1 || view?.getPositionalMutationsForEntity?.(conversion.expressId)?.has(slot) ? 'refused' : 'linked';
}

export const isScaled = (record: EditedRecord): boolean => record?.type.toUpperCase() === 'IFCMAPCONVERSIONSCALED';

/** Whether the STEP export takes the edited factors: a scaled record keeps the ones left out, a new one needs all three (#14852). */
export const takesFactors = (record: EditedRecord, edited: Partial<MapConversion> | undefined): boolean =>
  FACTORS.every(field => edited?.[field] === undefined ? isScaled(record) : Number.isFinite(edited[field]));

/** Whether writing `edited` over the file's `record` changes it. Without a record a new one is written. */
function changesRecord(record: EditedRecord, edited: object | undefined): boolean {
  const entries = Object.entries(edited ?? {}).filter(([, value]) => value !== undefined);
  if (entries.length === 0) return false;
  if (!record) return true;
  const names = getAttributeNamesAcrossSchemas(record.type);
  return entries.some(([field, value]) => {
    const slot = names.indexOf(field.charAt(0).toUpperCase() + field.slice(1));
    if (slot < 0) return false; // no attribute of this record, so the export does not write it
    if (FACTORS.some(factor => factor === field) && !takesFactors(record, edited)) return false;
    if (field === 'mapUnit' && value !== '') return true; // the export always writes a unit as a new record
    return (value === '' ? null : value) !== (record.attributes[slot] ?? null);
  });
}

/**
 * Whether a STEP export with these edits writes other georeferencing records than the file has. It reads the records
 * themselves: a value from property sets has none, so typing it back still writes new ones, and 0 replaces a missing
 * coordinate. `view` supplies records the session created and excludes those it deleted.
 */
export function writesGeoreferencing(
  dataStore: IfcDataStore | null | undefined, edits: GeorefMutationDataLike | undefined, view: SessionEdits,
): boolean {
  const conversion = editedRecord(dataStore, view, CONVERSIONS);
  // The export edits the CRS the conversion targets, not the first in the file (#14602).
  const target = targetCrs(view, conversion);
  const crsEdit = edits?.projectedCRS ? crsEditOnConversion(dataStore, view, conversion, target) : 'edited';
  if (crsEdit === 'refused') return false;
  const editsCrs = Object.values(edits?.projectedCRS ?? {}).some(value => value !== undefined);
  return changesRecord(conversion, edits?.mapConversion)
    || (editsCrs && crsEdit === 'linked')
    || changesRecord(editedRecord(dataStore, view, ['IFCPROJECTEDCRS'], target), edits?.projectedCRS);
}

/**
 * Whether a shared room cleared the georeferencing the file states or omitted one of its components: no edit says so.
 * The position of the site is none, see `resolveIfc5Georeference`.
 */
function clearedByRoom(dataStore: IfcDataStore | null | undefined): boolean {
  if (!dataStore || dataStore.sourceGeoreferencing === undefined) return false;
  const stated = dataStore.sourceGeoreferencing;
  if (!stated || (stated.source === 'siteLocation' && stated.projectedCRS?.name === 'EPSG:4326')) return false;
  return (Boolean(stated.mapConversion) && !dataStore.georeferencing?.mapConversion)
    || (Boolean(stated.projectedCRS) && !dataStore.georeferencing?.projectedCRS);
}

/** Whether a model has georeferencing edits that count as a change of its own file, held by that file or not. */
export function editsGeoreferencing(
  schemaVersion: string, dataStore: IfcDataStore | null | undefined, edits: GeorefMutationDataLike | undefined, view: SessionEdits,
): boolean {
  if (schemaVersion === 'IFC5') return changesGeoreferencing(dataStore, editsOfFile(dataStore, edits), 'IFC5') || clearedByRoom(dataStore);
  return writesGeoreferencing(dataStore, edits, view) || changesGeoreferencing(dataStore, edits);
}
