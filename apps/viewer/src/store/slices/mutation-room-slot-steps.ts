/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * New undo and redo steps for sent edits of a slot of a record, such as a reference or the list of a relationship (#14874).
 *
 * Both sides of the edit are read from its own record, in the form the room holds them: a reference is the path of what
 * it refers to. The step names both in full, with the numbers of the rebuilt model. It is kept only when the room has
 * exactly the side it starts from, and still has all that the values refer to.
 */

import { stepString } from '@ifc-lite/data';
import type { MutablePropertyView, Mutation, NewEntity } from '@ifc-lite/mutations';
import type { IfcDataStore } from '@ifc-lite/parser';
import { refusedReferenceListText, roomAttributeEdit } from '@/lib/collab/attribute-edit-wire.js';
import { decodeRoomAttributeValue, encodeRoomAttributeValue, normalizeStepRealAttribute, referencedExpressIds, withStepReferences } from '@/lib/collab/entity-reference-wire.js';
import { attributeNamesForStore, referenceAttributeSlotsForStore, roomAttributeEntityType, roomSlotAttributeValue } from '@/lib/collab/schema-attribute-names.js';
import { plainName } from '@/lib/collab/sent-edits.js';
import type { ViewerState } from '../index.js';
import type { ModelEditTarget } from './mutation-modelling-records.js';
import { plainWire, sameWire } from './mutation-room-element-replay.js';

export type Side = 'before' | 'after';

/** One edit against the values of the rebuilt model. */
export interface Change {
  /** Whether the model now has what the edit had on this side. */
  holds(side: Side): boolean;
  /** Go on as if the edit had this side in effect, in the values of this rebuild or in those of a later one. */
  put(side: Side, values?: Map<string, unknown>): void;
  step(): Mutation;
}

export interface SlotContext {
  old: MutablePropertyView;
  from: IfcDataStore;
  target: ModelEditTarget;
  session: NonNullable<ViewerState['collabSession']>;
  /** A record added here whose creation was undone, or that was deleted again: the old model does not know it any more. */
  removedOf(id: number): NewEntity | undefined;
}

/** The class of a record of the old model, also of one that is not in it at the moment. */
export function typeIn({ old, from, removedOf }: Pick<SlotContext, 'old' | 'from' | 'removedOf'>, id: number): string {
  const type = roomAttributeEntityType(from, old, id);
  return type === 'Unknown' ? removedOf(id)?.type ?? type : type;
}

/** `held` against an attribute edit as text, null when either is cleared. */
export const sameAttribute = (held: unknown, text: string | null): boolean => held === null || text === null ? held === text
  : typeof held === 'number' ? text.trim() !== '' && Number(text) === held : String(held) === text;

/** The slot an edit writes, by its place in the record; -1 when the class has no such attribute. */
function slotIndex({ attributeName = '' }: Mutation, names: readonly string[]): number {
  if (attributeName[0] !== '@') return names.indexOf(plainName(attributeName));
  const index = Number(attributeName.slice(1));
  return names[index] ? index : -1;
}

/** Whether `slotChange` makes the step: for an edit by place, of a reference, or by name over one by place. */
export function writesSlot(mutation: Mutation, context: Pick<SlotContext, 'old' | 'from' | 'removedOf'>): boolean {
  if (mutation.type === 'UPDATE_POSITIONAL_ATTRIBUTE') return true;
  if (mutation.type !== 'UPDATE_ATTRIBUTE') return false;
  const { from } = context, type = typeIn(context, mutation.entityId);
  return mutation.displacedAttribute !== undefined
    || (referenceAttributeSlotsForStore(from, type)[slotIndex(mutation, attributeNamesForStore(from, type))] ?? false);
}

/** What a slot has on one side of an edit: `wire` in the room, `value` in the model the edit was made in. */
interface SlotValue { wire: unknown; value: unknown }

/** Both sides of the edit, or null when one was no value of the slot or refers to something the room does not have. */
function sidesOf(mutation: Mutation, type: string, index: number, { old, from, removedOf }: SlotContext): Record<Side, SlotValue> | null {
  const { entityId, displacedAttribute: displaced, oldValue, newValue } = mutation;
  const name = attributeNamesForStore(from, type)[index], mayRefer = referenceAttributeSlotsForStore(from, type)[index] ?? false;
  const byPlace = (value: unknown): SlotValue =>
    ({ value, wire: encodeRoomAttributeValue(from, normalizeStepRealAttribute(type, name, value) ?? null, mayRefer) });
  const byName = (value: unknown): SlotValue => {
    const wire = roomAttributeEdit(from, entityId, type, name, value === null ? '$' : value).value;
    return { wire, value: roomSlotAttributeValue(from, type, index, wire) };
  };
  /** What the model had before it was edited here. */
  const unedited = (): SlotValue => {
    const added = old.readNewEntity(entityId) ?? removedOf(entityId), value = (added ?? from.getEntity?.(entityId))?.attributes[index];
    return byPlace(added ? value : value === '$' ? stepString('$') : withStepReferences(value, mayRefer));
  };
  const before = (): SlotValue => {
    if (displaced) return 'name' in displaced ? byName(displaced.value) : byPlace(displaced.value);
    if (mutation.oldValueCleared) return byPlace(null);
    if (oldValue === undefined || oldValue === null || mutation.oldFromFile) return unedited();
    return mutation.type === 'UPDATE_ATTRIBUTE' ? byName(oldValue) : byPlace(oldValue);
  };
  const sides = { before: before(), after: mutation.type === 'UPDATE_ATTRIBUTE' ? byName(newValue) : byPlace(newValue) };
  const known = ({ wire }: SlotValue) => refusedReferenceListText(from, type, index, wire) === undefined && referencedExpressIds(wire, mayRefer).size === 0;
  return known(sides.before) && known(sides.after) ? sides : null;
}

/** What an edit wrote in a slot, as the room holds it before and after; null when it wrote none, or it cannot be told. */
export function slotWires(mutation: Mutation, context: SlotContext): { name: string; before: unknown; after: unknown } | null {
  if (mutation.newValue === undefined || !writesSlot(mutation, context)) return null;
  const type = typeIn(context, mutation.entityId), names = attributeNamesForStore(context.from, type);
  const index = slotIndex(mutation, names), sides = names[index] ? sidesOf(mutation, type, index, context) : null;
  return sides && { name: names[index], before: sides.before.wire, after: sides.after.wire };
}

/** The element a slot is of, as the room has it, or had it when it was taken out here. */
export interface SlotOwner {
  id: number;
  /** The value of an attribute; undefined for an element the room knows nothing of. */
  read: ((name: string) => unknown) | undefined;
  /** It is not in the rebuilt model. */
  absent: boolean;
  /** The number of an element that a value refers to. */
  at(path: string): number | null;
}

/**
 * The change `mutation` makes to a slot of `id`, `changed` when something it refers to is gone, or null when it cannot be
 * told what it changed. `held` are the values of the rebuilt model by element and name, as the steps above leave them.
 */
export function slotChange(mutation: Mutation, { id, read, absent, at }: SlotOwner, held: Map<string, unknown>, context: SlotContext): Change | 'changed' | null {
  const { from, target: { dataStore, view } } = context;
  const type = typeIn(context, mutation.entityId), names = attributeNamesForStore(from, type);
  const index = slotIndex(mutation, names), name = names[index];
  const slot = name === undefined ? -1 : absent ? index : attributeNamesForStore(dataStore, roomAttributeEntityType(dataStore, view, id)).indexOf(name);
  if (slot < 0 || !read || mutation.newValue === undefined) return null;
  const sides = sidesOf(mutation, type, index, context);
  if (!sides) return null;
  const mayRefer = referenceAttributeSlotsForStore(from, type)[index] ?? false;
  const here = ({ wire, value }: SlotValue): { value: unknown } | null => {
    if (!mayRefer) return { value: value ?? null };
    const decoded = decodeRoomAttributeValue(dataStore, wire, at);
    return decoded.ok ? { value: decoded.value ?? null } : null;
  };
  const before = here(sides.before), after = here(sides.after);
  if (!before || !after) return 'changed';
  const key = `${id}:${name}`;
  if (!held.has(key)) held.set(key, read(name));
  return {
    holds: (side) => sameWire(held.get(key), sides[side].wire),
    put: (side, values = held) => { values.set(key, plainWire(sides[side].wire)); },
    step: () => ({
      id: mutation.id, timestamp: mutation.timestamp, modelId: mutation.modelId, type: 'UPDATE_POSITIONAL_ATTRIBUTE', entityId: id, attributeName: `@${slot}`,
      newValue: after.value as Mutation['newValue'], oldValue: before.value as Mutation['oldValue'],
      ...(before.value === null && { oldValueCleared: true as const }),
    }),
  };
}
