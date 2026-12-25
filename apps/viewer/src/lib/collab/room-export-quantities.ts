/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The quantities of a shared model, written back into the file it was shared from (#14866). A changed quantity is written
 * in the unit of the file. If its type or unit is not known, the change is not written but named: the number would claim
 * the file's unit, or a type guessed from its name.
 */
import type { SlotUnits } from '@ifc-lite/collab';
import type { Quantity, QuantitySet, QuantityType } from '@ifc-lite/data';
import type { Mutation, MutablePropertyView } from '@ifc-lite/mutations';
import type { IfcDataStore } from '@ifc-lite/parser';
import { QUANTITY_TYPE_UNIT } from '@/lib/units/display.js';
import { withNamedUnit } from './quantity-declaration.js';
import { notedQuantity, quantityByNotes, type QuantityNotes } from './room-quantity-types.js';
import { holdsFileUnits, inUnitOfFile, quantityInRoom, roomUnitsOf } from './room-units.js';

const UNKNOWN = 'type or unit not known', SAME_NAME = 'the set or one of its names is there more than once',
  NOT_IN_ROOM = 'not in the room, kept as in the file';

/** One quantity this person edited: as it is now, null when its type or unit is not known, undefined when it is gone. */
interface Edited { sourceId: number; set: string; name: string; quantity: Quantity | null | undefined }

export class RoomExportQuantities {
  private readonly omissions = new Set<string>();
  private readonly edited = new Map<string, Edited>();
  private readonly units: SlotUnits;

  constructor(private readonly roomStore: IfcDataStore, private readonly file: IfcDataStore, private readonly view: MutablePropertyView) {
    this.units = roomUnitsOf(file) ?? {};
  }

  /** Take over what the room has for one element. `notes`: read together with it, later than the rebuilt model (#14949). */
  takeRoom(sourceId: number, roomId: number, room: Readonly<Record<string, Readonly<Record<string, number>>>>, notes?: QuantityNotes): void {
    const inRoom = new Map(Object.entries(room)), inFile = this.file.getQuantities(sourceId);
    for (const set of new Set([...inFile.map(({ name }) => name), ...inRoom.keys()])) {
      const originals = membersOf(inFile, set), values = new Map(Object.entries(inRoom.get(set) ?? {}));
      const missing = [...originals.values()].filter(({ name }) => !values.has(name));
      // An earlier version left out what it could not convert, so that is not gone from the room for certain.
      const gone = missing.filter((each) => quantityInRoom(this.roomStore, each, this.units) !== null);
      for (const each of missing) if (!gone.includes(each)) this.omit(sourceId, set, each.name, NOT_IN_ROOM);
      if (!inRoom.has(set) && gone.length === originals.size) {
        this.view.deleteQuantitySet(sourceId, set);
        continue;
      }
      const shared = isShared(inFile, set);
      for (const { name } of gone) {
        if (shared) this.omit(sourceId, set, name, SAME_NAME);
        else removeQuantity(this.view, sourceId, set, name);
      }
      for (const [name, value] of values) {
        const original = originals.get(name);
        const noted = notes ? quantityByNotes(notes, sourceId, set, { name, value }) : notedQuantity(this.roomStore, roomId, set, { name, value });
        if (original && value === (quantityInRoom(this.roomStore, original, this.units) ?? original.value)) continue;
        if (shared) this.omit(sourceId, set, name, SAME_NAME);
        else this.write(sourceId, set, name, this.known(noted, { name, value }, original));
      }
    }
  }

  /** Note this person's quantity edits on top of the room. Returns the other edits. */
  takeEdits(roomView: MutablePropertyView | undefined, edits: readonly Mutation[], sourceIdOf: ReadonlyMap<number, number>): Mutation[] {
    return edits.filter(({ type, entityId: roomId, psetName: set, propName }) => {
      if (!type.endsWith('_QUANTITY') || !set) return true;
      const sourceId = sourceIdOf.get(roomId)!, inFile = this.file.getQuantities(sourceId);
      const now = membersOf(roomView!.getQuantitiesForEntity(roomId), set), before = membersOf(this.roomStore.getQuantities(roomId), set);
      for (const name of propName === undefined ? new Set([...now.keys(), ...before.keys()]) : [propName]) {
        if (isShared(inFile, set)) { this.omit(sourceId, set, name, SAME_NAME); continue; }
        const quantity = now.get(name);
        // One that is new, or was given another type here, is of the type this person chose.
        const known = quantity && before.get(name)?.type === quantity.type
          ? this.known(notedQuantity(this.roomStore, roomId, set, quantity), quantity, membersOf(inFile, set).get(name)) : quantity;
        // A unit named in the edit counts over the one the number had before.
        const named = quantity && known && withNamedUnit({ ...(quantity.unit ? quantity : known), type: known.type });
        this.edited.set(JSON.stringify([sourceId, set, name]), { sourceId, set, name, quantity: quantity ? named ?? null : undefined });
      }
      return false;
    });
  }

  /** Write the edits noted, once all others are applied. Returns every change that is not in the file. */
  settle(): string[] {
    for (const { sourceId, set, name, quantity } of this.edited.values()) {
      if (quantity !== undefined) this.write(sourceId, set, name, quantity);
      else if (membersOf(this.view.getQuantitiesForEntity(sourceId), set).has(name)) removeQuantity(this.view, sourceId, set, name);
    }
    return [...this.omissions];
  }

  /** What a number in the room measures: as the room notes it, else as the file has it. Its name says nothing. */
  private known(noted: Quantity | null | undefined, { name, value }: Pick<Quantity, 'name' | 'value'>, original: Quantity | undefined): Quantity | null {
    if (noted !== undefined || !original) return noted ?? null;
    // The room of an older version has each number in the quantity's own unit.
    if (!holdsFileUnits(this.roomStore)) return { ...original, value };
    return inUnitOfFile(original, this.units) === null ? null : { name, value, type: original.type };
  }

  private write(sourceId: number, set: string, name: string, quantity: Quantity | null): void {
    const value = quantity && !this.unitIsUnknown(quantity.type) ? inUnitOfFile(quantity, this.units) : null;
    if (value === null) this.omit(sourceId, set, name, UNKNOWN);
    else this.view.setQuantity(sourceId, set, name, value, quantity!.type, null);
  }

  private unitIsUnknown(type: QuantityType): boolean {
    const kind = QUANTITY_TYPE_UNIT[type]?.unitType;
    return kind !== undefined && (this.units[kind] === null || !Object.values(this.units).some(Boolean));
  }

  private omit(sourceId: number, set: string, name: string, reason: string): void {
    this.omissions.add(`#${sourceId} ${set}.${name} (${reason})`);
  }
}

/** The members of a set in the file. The room holds sets of one name as one, where the last number of a name wins. */
const membersOf = (sets: readonly QuantitySet[], set: string): Map<string, Quantity> =>
  new Map(sets.flatMap(({ name, quantities }) => name === set ? quantities.map((each) => [each.name, each] as const) : []));

/** Whether the element has several sets of this name, or the set has several quantities of one name. Which one a change is for cannot be said, so none is changed. */
function isShared(sets: readonly QuantitySet[], set: string): boolean {
  const own = sets.filter(({ name }) => name === set);
  return own.length > 1 || own.some(({ quantities }) => new Set(quantities.map(({ name }) => name)).size < quantities.length);
}

/** Take a quantity out of the model. `deleteQuantity` leaves one that an edit added to a set of the file (#14826). */
function removeQuantity(view: MutablePropertyView, entityId: number, set: string, name: string): void {
  if (!view.deleteQuantity(entityId, set, name)) view.removeQuantityMutation(entityId, set, name);
}

/** A line for the export's result that names every quantity that is missing in the file, or none. */
export function omittedQuantitiesWarning(omitted: readonly string[] | undefined): string[] {
  return omitted?.length ? [`${omitted.length} quantity value(s) of the shared model not written: ${omitted.join(', ')}`] : [];
}
