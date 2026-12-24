/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The records of a shared STEP file that a new element refers to (#14903).
 *
 * A room holds the elements of the file, each under its GlobalId. A new wall also refers to records without one: the
 * representation context it is drawn in, the placement of its storey and the owner history of the file. The owner has
 * them in the file; whoever joined could not add anything. So the owner shares them with the model, under the same
 * paths as a record that an edit of the owner refers to (`ensureSourceRoomEntities`).
 *
 * A placement that lacks a part would put elements in the wrong place, so each is shared whole or not at all. A storey
 * says which placement it has, or `null` for none: without either, a joiner cannot add to it and is told so.
 */

import type { CollabSession, ModelSlotRef } from '@ifc-lite/collab';
import { normalizeIfcTypeName, type IfcDataStore } from '@ifc-lite/parser';
import { registerEntityPath } from './entity-paths';
import { encodeRoomAttributeValue, referencedExpressIds, withStepReferences } from './entity-reference-wire';
import { roomSlotPath } from './model-slot-ref';
import { remoteEntityDefinition } from './remote-entity-definition';
import { attributeNamesForStore, referenceAttributeSlotsForStore } from './schema-attribute-names';

type FileRecordRuntime = Pick<typeof import('@ifc-lite/collab'), 'createEntity' | 'setAttribute' | 'iterEntities'>;

const PROPERTY = 'bsi::ifc::prop::';
const PLACEMENT = `${PROPERTY}ObjectPlacement`;
const SOURCE_ID = 'ifc-lite::sourceExpressId';
const RECORD_PATH = /^ifc-lite-ref-([1-9]\d*)$/;
/** A storey needs about four records. Storeys past this limit cannot be added to by a joiner. */
const MAX_FILE_RECORDS = 5_000;
/** One context or placement needs far fewer. A longer chain is not worth sending to everyone (#14773). */
const MAX_RECORDS_OF_ONE = 1_000;

/** The room path of a record of the file, by its GlobalId or, without one, by its express id. */
function pathOf(store: IfcDataStore, slot: ModelSlotRef, expressId: number): string {
  return roomSlotPath(slot, store.entities.getGlobalId(expressId) || `ifc-lite-ref-${expressId}`);
}

/** The express id in the file that a room path stands for; `null` for an element, or a path of another slot. */
export function fileRecordId(slot: ModelSlotRef, path: string): number | null {
  const prefix = roomSlotPath(slot, '');
  const match = path.startsWith(prefix) ? RECORD_PATH.exec(path.slice(prefix.length)) : null;
  return match ? Number(match[1]) : null;
}

interface FileRecord { type: string; attributes: Record<string, unknown>; refersTo: Set<number> }

/**
 * A record as the room holds it, `null` when the file has none there. An owner history goes without the people and
 * programs it names: a new element needs only that there is one.
 */
function fileRecord(store: IfcDataStore, slot: ModelSlotRef, expressId: number): FileRecord | null {
  const entity = store.getEntity(expressId);
  if (!entity) return null;
  const names = attributeNamesForStore(store, entity.type), slots = referenceAttributeSlotsForStore(store, entity.type);
  const anonymous = entity.type.toUpperCase() === 'IFCOWNERHISTORY';
  const attributes: Record<string, unknown> = {}, refersTo = new Set<number>();
  names.forEach((name, index) => {
    const mayRefer = slots[index] ?? false;
    if (mayRefer && anonymous) return;
    const value = withStepReferences(entity.attributes[index] ?? null, mayRefer);
    referencedExpressIds(value, mayRefer, refersTo);
    attributes[`${PROPERTY}${name}`] = encodeRoomAttributeValue(store, value, mayRefer, (id) => pathOf(store, slot, id));
  });
  return { type: normalizeIfcTypeName(entity.type), attributes, refersTo };
}

/** Whether the room still has a record as the file does: the same class, with the same values. */
export function isFileRecordUnchanged(
  store: IfcDataStore, slot: ModelSlotRef, expressId: number, inRoom: Readonly<Record<string, unknown>> | undefined,
): boolean {
  const record = fileRecord(store, slot, expressId), own = record?.attributes;
  if (!record || !own || !inRoom) return false;
  const inClass = (inRoom['bsi::ifc::class'] as { code?: unknown } | undefined)?.code;
  if (typeof inClass !== 'string' || inClass.toUpperCase() !== record.type.toUpperCase()) return false;
  const names = Object.keys(inRoom).filter((name) => name.startsWith(PROPERTY));
  return names.length === Object.keys(own).length
    && names.every((name) => name in own && JSON.stringify(own[name]) === JSON.stringify(inRoom[name]));
}

/** Whether an element has the placement in the room that it has in the file. A room that does not state one has not changed it. */
export function isPlacementUnchanged(
  store: IfcDataStore, slot: ModelSlotRef, expressId: number, inRoom: Readonly<Record<string, unknown>>,
): boolean {
  return !(PLACEMENT in inRoom)
    || JSON.stringify(fileRecord(store, slot, expressId)?.attributes[PLACEMENT] ?? null) === JSON.stringify(inRoom[PLACEMENT] ?? null);
}

/** Adds `root` and everything it refers to. False, with nothing added, when a part is missing or there are too many. */
function addWhole(store: IfcDataStore, slot: ModelSlotRef, root: number, records: Map<number, FileRecord>): boolean {
  const added = new Map<number, FileRecord>(), pending = [root];
  for (let expressId = pending.pop(); expressId !== undefined; expressId = pending.pop()) {
    // An element is in the room already.
    if (records.has(expressId) || added.has(expressId) || store.entities.getGlobalId(expressId)) continue;
    const record = fileRecord(store, slot, expressId);
    if (!record || added.size >= MAX_RECORDS_OF_ONE || records.size + added.size >= MAX_FILE_RECORDS) return false;
    added.set(expressId, record);
    pending.push(...record.refersTo);
  }
  for (const [expressId, record] of added) records.set(expressId, record);
  return true;
}

/** The records to share, and the placement of each storey that is known. Empty when nothing could be added with them. */
function recordsToShare(store: IfcDataStore, slot: ModelSlotRef) {
  const records = new Map<number, FileRecord>(), placements = new Map<string, unknown>();
  // @raw-entity-enumeration-ok the owner's seed reads the mutation-materialized, reparsed share snapshot, whose source index is complete.
  const idsOf = (type: string): readonly number[] => store.entityIndex.byType.get(type) ?? [];
  const contexts = [...idsOf('IFCGEOMETRICREPRESENTATIONCONTEXT'), ...idsOf('IFCGEOMETRICREPRESENTATIONSUBCONTEXT')];
  const shared = contexts.filter((id) => addWhole(store, slot, id, records));
  if (shared.length < contexts.length) return { records: new Map<number, FileRecord>(), placements };
  // IFC2X3 demands one of every element. Later schemas do not, but the owner's tools give one to each when the file has it.
  const [historyId] = idsOf('IFCOWNERHISTORY'), history = historyId === undefined ? null : fileRecord(store, slot, historyId);
  if (history) records.set(historyId, history);
  for (const storey of idsOf('IFCBUILDINGSTOREY')) {
    if (!store.entities.getGlobalId(storey)) continue;
    const record = fileRecord(store, slot, storey), slotIndex = record ? attributeNamesForStore(store, record.type).indexOf('ObjectPlacement') : -1;
    if (!record || slotIndex < 0) continue;
    const placement = withStepReferences(store.getEntity(storey)?.attributes[slotIndex] ?? null, true);
    const [id] = referencedExpressIds(placement, true);
    if (placement === null || (id !== undefined && addWhole(store, slot, id, records))) {
      placements.set(pathOf(store, slot, storey), record.attributes[PLACEMENT]);
    }
  }
  return { records, placements };
}

/** Share the records that new elements refer to. The elements of the file are in the room already. */
export function shareFileRecords(
  session: Pick<CollabSession, 'doc' | 'transact'>, collab: FileRecordRuntime, store: IfcDataStore, slot: ModelSlotRef,
): void {
  let found: ReturnType<typeof recordsToShare>;
  try {
    found = recordsToShare(store, slot);
  } catch (error) {
    // The model itself is shared all the same; joiners are told that they cannot add to it.
    console.warn('[collab] the records that new elements refer to could not be shared:', error);
    return;
  }
  session.transact(() => {
    for (const [expressId, { type, attributes }] of found.records) {
      collab.createEntity(session.doc, pathOf(store, slot, expressId), {
        ifcClass: type, attributes: { 'bsi::ifc::class': { code: type }, ...attributes }, meta: { [SOURCE_ID]: expressId }, stampCreatedAt: false,
      });
    }
    for (const [path, placement] of found.placements) collab.setAttribute(session.doc, path, PLACEMENT, placement);
  });
}

/** Let the owner's model find the shared records of its file by their room path, also when the owner comes back. */
export function bindFileRecords(
  doc: CollabSession['doc'], collab: Pick<FileRecordRuntime, 'iterEntities'>, slot: ModelSlotRef,
  store: IfcDataStore, liveStore: IfcDataStore | undefined,
): void {
  for (const [path, entity] of collab.iterEntities(doc)) {
    const expressId = fileRecordId(slot, path);
    if (expressId === null || store.entities.getGlobalId(expressId)) continue;
    const definition = remoteEntityDefinition(entity);
    if (definition?.sourceExpressId !== expressId || store.getEntity(expressId)?.type.toUpperCase() !== definition.ifcClass.toUpperCase()) continue;
    registerEntityPath(store, expressId, path);
    if (liveStore && liveStore !== store) registerEntityPath(liveStore, expressId, path);
  }
}
