/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Which georeferencing edits the viewer refuses because it could only save them wrongly (#14848).
 *
 * An edit is completed with what the file states (`complete-position.ts`), so a file whose georeferencing cannot be
 * read would get a 0 for every coordinate that was not edited, although it may state another one.
 */
import { extractGeoreferencingOnDemand, inferMapUnitScaleFromLabel, normalizeMapUnitName, type IfcDataStore, type MapConversion } from '@ifc-lite/parser';
import { refusal, type Refusal } from '@/lib/refusal';
import { CRS_FIELDS, declaresOnlyCrsInSets } from './complete-position';

/** Without its STEP source (or a pre-extracted result, `null` for none) a store cannot say whether it is georeferenced. */
export function georeferenceKnowable(store: IfcDataStore | null | undefined): store is IfcDataStore {
  return Boolean(store && (store.georeferencing !== undefined || (store.source?.length && store.entityIndex)));
}

/** Why this edit cannot be saved correctly, or null. An empty map unit clears the attribute, which can be saved. */
export function georefEditRefusal(
  store: IfcDataStore | null | undefined,
  fields: ReadonlyArray<{ field: string; value: string | number }> = [],
  pending?: Partial<MapConversion>,
): Refusal | null {
  if (!georeferenceKnowable(store)) return refusal('properties.georef.unknownInFile');
  const edited = (name: string) => fields.find(({ field }) => field === name)?.value;
  const stated = (axis: 'xAxisAbscissa' | 'xAxisOrdinate') => edited(axis) ?? pending?.[axis] ?? extractGeoreferencingOnDemand(store)?.mapConversion?.[axis];
  const turns = edited('xAxisAbscissa') !== undefined || edited('xAxisOrdinate') !== undefined;
  // One component alone is no direction (`mapAxisPair`), and the other one is not ours to make up (#14849).
  if (turns && (stated('xAxisAbscissa') === undefined || stated('xAxisOrdinate') === undefined)) return refusal('properties.georef.axisNeedsPair');
  // The changed CRS is written as a new record with a position, and this file states none: a 0 would be ours. Another CRS
  // (a new name) starts a new georeference, as in a file without one, at the 0 the panel then shows.
  const placed = (['eastings', 'northings', 'orthogonalHeight'] as const).every((field) => pending?.[field] !== undefined);
  if (!placed && edited('name') === undefined && fields.some(({ field }) => CRS_FIELDS.some((name) => name === field))
    && declaresOnlyCrsInSets(store, extractGeoreferencingOnDemand(store))) return refusal('properties.georef.positionFirst');
  const unit = edited('mapUnit');
  if (unit === undefined || String(unit).trim() === '') return null;
  // The names the reader resolves are the names the export writes; any other leaves MapUnit empty, which is the project unit.
  return inferMapUnitScaleFromLabel(normalizeMapUnitName(String(unit))) === undefined
    ? refusal('properties.georef.unknownMapUnit', { unit: String(unit) }) : null;
}
