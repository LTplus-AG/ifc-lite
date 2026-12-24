/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Undo and redo of an add or a delete that the rebuilt model of a shared room already has (#14874).
 *
 * After a rebuild an added element is a record of the model like any other, no longer one of the edit view, and a
 * deleted one is not in the model at all. So these steps work on the room itself: they take the record out, or give
 * back the copy the room had when it was deleted here (#14773). The model follows with its next rebuild.
 */

import { getAttributeNamesAcrossSchemas, type IfcDataStore } from '@ifc-lite/parser';
import type { Mutation, MutablePropertyView } from '@ifc-lite/mutations';
import { deletedRoomEntity } from '@/lib/collab/deleted-room-entities.js';
import { entityForPath, pathForEntity, registerEntityPath } from '@/lib/collab/entity-paths.js';
import { toGlobalIdFromModels } from '../globalId.js';
import type { ViewerState } from '../index.js';
import { stashAndPruneEntityMesh, restoreStashedEntityMesh } from './mutation-mesh-stash.js';
import { ElementInUseError } from './mutation-parts-in-use.js';

type Get = () => ViewerState;
type Set_ = (partial: Partial<ViewerState> | ((s: ViewerState) => Partial<ViewerState>)) => void;
export type RoomDoc = NonNullable<ViewerState['collabSession']>['doc'];

/** The steps carried over a rebuild that add or delete a record, with its place in the room and its class. */
const roomRecords = new WeakMap<Mutation, { path: string; type: string }>();

export function noteRoomRecord(step: Mutation, path: string, type: string): void { roomRecords.set(step, { path, type }); }

/** A placement, a shape or another part has no GlobalId, and nothing of its own in the scene. */
const isElement = (type: string): boolean => getAttributeNamesAcrossSchemas(type)[0] === 'GlobalId';

const inRoom = (doc: RoomDoc, path: string): boolean => doc.getMap('entities').has(path);

/** Where the rebuilt model has the record that was `path`, also when it was deleted here and can come back. */
export function recordInRoom(doc: RoomDoc | undefined, store: IfcDataStore, path: string, id: number): number | null {
  return entityForPath(store, path) ?? (doc && deletedRoomEntity(doc, path) ? id : null);
}

type Holders = Map<string, Set<string>>;
let holders: { doc: RoomDoc; of: Holders } | null = null;

function pathsIn(value: unknown, found: Set<string>): Set<string> {
  const pending = [value];
  for (let item = pending.pop(); item !== undefined; item = pending.pop()) {
    if (!item || typeof item !== 'object') continue;
    const path = (item as Record<string, unknown>)['ifc-lite::entityPath'];
    if (typeof path === 'string') found.add(path);
    for (const child of Object.values(item)) if (child !== undefined) pending.push(child);
  }
  return found;
}

const attributesOf = (doc: RoomDoc, path: string): unknown =>
  (doc.getMap('entities').get(path) as { get(key: string): { toJSON(): unknown } | undefined } | undefined)?.get('attributes')?.toJSON();

/** Whether a record that is in the room now refers to `path`. Who refers to what is read once for a step of many records. */
function isUsed(doc: RoomDoc, path: string): boolean {
  if (holders?.doc !== doc) {
    const of: Holders = new Map();
    for (const holder of doc.getMap('entities').keys()) {
      for (const used of pathsIn(attributesOf(doc, holder), new Set())) of.set(used, (of.get(used) ?? new Set()).add(holder));
    }
    holders = { doc, of };
    // The replay runs in one go. Whatever comes after it reads the room again.
    queueMicrotask(() => { holders = null; });
  }
  return [...holders.of.get(path) ?? []].some((holder) => holder !== path && inRoom(doc, holder) && pathsIn(attributesOf(doc, holder), new Set()).has(path));
}

function takeOut(get: Get, set: Set_, modelId: string, view: MutablePropertyView, step: Mutation, record: { path: string; type: string }, doc: RoomDoc): void {
  const { entityId } = step;
  if (step.type === 'CREATE_ENTITY' && isUsed(doc, record.path)) {
    // Someone else's record, or a later one of our own, needs it. A part stays with them, an element stops the undo.
    if (isElement(record.type)) throw new ElementInUseError(`#${entityId} is still in use`);
    return;
  }
  view.deleteEntity(entityId);
  try { get().mirrorEntityRemove(modelId, entityId); }
  finally {
    if (isElement(record.type) && !stashAndPruneEntityMesh(get, set, modelId, entityId)) get().hideEntity(toGlobalIdFromModels(get().models, modelId, entityId));
  }
}

function bringBack(get: Get, set: Set_, modelId: string, view: MutablePropertyView, { entityId }: Mutation, { path, type }: { path: string; type: string }, doc: RoomDoc): void {
  const store = get().models.get(modelId)?.ifcDataStore;
  if (inRoom(doc, path)) return; // A part that something else uses stayed when the step was taken back.
  if (store && pathForEntity(store, entityId) !== path) registerEntityPath(store, entityId, path);
  // Nothing is applied here before the room has it: without the room's copy there is nothing to show either.
  if (!get().mirrorEntityRestore(modelId, entityId)) throw new Error(`the room has no copy of #${entityId} to give back`);
  view.restoreFromTombstone(entityId);
  if (!isElement(type)) return;
  restoreStashedEntityMesh(get, set, modelId, entityId);
  get().showEntity(toGlobalIdFromModels(get().models, modelId, entityId));
}

/** Undo or redo `step` if it is one of these. False for any other. */
export function replayRoomRecord(get: Get, set: Set_, modelId: string, view: MutablePropertyView, step: Mutation, direction: 'undo' | 'redo'): boolean {
  const record = roomRecords.get(step), doc = get().collabSession?.doc;
  if (!record) return false;
  if (!doc) throw new Error('the room was left');
  if ((step.type === 'CREATE_ENTITY') === (direction === 'undo')) takeOut(get, set, modelId, view, step, record, doc);
  else bringBack(get, set, modelId, view, step, record, doc);
  return true;
}
