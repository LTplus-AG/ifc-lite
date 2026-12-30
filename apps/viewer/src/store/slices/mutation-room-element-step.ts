/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The step for new and deleted elements, for a model that was built again from the shared room (#14874).
 *
 * The rebuilt model has none of the records of the old one, so the whole action becomes one step that names its records
 * by their place in the room: see `mutation-room-element-replay.ts`. An action that also moved elements that were there
 * before and stay, or that changed something else of them, has no such step.
 */

import type { CollabSession } from '@ifc-lite/collab';
import type { MeshData } from '@ifc-lite/geometry';
import type { Mutation } from '@ifc-lite/mutations';
import { deletedRoomEntity } from '@/lib/collab/deleted-room-entities.js';
import { entityForPath, pathForEntity } from '@/lib/collab/entity-paths.js';
import { referencedRoomPaths } from '@/lib/collab/entity-reference-wire.js';
import type { RoomMap } from '@/lib/collab/room-attribute-restore.js';
import { sentByUs } from '@/lib/collab/sent-edits.js';
import { publishedEdit, rememberPublishedEdit } from './mutation-room-history.js';
import { childListOf, classIn, elementMutation, elementStepOf, hasSide, plainWire, PROPERTY, sameWire, type ElementSlot, type ElementStep } from './mutation-room-element-replay.js';
import { slotWires, type Side, type SlotContext } from './mutation-room-slot-steps.js';

type Attributes = Readonly<Record<string, unknown>>;
type Tags = ReadonlyMap<string, string>;

/** Which elements the room has, as the steps gone through so far leave them. */
export class RoomElements {
  private readonly put = new Map<string, boolean>();
  /** The numbers of the elements that a step gone through brings back. */
  readonly ids = new Map<string, number>();
  constructor(private readonly session: CollabSession | null) {}

  private inRoom(path: string): boolean { return this.session?.doc.getMap('entities').has(path) ?? false; }
  has(path: string): boolean { return this.put.get(path) ?? this.inRoom(path); }
  /** Whether it is not in the room now, and will be once a step above is undone or redone. */
  waits(path: string): boolean { return this.put.get(path) === true && !this.inRoom(path); }

  /** Go on as if the step had `side` in effect. */
  putSide(step: ElementStep, side: Side): void {
    for (const path of step.made) this.put.set(path, side === 'after');
    for (const path of step.gone) this.put.set(path, side === 'before');
    for (const [path, id] of step.ids) this.ids.set(path, id);
  }

  private copyOf(path: string) { return this.session ? deletedRoomEntity(this.session.doc, path) : undefined; }

  /** What the room has of the element, or had when it was taken out here; undefined when nothing is known of it. */
  attributes(path: string): Attributes | undefined {
    const entity = this.session?.doc.getMap('entities').get(path) as RoomMap | undefined;
    const attributes = entity?.get('attributes') as RoomMap | undefined;
    return attributes ? Object.fromEntries(attributes.entries()) : this.copyOf(path)?.attributes;
  }

  /** The elements that belong to this one. */
  children(path: string): string[] {
    const entity = this.session?.doc.getMap('entities').get(path) as RoomMap | undefined;
    const children = entity?.get('children') as RoomMap | undefined;
    return children ? [...children.entries()].map(([, child]) => String(child)) : Object.values(this.copyOf(path)?.children ?? {});
  }
}

export interface ElementContext extends SlotContext {
  elements: RoomElements;
  /** The values of slots by element and name, as the steps above leave them. */
  held: Map<string, unknown>;
  meshesOf(id: number): MeshData[] | undefined;
}

/** Where older viewers wrote an attribute, readers prefer it. */
export const attributeIn = (attributes: Attributes | undefined, name: string): unknown =>
  plainWire(attributes?.[name] ?? attributes?.[`${PROPERTY}${name}`]);

/**
 * The actions of `stack` that made or deleted records the room has, under each of their edits, from the top down. A move has
 * its own step, and what the room did not get is carried over as it is.
 */
export function elementActions(stack: readonly Mutation[], tags: Tags, { old, session }: Pick<SlotContext, 'old'> & { session: CollabSession | null }): Map<Mutation, readonly Mutation[]> {
  const actions = new Map<string, Mutation[]>(), found = new Map<Mutation, readonly Mutation[]>();
  if (!session) return found;
  for (let index = stack.length - 1; index >= 0; index--) {
    const key = tags.get(stack[index].id) ?? stack[index].id, action = actions.get(key);
    if (action) action.push(stack[index]);
    else actions.set(key, [stack[index]]);
  }
  const makes = ({ type }: Mutation) => type === 'CREATE_ENTITY' || type === 'DELETE_ENTITY';
  for (const action of actions.values()) {
    const known = action.some((mutation) => elementStepOf(mutation));
    if (!known && (!action.some(makes) || action.some((mutation) => (makes(mutation) && !sentByUs(old, mutation.id))
      || publishedEdit(mutation, session)?.placement !== undefined))) continue;
    for (const mutation of action) found.set(mutation, action);
  }
  return found;
}

/**
 * The step of an action from its own edits, in the order that they are undone (`after` is in effect) or redone in;
 * null when it cannot be told or replayed as a whole.
 */
function stepFrom(action: readonly Mutation[], side: Side, context: ElementContext): ElementStep | null {
  const { old, from } = context;
  const made = new Set<string>(), gone = new Set<string>(), passing = new Set<string>();
  const ids = new Map<string, number>(), slots = new Map<string, ElementSlot>();
  for (const mutation of side === 'after' ? [...action].reverse() : action) {
    const { type, entityId } = mutation, path = pathForEntity(from, entityId);
    if (!path || !sentByUs(old, mutation.id)) return null;
    if (type === 'CREATE_ENTITY') made.add(path);
    else if (type === 'DELETE_ENTITY') (made.delete(path) ? passing : gone).add(path);
    // What else the action wrote in its own records comes and goes with them.
    else if (made.has(path) || passing.has(path)) continue;
    else {
      const wires = slotWires(mutation, context), key = `${path}\0${wires?.name}`;
      if (!wires) return null;
      slots.set(key, { path, ...wires, before: (slots.get(key) ?? wires).before });
    }
    if (!passing.has(path)) ids.set(path, entityId);
    else ids.delete(path);
  }
  if (made.size + gone.size === 0 || [...slots.values()].some(({ path }) => gone.has(path))) return null;
  const step = { made: [...made], gone: [...gone], slots: [...slots.values()], ids, meshes: new Map() }, relations = treeRelations(step, context);
  return relations && { ...step, relations };
}

/**
 * The relationships of `ElementStep.relations`; null when the step also moves elements that stay, or would take away
 * what they belong to. Such a step does not know where someone else put them since.
 */
function treeRelations({ made, gone, slots, ids }: Omit<ElementStep, 'relations'>, { elements, held }: ElementContext): Set<number> | null {
  const named = new Set([...made, ...gone]);
  const own = (paths: Iterable<string>) => [...paths].every((path) => named.has(path));
  const relations = new Set<number>();
  for (const path of named) {
    const attributes = elements.attributes(path), list = childListOf(classIn(attributes));
    if (!attributes || !own(elements.children(path))) return null;
    if (!list) continue;
    relations.add(ids.get(path)!);
    const key = `${ids.get(path)}:${list}`;
    if (!own(referencedRoomPaths(held.has(key) ? held.get(key) : attributeIn(attributes, list)))) return null;
  }
  for (const { path, name, before, after } of slots) {
    const list = childListOf(classIn(elements.attributes(path)));
    if (!list) continue;
    if (name !== list) return null;
    relations.add(ids.get(path)!);
    const [was, is] = [referencedRoomPaths(before), referencedRoomPaths(after)];
    if (!own([...was].filter((child) => !is.has(child))) || !own([...is].filter((child) => !was.has(child)))) return null;
  }
  return relations;
}

/**
 * The one step for an action, which now has `side` in effect; `changed` when someone else changed what it made, deleted
 * or wrote, or null when it has no step. Moves `elements` and `held` on past it.
 */
export function elementChange(action: readonly Mutation[], side: Side, context: ElementContext): Mutation | 'changed' | null {
  const { target: { dataStore }, session, elements, held, meshesOf } = context, known = elementStepOf(action[0]);
  const step = known ? (publishedEdit(action[0], session) ? known : null) : stepFrom(action, side, context);
  if (!step) return null;
  const keyOf = ({ path, name }: ElementSlot) => `${entityForPath(dataStore, path) ?? step.ids.get(path)}:${name}`;
  const holds = (slot: ElementSlot, wire: unknown): boolean => {
    const key = keyOf(slot);
    if (!held.has(key)) held.set(key, attributeIn(elements.attributes(slot.path), slot.name));
    return sameWire(held.get(key), wire);
  };
  if (!hasSide(step, side, (path) => elements.has(path), holds)) return 'changed';
  // After an earlier rebuild too: something may have been put there since.
  if (known && !treeRelations(step, context)) return null;
  const other = side === 'after' ? 'before' : 'after', meshes = new Map(step.meshes);
  for (const path of [...step.made, ...step.gone]) {
    const shape = meshesOf(step.ids.get(path)!);
    if (shape?.length) meshes.set(path, shape);
  }
  elements.putSide(step, other);
  for (const slot of step.slots) held.set(keyOf(slot), plainWire(slot[other]));
  const mutation = elementMutation(action[0], { ...step, meshes });
  rememberPublishedEdit(mutation, session);
  return mutation;
}
