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
import { encodeRoomAttributeValue, referencedExpressIds, referencedRoomPaths } from '@/lib/collab/entity-reference-wire.js';
import type { RoomMap } from '@/lib/collab/room-attribute-restore.js';
import { attributeNamesForStore } from '@/lib/collab/schema-attribute-names.js';
import { sentByUs } from '@/lib/collab/sent-edits.js';
import { batchTreeMoves, publishedEdit, publishedTreeMoves, rememberPublishedEdit } from './mutation-room-history.js';
import { childListOf, classIn, elementMutation, elementStepOf, hasSide, moveTargetsAvailable, parentSlotOf, plainWire, PROPERTY, sameWire, type ElementSlot, type ElementStep } from './mutation-room-element-replay.js';
import { slotWires, typeIn, writesSlot, type Side, type SlotContext } from './mutation-room-slot-steps.js';

type Attributes = Readonly<Record<string, unknown>>;
type Tags = ReadonlyMap<string, string>;
const EMPTY: readonly string[] = [];
const EMPTY_SET: ReadonlySet<string> = new Set();

function addToSet(map: Map<string, Set<string>>, key: string, value: string): void {
  let set = map.get(key);
  if (!set) map.set(key, set = new Set());
  set.add(value);
}

function removeFromSet(map: Map<string, Set<string>>, key: string, value: string): void {
  const set = map.get(key);
  if (!set) return;
  set.delete(value);
  if (set.size === 0) map.delete(key);
}

/** Which elements the room has, as the steps gone through so far leave them. */
export class RoomElements {
  private readonly put = new Map<string, boolean>();
  private readonly holdersByChild = new Map<string, Set<string>>();
  private readonly childrenByHolder = new Map<string, Set<string>>();
  private readonly relationsByParent = new Map<string, Set<string>>();
  private readonly parentsByRelation = new Map<string, Set<string>>();
  private readonly parentOverrides = new Map<string, unknown>();
  private indexState: 'unindexed' | 'ready' | 'failed' = 'unindexed';
  private indexError: unknown;
  /** The numbers of the elements that a step gone through brings back. */
  readonly ids = new Map<string, number>();
  constructor(private readonly session: CollabSession | null) {}

  private inRoom(path: string): boolean { return this.session?.doc.getMap('entities').has(path) ?? false; }
  has(path: string): boolean { return this.put.get(path) ?? this.inRoom(path); }
  /** Whether it is not in the room now, and will be once a step above is undone or redone. */
  waits(path: string): boolean { return this.put.get(path) === true && !this.inRoom(path); }

  /** Whether `path` exists in simulated state and can hold `children` edges. */
  canHold(path: string): boolean {
    if (!this.has(path)) return false;
    if (this.waits(path)) return true;
    const entity = this.session?.doc.getMap('entities').get(path) as RoomMap | undefined;
    return Boolean(entity?.get('children'));
  }

  private addEdge(holder: string, child: string): void { addToSet(this.childrenByHolder, holder, child); addToSet(this.holdersByChild, child, holder); }
  private removeEdge(holder: string, child: string): void { removeFromSet(this.childrenByHolder, holder, child); removeFromSet(this.holdersByChild, child, holder); }

  private clearChildrenOf(holder: string): void {
    const children = this.childrenByHolder.get(holder);
    if (!children) return;
    for (const child of children) removeFromSet(this.holdersByChild, child, holder);
    this.childrenByHolder.delete(holder);
  }

  private setRelationParents(relPath: string, parents: ReadonlySet<string>): void {
    const prev = this.parentsByRelation.get(relPath);
    if (prev) for (const parent of prev) removeFromSet(this.relationsByParent, parent, relPath);
    if (parents.size === 0) { this.parentsByRelation.delete(relPath); return; }
    const next = new Set(parents);
    this.parentsByRelation.set(relPath, next);
    for (const parent of next) addToSet(this.relationsByParent, parent, relPath);
  }

  private rawChildrenOf(path: string): string[] {
    const entity = this.session?.doc.getMap('entities').get(path) as RoomMap | undefined;
    const children = entity?.get('children') as RoomMap | undefined;
    return children ? [...children.entries()].map(([, child]) => String(child)) : Object.values(this.copyOf(path)?.children ?? {});
  }

  private liveAttributesOf(path: string): RoomMap | undefined {
    const entity = this.session?.doc.getMap('entities').get(path) as RoomMap | undefined;
    return entity?.get('attributes') as RoomMap | undefined;
  }

  private failIndex(error: unknown): never {
    this.indexState = 'failed'; this.indexError = error;
    this.holdersByChild.clear(); this.childrenByHolder.clear();
    this.relationsByParent.clear(); this.parentsByRelation.clear(); this.parentOverrides.clear();
    throw error;
  }

  /** Index live tree holders and incoming tree relationships once per rebuild. */
  private ensureIndex(): void {
    if (this.indexState === 'ready') return;
    if (this.indexState === 'failed') throw this.indexError;
    const entities = this.session?.doc.getMap<RoomMap>('entities');
    if (!entities) { this.indexState = 'ready'; return; }
    try {
      for (const [path, entity] of entities.entries()) {
        if (!entity || typeof entity.get !== 'function') continue;
        const children = entity.get('children') as RoomMap | undefined;
        if (children) for (const [, child] of children.entries()) this.addEdge(path, String(child));
        const attrs = entity.get('attributes') as RoomMap | undefined;
        const parentSlot = parentSlotOf((attrs?.get('bsi::ifc::class') as { code?: string } | undefined)?.code);
        if (!parentSlot) continue;
        const wire = this.parentOverrides.has(path) ? this.parentOverrides.get(path)
          : plainWire(attrs?.get(parentSlot) ?? attrs?.get(`${PROPERTY}${parentSlot}`));
        this.setRelationParents(path, referencedRoomPaths(wire));
      }
      this.parentOverrides.clear();
      this.indexState = 'ready';
    } catch (error) { this.failIndex(error); }
  }

  /** The IFC class of `path` without copying its full attribute map. */
  classOf(path: string): string | undefined {
    const attrs = this.liveAttributesOf(path);
    const cls = attrs ? attrs.get('bsi::ifc::class') : this.copyOf(path)?.attributes?.['bsi::ifc::class'];
    return (cls as { code?: string } | undefined)?.code;
  }

  /** A single attribute of `path` without copying its full attribute map. */
  attributeOf(path: string, name: string): unknown {
    const attrs = this.liveAttributesOf(path);
    return attrs ? plainWire(attrs.get(name) ?? attrs.get(`${PROPERTY}${name}`)) : attributeIn(this.copyOf(path)?.attributes, name);
  }

  holdersOf(path: string): readonly string[] {
    this.ensureIndex();
    const holders = this.holdersByChild.get(path);
    return holders ? [...holders] : EMPTY;
  }

  /** The elements that belong to this one in simulated room state. */
  children(path: string): Iterable<string> { this.ensureIndex(); return this.childrenByHolder.get(path) ?? EMPTY; }

  /** Live tree relationships whose parent slot points to `parent` in simulated room state. */
  relationsOf(parent: string): Iterable<string> { this.ensureIndex(); return this.relationsByParent.get(parent) ?? EMPTY; }

  /** Record a simulated update to a tree relationship's parent reference slot. */
  setRelationParent(relPath: string, wire: unknown): void {
    if (this.indexState === 'failed') return;
    if (this.indexState === 'unindexed') { this.parentOverrides.set(relPath, wire); return; }
    if (!this.has(relPath)) return;
    try { this.setRelationParents(relPath, referencedRoomPaths(wire)); } catch (error) { this.failIndex(error); }
  }

  /** Go on as if the step had `side` in effect, updating indexed edges and relations in place. */
  putSide(step: ElementStep, side: Side): void {
    this.ensureIndex();
    try {
      const [coming, leaving] = side === 'after' ? [step.made, step.gone] : [step.gone, step.made];
      for (const path of coming) {
        const wasPresent = this.has(path);
        this.put.set(path, true);
        if (wasPresent) continue;
        for (const child of this.rawChildrenOf(path)) this.addEdge(path, child);
        const parentSlot = parentSlotOf(this.classOf(path));
        if (parentSlot) this.setRelationParents(path, referencedRoomPaths(this.attributeOf(path, parentSlot)));
      }
      for (const slot of step.slots) {
        const parentSlot = parentSlotOf(this.classOf(slot.path));
        if (parentSlot && slot.name === parentSlot && this.has(slot.path)) {
          this.setRelationParents(slot.path, referencedRoomPaths(slot[side]));
        }
      }
      const moves = side === 'before' ? [...step.moves].reverse() : step.moves;
      for (const { child, from, to } of moves) {
        const [source, target] = side === 'after' ? [from, to] : [to, from];
        if (source !== null) this.removeEdge(source, child);
        if (target !== null) this.addEdge(target, child);
      }
      for (const path of leaving) {
        this.put.set(path, false);
        this.clearChildrenOf(path);
        this.setRelationParents(path, EMPTY_SET);
      }
      for (const [path, id] of step.ids) this.ids.set(path, id);
    } catch (error) { this.failIndex(error); }
  }

  private copyOf(path: string) { return this.session ? deletedRoomEntity(this.session.doc, path) : undefined; }

  /** What the room has of the element, or had when it was taken out here; undefined when nothing is known of it. */
  attributes(path: string): Attributes | undefined {
    const attributes = this.liveAttributesOf(path);
    return attributes ? Object.fromEntries(attributes.entries()) : this.copyOf(path)?.attributes;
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
 * The structural parts of actions in `stack` that made, deleted or re-parented records the room has, under each of
 * their edits, from the top down. Companion edits of surviving elements (properties, plain attributes, moves) stay out
 * of the element action and keep the same batch tag so they replay together (#14874).
 */
export function elementActions(
  stack: readonly Mutation[],
  tags: Tags,
  context: Pick<SlotContext, 'old' | 'from' | 'removedOf'> & { session: CollabSession | null },
  moveRecords: ReadonlySet<string> = new Set(),
): Map<Mutation, readonly Mutation[]> {
  const { old, session } = context;
  const actions = new Map<string, Mutation[]>(), found = new Map<Mutation, readonly Mutation[]>();
  if (!session) return found;
  for (let index = stack.length - 1; index >= 0; index--) {
    const mutation = stack[index];
    if (moveRecords.has(mutation.id)) continue;
    const key = tags.get(mutation.id) ?? mutation.id, action = actions.get(key);
    if (action) action.push(mutation);
    else actions.set(key, [mutation]);
  }
  const makes = ({ type }: Mutation) => type === 'CREATE_ENTITY' || type === 'DELETE_ENTITY';
  for (const action of actions.values()) {
    const known = action.filter((mutation) => elementStepOf(mutation));
    if (known.length > 0) {
      for (const mutation of known) found.set(mutation, [mutation]);
      continue;
    }
    const hasMoves = action.some((mutation) => publishedTreeMoves(mutation, session) !== undefined);
    if (!action.some(makes) && !hasMoves) continue;
    if (action.some((mutation) => makes(mutation) && !sentByUs(old, mutation.id))) continue;
    const structuralIds = new Set(action.filter(makes).map(({ entityId }) => entityId));
    const structural = action.filter((mutation) => makes(mutation) || structuralIds.has(mutation.entityId)
      || (publishedEdit(mutation, session)?.placement === undefined && writesSlot(mutation, context)));
    if (structural.length === 0) continue;
    for (const mutation of structural) found.set(mutation, structural);
  }
  return found;
}

/**
 * The step of an action from its own edits, in the order that they are undone (`after` is in effect) or redone in;
 * null when it cannot be told or replayed as a whole.
 */
export function stepFrom(action: readonly Mutation[], side: Side, context: ElementContext, prior?: ElementStep): ElementStep | 'changed' | null {
  const { old, from, session, elements, removedOf } = context;
  const made = new Set(prior?.made), gone = new Set(prior?.gone), passing = new Set<string>();
  const ids = new Map(prior?.ids), slots = new Map<string, ElementSlot>(), createdList = new Map(prior?.lists);
  for (const slot of prior?.slots ?? []) slots.set(`${slot.path}\0${slot.name}`, slot);
  const forward = side === 'after' ? [...action].reverse() : action;
  const moves = batchTreeMoves(forward, session, prior?.moves);
  if (!moves) return 'changed';
  for (const mutation of forward) {
    const { type, entityId } = mutation, path = pathForEntity(from, entityId);
    if (!path || !sentByUs(old, mutation.id)) return null;
    if (type === 'CREATE_ENTITY') {
      made.add(path);
      const record = old.readNewEntity(entityId) ?? removedOf(entityId), list = record && childListOf(record.type);
      const slot = record && list ? attributeNamesForStore(from, record.type).indexOf(list) : -1;
      if (record && slot >= 0) {
        const wire = encodeRoomAttributeValue(from, record.attributes[slot] ?? null, true);
        if (referencedExpressIds(wire, true).size === 0) createdList.set(path, plainWire(wire));
      }
    } else if (type === 'DELETE_ENTITY') (made.delete(path) ? passing : gone).add(path);
    // What else the action wrote in its own records comes and goes with them.
    else if (made.has(path) || passing.has(path)) {
      if (made.has(path)) {
        const list = childListOf(typeIn(context, entityId)), wires = list ? slotWires(mutation, context) : null;
        if (wires && wires.name === list) createdList.set(path, plainWire(wires.after));
      }
      continue;
    } else {
      const wires = slotWires(mutation, context), key = `${path}\0${wires?.name}`;
      if (!wires) return null;
      slots.set(key, { path, ...wires, before: (slots.get(key) ?? wires).before });
    }
    if (!passing.has(path)) ids.set(path, entityId);
    else ids.delete(path);
  }
  if (made.size + gone.size === 0 && moves.length === 0) return null;
  if ([...slots.values()].some(({ path }) => gone.has(path))) return null;
  const lists = new Map<string, unknown>(), relations = new Set<number>();
  for (const path of [...made, ...gone]) {
    const attributes = elements.attributes(path);
    if (!attributes) return null;
    const list = childListOf(classIn(attributes));
    if (!list) continue;
    relations.add(ids.get(path)!);
    const wire = made.has(path) && createdList.has(path) ? createdList.get(path) : attributeIn(attributes, list);
    lists.set(path, plainWire(wire));
  }
  for (const { path } of slots.values()) {
    if (childListOf(classIn(elements.attributes(path)))) relations.add(ids.get(path)!);
  }
  return { made: [...made], gone: [...gone], slots: [...slots.values()], moves, lists, ids, meshes: new Map(prior?.meshes), relations };
}

/** Whether any leaving container still holds elements that this step neither removes nor moves out, in simulated room state. */
function containersHeld(
  leaving: readonly string[],
  step: ElementStep,
  side: Side,
  { target: { dataStore }, elements, held }: ElementContext,
): boolean {
  if (leaving.length === 0) return false;
  const leavingSet = new Set(leaving);
  const named = new Set([...step.made, ...step.gone]);
  const movedOutByParent = new Map<string, Set<string>>();
  for (const m of step.moves) {
    const parent = side === 'after' ? m.to : m.from;
    if (parent !== null) addToSet(movedOutByParent, parent, m.child);
  }
  const other: Side = side === 'after' ? 'before' : 'after';
  const slotByKey = new Map<string, ElementSlot>();
  for (const s of step.slots) slotByKey.set(`${s.path}\0${s.name}`, s);

  for (const path of leaving) {
    if (childListOf(elements.classOf(path))) continue;
    const movedOut = movedOutByParent.get(path);
    const exempt = (child: string) => named.has(child) || Boolean(movedOut?.has(child));
    for (const child of elements.children(path)) {
      if (elements.has(child) && !exempt(child)) return true;
    }
    for (const relPath of elements.relationsOf(path)) {
      if (!elements.has(relPath) || leavingSet.has(relPath)) continue;
      const list = childListOf(elements.classOf(relPath));
      if (!list) continue;
      const slot = slotByKey.get(`${relPath}\0${list}`);
      const key = `${entityForPath(dataStore, relPath) ?? elements.ids.get(relPath) ?? step.ids.get(relPath)}:${list}`;
      const children = referencedRoomPaths(slot ? slot[other] : held.has(key) ? held.get(key) : elements.attributeOf(relPath, list));
      for (const child of children) {
        if (elements.has(child) && !exempt(child)) return true;
      }
    }
  }
  return false;
}

/**
 * The one step for an action, which now has `side` in effect; `changed` when someone else changed what it made, deleted,
 * moved or wrote, or null when it has no step. Moves `elements` and `held` on past it.
 */
export function elementChange(action: readonly Mutation[], side: Side, context: ElementContext): Mutation | 'changed' | null {
  const { target: { dataStore }, session, elements, held, meshesOf } = context, known = elementStepOf(action[0]);
  const step = known ? (publishedEdit(action[0], session) ? known : null) : stepFrom(action, side, context);
  if (!step || step === 'changed') return step;
  const keyOf = (path: string, name: string) => `${entityForPath(dataStore, path) ?? elements.ids.get(path) ?? step.ids.get(path)}:${name}`;
  const holds = (slot: ElementSlot, wire: unknown): boolean => {
    const key = keyOf(slot.path, slot.name);
    if (!held.has(key)) held.set(key, elements.attributeOf(slot.path, slot.name));
    return sameWire(held.get(key), wire);
  };
  const listOf = (path: string): unknown => {
    const list = childListOf(elements.classOf(path));
    if (!list) return undefined;
    const key = keyOf(path, list);
    if (!held.has(key)) held.set(key, elements.attributeOf(path, list));
    return held.get(key);
  };
  if (!hasSide(step, side, (path) => elements.has(path), holds, (path) => elements.holdersOf(path), listOf)) return 'changed';
  const other: Side = side === 'after' ? 'before' : 'after';
  if (!moveTargetsAvailable(step, other, (path) => elements.canHold(path), (path) => elements.has(path))) return 'changed';
  const leaving = side === 'after' ? step.made : step.gone;
  if (containersHeld(leaving, step, side, context)) return 'changed';
  const meshes = new Map(step.meshes);
  for (const path of [...step.made, ...step.gone]) {
    const shape = meshesOf(step.ids.get(path)!);
    if (shape?.length) meshes.set(path, shape);
  }
  elements.putSide(step, other);
  for (const slot of step.slots) held.set(keyOf(slot.path, slot.name), plainWire(slot[other]));
  const coming = side === 'after' ? step.gone : step.made;
  for (const path of coming) {
    if (!step.lists.has(path)) continue;
    const list = childListOf(elements.classOf(path));
    if (list) held.set(keyOf(path, list), plainWire(step.lists.get(path)));
  }
  const mutation = elementMutation(action[0], { ...step, meshes });
  rememberPublishedEdit(mutation, session);
  return mutation;
}
