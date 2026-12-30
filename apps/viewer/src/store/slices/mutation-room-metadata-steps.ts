/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * New undo and redo steps for sent properties, quantities, their sets, and renames (#14874).
 *
 * What such an edit left and what it replaced depends on the overlay rows of the old model, so it is not read from the
 * record: the edit is replayed on a copy of the old view, and both sides are read there as the room holds them. The new
 * step names both in full. It is then tried on a copy of the rebuilt view, and kept only when it starts from what the
 * room has now and ends at exactly the other side.
 */

import type { PropertyValueType, QuantityType } from '@ifc-lite/data';
import { replayPropertyMutation, replayQuantityMutation, type MutablePropertyView, type Mutation, type SetOverlaySnapshot } from '@ifc-lite/mutations';
import type { IfcDataStore } from '@ifc-lite/parser';
import { declaredInRoom, RoomSetReader, sameMembers, type RoomMember, type RoomMembers } from '@/lib/collab/room-set-values.js';
import type { ModelEditTarget } from './mutation-modelling-records.js';
import { restoreHistoryOverlay, undoPropertyEdit } from './mutation-property-undo.js';
import { deleteQuantityAgain } from './mutation-quantity-alone.js';

type Side = 'before' | 'after';
type Sides = Record<Side, RoomMembers>;
type Kind = 'property' | 'quantity';
/** `changed`: someone else changed the value. Null: there is no step for this edit. */
export type MetadataStep = Mutation | 'changed' | null;
/** The types a property was sent with. The view may show another: it goes on with the type of the file. */
export type SentTypes = Partial<Record<Side, { type: PropertyValueType; dataType?: string }>>;

/** A set taken out by its record, which the rebuilt model does not have, is not among them. */
const REPLAYED: ReadonlySet<Mutation['type']> = new Set([
  'CREATE_PROPERTY', 'UPDATE_PROPERTY', 'DELETE_PROPERTY', 'CREATE_PROPERTY_SET', 'DELETE_PROPERTY_SET',
  'CREATE_QUANTITY', 'UPDATE_QUANTITY', 'DELETE_QUANTITY', 'DELETE_QUANTITY_SET',
]);

function replay(view: MutablePropertyView, mutation: Mutation, direction: 'undo' | 'redo'): void {
  const { type, entityId, psetName, propName, setOverlay } = mutation;
  if (setOverlay) restoreHistoryOverlay(view, setOverlay[direction === 'undo' ? 'before' : 'after'], propName);
  else if (type === 'DELETE_QUANTITY' && direction === 'redo') deleteQuantityAgain(view, entityId, psetName!, propName!);
  else if (type.includes('QUANTITY')) replayQuantityMutation(view, mutation, direction, true);
  else if (direction === 'undo') undoPropertyEdit(view, mutation);
  else replayPropertyMutation(view, mutation, 'redo', true);
}

const sharedFields = ({ id, timestamp, modelId, psetName, propName }: Mutation, entityId: number) => ({ id, timestamp, modelId, entityId, psetName, propName });
const verbOf = (before: RoomMember | undefined, after: RoomMember | undefined) => !before ? 'CREATE' : after ? 'UPDATE' : 'DELETE';

function propertyStep(mutation: Mutation, entityId: number, before: RoomMember | undefined, after: RoomMember | undefined): Mutation {
  const now = (after ?? before)!;
  return {
    ...sharedFields(mutation, entityId), type: `${verbOf(before, after)}_PROPERTY`,
    newValue: after?.value ?? null, valueType: now.type as PropertyValueType, dataType: now.declared ?? undefined, unit: now.unit,
    ...(after && before?.unit !== undefined && after.unit === undefined && { unitRemoved: true as const }),
    oldValue: before?.value ?? null, oldUnit: before?.unit ?? null,
    ...(before && { oldValueType: before.type as PropertyValueType, oldDataType: before.declared ?? undefined }),
  };
}

function quantityStep(mutation: Mutation, entityId: number, before: RoomMember | undefined, after: RoomMember | undefined): Mutation {
  return {
    ...sharedFields(mutation, entityId), type: `${verbOf(before, after)}_QUANTITY`,
    newValue: after?.value ?? null, quantityType: after?.type, unit: after?.unit, unitSiScale: after?.unitSiScale, unitRemoved: after !== undefined && after.unit === undefined,
    oldValue: before?.value ?? null, oldQuantityType: before?.type, oldUnit: before?.unit ?? null, oldUnitSiScale: before?.unitSiScale,
    // The rebuilt model has the new quantity in its data, so taking the edit away would not remove it.
    ...(!before && { oldDeleted: true as const }),
  };
}

const memberOnly = (members: RoomMembers, name: string): RoomMembers => {
  const member = members.get(name);
  return new Map(member ? [[name, member]] : []);
};

const withMember = (members: RoomMembers, name: string, member: RoomMember | undefined): RoomMembers => {
  const next = new Map(members);
  if (member) next.set(name, member);
  else next.delete(name);
  return next;
};

/** Only a change to an existing property needs to hide the base unit. Creation and deletion replay one member. */
const togglesPropertyUnit = (kind: Kind, name: string | undefined, sides: Sides): boolean => {
  if (kind !== 'property' || name === undefined) return false;
  const before = sides.before.get(name), after = sides.after.get(name);
  if (!before || !after) return false;
  return (before.unit === undefined) !== (after.unit === undefined);
};

/** The steps of one stack, asked for from its top. */
export class MetadataSteps {
  private copies: { old: MutablePropertyView; now: MutablePropertyView; before: RoomSetReader; room: RoomSetReader } | undefined;
  constructor(private readonly old: MutablePropertyView, private readonly from: IfcDataStore, private readonly target: ModelEditTarget) {}

  /** Most stacks have no such step, and need no copies. */
  private open() {
    if (!this.copies) {
      const old = this.old.snapshotForInspection(), now = this.target.view.snapshotForInspection();
      this.copies = { old, now, before: new RoomSetReader(old, this.from), room: new RoomSetReader(now, this.target.dataStore) };
    }
    return this.copies;
  }

  /** The step of `mutation` on `entityId`, which now has `side` in effect. Goes on past it. `types`: for a single property.
   * `absent`: the element is not there now and comes back with this side, so there is nothing to compare with.
   * `priorTypes`: panel-written property types in effect before a whole-set edit ran. */
  step(
    mutation: Mutation,
    entityId: number,
    side: Side,
    types?: SentTypes,
    absent = false,
    priorTypes?: ReadonlyMap<string, { type: PropertyValueType; dataType?: string }>,
  ): MetadataStep {
    const { type, psetName: set, propName } = mutation;
    if (!set || !REPLAYED.has(type) || mutation.setGlobalId || mutation.besidePredefined) return null;
    const { now, room } = this.open(), kind: Kind = type.includes('QUANTITY') ? 'quantity' : 'property';
    const sides = this.sidesOf(mutation, kind, set, side, types, priorTypes), held = room.read(kind, entityId, set);
    if (!sides || !held) return null;
    const other = side === 'after' ? 'before' : 'after';
    const read = (members: RoomMembers) => propName === undefined ? members : memberOnly(members, propName);
    if (!absent && !sameMembers(read(held), sides[side])) return 'changed';
    if ([...sides.before.values(), ...sides.after.values()].some(({ unknownUnit }) => unknownUnit)) return null;
    const step = propName === undefined
      ? this.wholeSet(mutation, entityId, kind, set, sides)
      : !absent && togglesPropertyUnit(kind, propName, sides)
        ? this.wholeSet(mutation, entityId, kind, set, {
          before: withMember(held, propName, sides.before.get(propName)),
          after: withMember(held, propName, sides.after.get(propName)),
        })
        : this.member(mutation, entityId, kind, propName, sides);
    if (!step) return null;
    const reaches = (next: Side) => {
      replay(now, step, next === 'before' ? 'undo' : 'redo');
      const left = room.read(kind, entityId, set);
      return left !== null && sameMembers(read(left), sides[next]);
    };
    // There, back again, and there to stay: the step is for undo and for redo.
    return reaches(other) && reaches(side) && reaches(other) ? step : null;
  }

  /** What the edit left and what it replaced, both from its own record, whatever others did since. */
  private sidesOf(
    mutation: Mutation,
    kind: Kind,
    set: string,
    side: Side,
    types?: SentTypes,
    priorTypes?: ReadonlyMap<string, { type: PropertyValueType; dataType?: string }>,
  ): Sides | null {
    const { old, before: reader } = this.open(), { entityId, propName } = mutation;
    const read = (of: Side) => {
      const members = reader.read(kind, entityId, set);
      if (!members) return members;
      if (propName === undefined) {
        if (of !== 'before' || !priorTypes?.size) return members;
        const patched = new Map(members);
        for (const [name, sent] of priorTypes) {
          const member = patched.get(name);
          if (member) patched.set(name, { ...member, type: sent.type, declared: declaredInRoom(member.value, sent.type, sent.dataType) });
        }
        return patched;
      }
      const member = members.get(propName), sent = types?.[of];
      if (!member || !sent) return memberOnly(members, propName);
      return new Map([[propName, { ...member, type: sent.type, declared: declaredInRoom(member.value, sent.type, sent.dataType) }]]);
    };
    replay(old, mutation, 'redo');
    const after = read('after');
    replay(old, mutation, 'undo');
    const before = read('before');
    if (side === 'before') replay(old, mutation, 'redo');
    return before && after && { before, after };
  }

  private member(mutation: Mutation, entityId: number, kind: Kind, name: string, sides: Sides): Mutation | null {
    const before = sides.before.get(name), after = sides.after.get(name);
    if (!before && !after) return null;
    return (kind === 'property' ? propertyStep : quantityStep)(mutation, entityId, before, after);
  }

  /** A whole set is put back by the rows it has in the edit view. They are made on the copy, which then has its own again. */
  private wholeSet(mutation: Mutation, entityId: number, kind: Kind, set: string, sides: Sides): Mutation {
    const { now, room } = this.copies!, held = room.read(kind, entityId, set);
    const cleared = (kind === 'property' ? now.deletePropertySet(entityId, set) : now.deleteQuantitySet(entityId, set)).setOverlay!;
    const rowsOf = (members: RoomMembers): SetOverlaySnapshot => {
      if (held && sameMembers(held, members)) return cleared.before;
      if (members.size === 0) return cleared.after;
      const rows = [...members].map(([name, member]) => ({ name, ...member }));
      return (kind === 'property'
        ? now.createPropertySet(entityId, set, rows.map(({ name, value, type, declared, unit }) => ({ name, value, type: type as PropertyValueType, dataType: declared ?? undefined, unit })))
        : now.createQuantitySet(entityId, set, rows.map(({ name, value, type, unit }) => ({ name, value: Number(value), quantityType: type as QuantityType, unit })))).setOverlay!.after;
    };
    const setOverlay = { before: rowsOf(sides.before), after: rowsOf(sides.after) };
    now.restoreSetOverlay(cleared.before);
    const { setExpressId: _record, renamedPath: _path, propertyRename: _rename, renameRemoval: _removal, rows: _rows, ...edit } = mutation;
    return { ...edit, entityId, setOverlay };
  }
}
