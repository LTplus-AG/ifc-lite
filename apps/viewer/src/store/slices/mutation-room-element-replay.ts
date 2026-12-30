/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Undo and redo of new and deleted elements after the shared model was built again (#14874).
 *
 * One step stands for the whole action: the records it made, those it deleted, and the lists of others it changed. All of
 * them are named by their place in the room. A record comes back as the room had it when it was taken out here, with the
 * number it had. When the room has something else by then, the step changes nothing and says so.
 */

import type { CreateEntityOptions } from '@ifc-lite/collab';
import type { MeshData } from '@ifc-lite/geometry';
import type { Mutation, NewEntity } from '@ifc-lite/mutations';
import type { IfcDataStore } from '@ifc-lite/parser';
import { collabNotice } from '@/lib/collab/collab-notices.js';
import { deletedRoomEntity } from '@/lib/collab/deleted-room-entities.js';
import { entityForPath, registerEntityPath, unregisterEntityPath } from '@/lib/collab/entity-paths.js';
import { decodeRoomSlotValue, referencedRoomPaths } from '@/lib/collab/entity-reference-wire.js';
import { rememberRoomAttributes, type RoomMap } from '@/lib/collab/room-attribute-restore.js';
import { roomStoreFor } from '@/lib/collab/room-model-target.js';
import { attributeNamesForStore } from '@/lib/collab/schema-attribute-names.js';
import type { ViewerState } from '../index.js';
import { ElementInUseError } from './mutation-parts-in-use.js';
import { publishedInSession } from './mutation-room-history.js';

export const PROPERTY = 'bsi::ifc::prop::';
type Side = 'before' | 'after';
type Direction = 'undo' | 'redo';
type RoomEntities = { has(path: string): boolean; get(path: string): unknown; entries(): IterableIterator<[string, unknown]> };

/** A value of a record that was there before and after, as the room holds it. */
export interface ElementSlot { path: string; name: string; before: unknown; after: unknown }

export interface ElementStep {
  /** The places of the records the action made and of those it deleted, each in its order. */
  made: readonly string[];
  gone: readonly string[];
  slots: readonly ElementSlot[];
  /** The number of each record named here. */
  ids: ReadonlyMap<string, number>;
  /** Shapes the room may not have got before the element was taken out. */
  meshes: ReadonlyMap<string, MeshData[]>;
  /** The relationships that say where elements belong, among the records named here. */
  relations: ReadonlySet<number>;
}

const steps = new WeakMap<Mutation, ElementStep>();
export const elementStepOf = (mutation: Mutation): ElementStep | undefined => steps.get(mutation);

/** The one step for `step`, in place of `top`, the newest edit of the action. */
export function elementMutation({ id, timestamp, modelId }: Mutation, step: ElementStep): Mutation {
  const main = [...step.made, ...step.gone].find((path) => !isPart(path)) ?? [...step.ids.keys()][0];
  const mutation: Mutation = { id, type: 'SESSION_EDIT', sessionKind: 'Elements in the shared room', timestamp, modelId, entityId: step.ids.get(main)! };
  steps.set(mutation, step);
  return mutation;
}

/** A point, a placement, a shape or another record without a GlobalId, which the room names itself. */
const keyOf = (path: string): string => path.slice(path.lastIndexOf('/') + 1);
export const isPart = (path: string): boolean => keyOf(path).startsWith('ifc-lite-');

/** What the room calls the class of a record with these attributes. */
export const classIn = (attributes: Readonly<Record<string, unknown>> | undefined): string | undefined =>
  (attributes?.['bsi::ifc::class'] as { code?: string } | undefined)?.code;

/** The list of a relationship that says where elements belong; undefined for another record. */
export const childListOf = (type: string | undefined): string | undefined => /^IFCRELCONTAINEDINSPATIALSTRUCTURE$/i.test(type ?? '') ? 'RelatedElements'
  : /^IFCREL(AGGREGATES|NESTS)$/i.test(type ?? '') ? 'RelatedObjects' : undefined;

/** Whether an element that the step does not name belongs to `path` now. It would lose its place, or go with it. */
function holdsOthers(entities: RoomEntities, path: string, { made, gone }: ElementStep): boolean {
  const children = (entities.get(path) as RoomMap | undefined)?.get('children') as RoomMap | undefined;
  const list = childListOf(classIn({ 'bsi::ifc::class': liveAttribute(entities, path, 'bsi::ifc::class') }));
  const held = referencedRoomPaths(list && liveAttribute(entities, path, list));
  for (const [, child] of children?.entries() ?? []) held.add(String(child));
  return [...held].some((child) => entities.has(child) && !made.includes(child) && !gone.includes(child));
}

/** Whether everything is as the action had it on this side. A part that something else used was left there. */
export function hasSide(step: ElementStep, side: Side, has: (path: string) => boolean, holds: (slot: ElementSlot, wire: unknown) => boolean): boolean {
  const [there, absent] = side === 'after' ? [step.made, step.gone] : [step.gone, step.made];
  return there.every(has) && absent.every((path) => !has(path) || isPart(path))
    && step.slots.every((slot) => has(slot.path) && holds(slot, slot[side]));
}

/** The record that `copy` was, for the model on screen; null when its class is not known. */
function recordOf(store: IfcDataStore, path: string, expressId: number, copy: CreateEntityOptions): NewEntity | null {
  const type = classIn(copy.attributes) ?? copy.ifcClass;
  if (!type) return null;
  const attributes = attributeNamesForStore(store, type).map((name, index) => {
    if (name === 'GlobalId') return keyOf(path);
    const value = decodeRoomSlotValue(store, type, index, copy.attributes?.[`${PROPERTY}${name}`] ?? null);
    return value.ok ? value.value : null;
  });
  return { expressId, type, attributes };
}

/**
 * Which of `leaving` have to stay because a record outside refers to them, and what these refer to. The slots are taken
 * as the step is about to write them. Throws for an element in use: neither it nor what refers to it can go.
 */
function partsInUse(entities: RoomEntities, leaving: ReadonlySet<string>, slots: readonly ElementSlot[], to: Side): ReadonlySet<string> {
  if (leaving.size === 0) return new Set();
  const written = new Set(slots.flatMap(({ path, name }) => [`${path}\0${name}`, `${path}\0${PROPERTY}${name}`]));
  const attributesOf = (entity: unknown) => ((entity as RoomMap | undefined)?.get('attributes') as RoomMap | undefined)?.entries() ?? [];
  const named = new Set<string>();
  for (const slot of slots) referencedRoomPaths(slot[to], named);
  for (const [path, entity] of entities.entries()) {
    if (leaving.has(path)) continue;
    for (const [name, value] of attributesOf(entity)) if (!written.has(`${path}\0${name}`)) referencedRoomPaths(value, named);
  }
  const stay = new Set<string>(), pending = [...named].filter((path) => leaving.has(path));
  for (let path = pending.pop(); path !== undefined; path = pending.pop()) {
    if (!isPart(path)) throw new ElementInUseError('the room still refers to the element');
    if (stay.has(path)) continue;
    stay.add(path);
    for (const [, value] of attributesOf(entities.get(path))) for (const next of referencedRoomPaths(value)) if (leaving.has(next)) pending.push(next);
  }
  return stay;
}

/** The two halves as the model's own undo has them: both work on a deletion of one record. */
export interface Halves { takeOut(deletion: Mutation): void; putBack(deletion: Mutation): void }

/** Nothing for another kind of step. Throws, with everything as it was, when the room does not take it. */
export function replayElementStep(get: () => ViewerState, set: (patch: Partial<ViewerState>) => void, modelId: string,
  mutation: Mutation, direction: Direction, { takeOut, putBack }: Halves): void {
  const step = steps.get(mutation);
  if (!step) return;
  const state = get(), session = state.collabSession, store = roomStoreFor(state, modelId), view = state.getMutationView(modelId);
  const say = () => set({ collabGeometryNotice: collabNotice.stepGone(direction) });
  if (!session || !store || !view || !publishedInSession(mutation, session)) return say();
  const entities: RoomEntities = session.doc.getMap<RoomMap>('entities'), has = (path: string) => entities.has(path);
  const [from, to]: [Side, Side] = direction === 'undo' ? ['after', 'before'] : ['before', 'after'];
  const holds = ({ path, name }: ElementSlot, wire: unknown) => sameWire(liveAttribute(entities, path, name), wire);
  if (hasSide(step, to, has, holds)) return;
  const [leaving, coming] = direction === 'undo' ? [step.made, step.gone] : [step.gone, step.made];
  const back = coming.filter((path) => !has(path)), copies = new Map(back.map((path) => [path, deletedRoomEntity(session.doc, path)]));
  if (!hasSide(step, from, has, holds) || [...copies.values()].includes(undefined)) return say();
  if (leaving.some((path) => holdsOthers(entities, path, step))) return say();
  if (!state.canCollabEdit()) throw new Error('this person can no longer edit in the room');
  const stay = partsInUse(entities, new Set(leaving), step.slots, to);

  const idOf = (path: string) => entityForPath(store, path) ?? step.ids.get(path)!;
  const deletionOf = (path: string): Mutation =>
    ({ id: `${mutation.id}:${idOf(path)}`, type: 'DELETE_ENTITY', timestamp: mutation.timestamp, modelId, entityId: idOf(path) });
  const undo: Array<() => void> = [];
  try {
    // All of them get their place before any is read: they refer to each other.
    for (const path of back) {
      if (entityForPath(store, path) !== null) continue;
      const id = idOf(path);
      registerEntityPath(store, id, path);
      undo.push(() => unregisterEntityPath(store, id));
    }
    for (const path of back) {
      const deletion = deletionOf(path), id = deletion.entityId, key = `${modelId}:${id}`;
      const record = store.getEntity(id) ? null : recordOf(store, path, id, copies.get(path)!), meshes = step.meshes.get(path);
      if (record) set({ removedNewEntities: new Map(get().removedNewEntities).set(key, record) });
      if (meshes && !get().removedMeshes.has(key)) set({ removedMeshes: new Map(get().removedMeshes).set(key, { meshes }) });
      undo.push(() => { if (has(path)) takeOut(deletion); else view.deleteEntity(id); });
      putBack(deletion);
      if (!has(path)) throw new Error(`the room did not take ${path}`);
    }
    for (const { path, name, [to]: wire } of step.slots) {
      const id = idOf(path);
      undo.push(rememberRoomAttributes(session, store, id));
      if (state.mirrorAttributeEdit(modelId, id, `${PROPERTY}${name}`, wire) === false) throw new Error(`the room did not take #${id}.${name}`);
    }
    for (const path of [...leaving].reverse()) {
      if (stay.has(path) || !has(path)) continue;
      const deletion = deletionOf(path);
      undo.push(() => { if (has(path)) view.restoreFromTombstone(deletion.entityId); else putBack(deletion); });
      takeOut(deletion);
      if (has(path)) throw new Error(`the room did not let go of ${path}`);
    }
  } catch (error) {
    for (const takeBack of undo.reverse()) {
      try { takeBack(); }
      catch (restoreError) { console.error('could not take back a part of a step in the shared room', restoreError); }
    }
    throw error;
  }
}

function liveAttribute(entities: RoomEntities, path: string, name: string): unknown {
  const attributes = (entities.get(path) as RoomMap | undefined)?.get('attributes') as RoomMap | undefined;
  return attributes?.get(name) ?? attributes?.get(`${PROPERTY}${name}`);
}

/** A room value to compare by: how a number or a text was wrapped for the file makes no difference, nor does how a slot was cleared. */
export function plainWire(value: unknown): unknown {
  if (value === undefined || value === null || value === '' || value === '$') return null;
  if (Array.isArray(value)) return value.map((item) => item === '$' ? item : plainWire(item));
  if (typeof value !== 'object') return value;
  if ('real' in value) return value.real;
  // The text `$` of the file is not a cleared value.
  if ('literal' in value) return value.literal === '$' ? value : value.literal;
  return value;
}

/** Whether two room values are the same. An edit by name sent a number as text to a class that does not declare one. */
export function sameWire(a: unknown, b: unknown): boolean {
  const [one, other] = [plainWire(a), plainWire(b)];
  if (one === null || other === null) return one === other;
  if (typeof one === 'object' || typeof other === 'object') return JSON.stringify(one) === JSON.stringify(other);
  return typeof one === 'number' ? String(other).trim() !== '' && Number(other) === one : String(one) === String(other);
}
