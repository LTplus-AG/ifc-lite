/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Which georeferencing edits the viewer refuses because it could only save them wrongly (#14848).
 *
 * An edit is completed with what the file states (`complete-position.ts`), so a file whose georeferencing cannot be
 * read would get a 0 for every coordinate that was not edited, although it may state another one. A georeference of a
 * project whose units cannot be read has no unit to write an edit in (#14634).
 */
import { extractGeoreferencingOnDemand, type IfcDataStore } from '@ifc-lite/parser';
import { refusal, type Refusal } from '@/lib/refusal';
import { hasUnreadableProjectUnit } from './effective-georef';

/** Models of shared rooms that do not say, or not readably, how they are georeferenced: their own bytes cannot tell either (#14602). */
const unstatedByRoom = new WeakSet<IfcDataStore>();
export const markGeoreferenceUnstated = (store: IfcDataStore): void => { unstatedByRoom.add(store); };
export const markGeoreferenceStated = (store: IfcDataStore): void => { unstatedByRoom.delete(store); };

/** Without its STEP source (or a pre-extracted result, `null` for none) a store cannot say whether it is georeferenced. */
export function georeferenceKnowable(store: IfcDataStore | null | undefined): store is IfcDataStore {
  return Boolean(store && !unstatedByRoom.has(store) && (store.georeferencing !== undefined || (store.source?.length && store.entityIndex)));
}

/** Why a georeferencing edit of this model cannot be saved correctly, or null. */
export function georefEditRefusal(store: IfcDataStore | null | undefined): Refusal | null {
  if (georeferenceKnowable(store)) {
    return hasUnreadableProjectUnit(extractGeoreferencingOnDemand(store)) ? refusal('properties.georef.check.notJudgedUnreadable') : null;
  }
  return refusal(store && unstatedByRoom.has(store) ? 'properties.georef.unknownInRoom' : 'properties.georef.unknownInFile');
}
