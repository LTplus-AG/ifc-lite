/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The quantities of a shared model, written back into the file it was shared from (#14866). A changed quantity is written
 * in the unit of the file, or with its own unit when the file has no known one of that kind. If its type or unit is not
 * known, the change is not written but named: the number would claim the file's unit, or a type guessed from its name.
 */
import type { SlotUnits } from '@ifc-lite/collab';
import type { Quantity, QuantitySet, QuantityType } from '@ifc-lite/data';
import type { Mutation, MutablePropertyView } from '@ifc-lite/mutations';
import type { FileUnit, IfcDataStore } from '@ifc-lite/parser';
import { QUANTITY_TYPE_UNIT } from '@/lib/units/display.js';
import { declarationOf, namedUnitsOf, scaleOfNamedUnit, withNamedUnit } from './quantity-declaration.js';
import { notedQuantity, quantityByNotes, type QuantityNotes } from './room-quantity-types.js';
import { holdsFileUnits, inUnitOfFile, quantityInRoom, roomUnitsOf } from './room-units.js';

const UNKNOWN = 'type or unit not known', SAME_NAME = 'the set or one of its names is there more than once',
  NOT_IN_ROOM = 'not in the room, kept as in the file';

type OmissionReason = typeof UNKNOWN | typeof SAME_NAME | typeof NOT_IN_ROOM;
const reasons = {
  [UNKNOWN]: 'exportWarning.roomUnknown',
  [SAME_NAME]: 'exportWarning.roomAmbiguous',
  [NOT_IN_ROOM]: 'exportWarning.roomMissing',
} as const;

export interface RoomQuantityGroup {
  labelKey: typeof reasons[OmissionReason];
  names: string[];
}

/** One quantity this person edited: as it is now, null when its type or unit is not known, undefined when it is gone. */
interface Edited { sourceId: number; set: string; name: string; quantity: Quantity | null | undefined }

export class RoomExportQuantities {
  /** Why a quantity is not in the file as it is in the room, by element, set and name. */
  private readonly omissions = new Map<string, { sourceId: number; set: string; name: string; reason: OmissionReason }>();
  private readonly edited = new Map<string, Edited>();
  private readonly units: SlotUnits;
  private readonly namedUnits: readonly FileUnit[];

  constructor(private readonly roomStore: IfcDataStore, private readonly file: IfcDataStore, private readonly view: MutablePropertyView) {
    this.units = roomUnitsOf(file) ?? {};
    this.namedUnits = namedUnitsOf(file);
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
      const shared = isShared(inFile, set);
      if (!shared && !inRoom.has(set) && gone.length === originals.size) {
        this.view.deleteQuantitySet(sourceId, set);
        continue;
      }
      for (const { name } of gone) {
        if (shared) this.omit(sourceId, set, name, SAME_NAME);
        else removeQuantity(this.view, sourceId, set, name);
      }
      for (const [name, value] of values) {
        const original = originals.get(name);
        const noted = notes ? quantityByNotes(notes, sourceId, set, { name, value }) : notedQuantity(this.roomStore, roomId, set, { name, value });
        if (original && value === (quantityInRoom(this.roomStore, original, this.units) ?? original.value) && this.sameMeaning(noted, original)) continue;
        if (shared) this.omit(sourceId, set, name, SAME_NAME);
        else this.write(sourceId, set, name, this.known(noted, { name, value }, original));
      }
    }
  }

  /** Note this person's quantity edits on top of the room. Returns the other edits. */
  takeEdits(roomView: MutablePropertyView | undefined, edits: readonly Mutation[], sourceIdOf: ReadonlyMap<number, number>): Mutation[] {
    return edits.filter(({ type, entityId: roomId, psetName: set, propName }) => {
      if (!set || !type.includes('_QUANTITY')) return true;
      const sourceId = sourceIdOf.get(roomId)!, inFile = this.file.getQuantities(sourceId), shared = isShared(inFile, set);
      if (!type.endsWith('_QUANTITY')) {
        // A set is taken away whole. By its name alone that would take every set of the name; a detachment says which one.
        const refused = shared && type === 'DELETE_QUANTITY_SET';
        if (refused) for (const name of membersOf(inFile, set).keys()) this.omit(sourceId, set, name, SAME_NAME);
        if (!shared) for (const [key, each] of this.omissions) if (each.sourceId === sourceId && each.set === set) this.omissions.delete(key);
        return !refused;
      }
      const now = membersOf(roomView!.getQuantitiesForEntity(roomId), set), before = membersOf(this.roomStore.getQuantities(roomId), set);
      for (const name of propName === undefined ? new Set([...now.keys(), ...before.keys()]) : [propName]) {
        if (shared) { this.omit(sourceId, set, name, SAME_NAME); continue; }
        const quantity = now.get(name);
        // One that is new, or was given another type here, is of the type this person chose.
        const known = quantity && before.get(name)?.type === quantity.type
          ? this.known(notedQuantity(this.roomStore, roomId, set, quantity), quantity, membersOf(inFile, set).get(name)) : quantity;
        // A unit named in the edit counts over the one the number had before. Without the one taken away it is in the unit of the file.
        const edit = roomView!.getQuantityMutation(roomId, set, name), unitChanged = quantity?.unit || edit?.unitRemoved;
        const named = quantity && known && withNamedUnit({ ...(unitChanged ? quantity : known), type: known.type }, this.namedUnits, edit?.unitSiScale);
        this.edited.set(keyOf(sourceId, set, name), { sourceId, set, name, quantity: quantity ? named ?? null : undefined });
      }
      return false;
    });
  }

  /** At most three groups, independent of the number of room edits. Call after settle(). */
  groups(): RoomQuantityGroup[] {
    const groups = new Map<OmissionReason, string[]>();
    for (const { sourceId, set, name, reason } of this.omissions.values()) {
      const names = groups.get(reason) ?? [];
      names.push(`#${sourceId} ${set}.${name}`);
      groups.set(reason, names);
    }
    return [...groups].map(([reason, names]) => ({ labelKey: reasons[reason], names }));
  }

  /** Write the edits noted, once all others are applied. Returns every change that is not in the file. */
  settle(): string[] {
    for (const { sourceId, set, name, quantity } of this.edited.values()) {
      if (quantity !== undefined) this.write(sourceId, set, name, quantity);
      else {
        this.omissions.delete(keyOf(sourceId, set, name));
        if (membersOf(this.view.getQuantitiesForEntity(sourceId), set).has(name)) removeQuantity(this.view, sourceId, set, name);
      }
    }
    return [...this.omissions.values()].map(({ sourceId, set, name, reason }) => `#${sourceId} ${set}.${name} (${reason})`);
  }

  /** What a number in the room measures: as the room notes it, else as the file has it. Its name says nothing. */
  private known(noted: Quantity | null | undefined, { name, value }: Pick<Quantity, 'name' | 'value'>, original: Quantity | undefined): Quantity | null {
    if (noted !== undefined || !original) return noted ?? null;
    // The room of an older version has each number in the quantity's own unit.
    if (!holdsFileUnits(this.roomStore)) return { ...original, value };
    return inUnitOfFile(original, this.units) === null ? null : { name, value, type: original.type };
  }

  /** Whether an equal number also measures what it does in the file. It does when the room notes nothing, not when it notes that this is not known. */
  private sameMeaning(noted: Quantity | null | undefined, original: Quantity): boolean {
    if (!noted) return noted === undefined;
    const inRoom = inUnitOfFile(noted, this.units), inFile = inUnitOfFile(original, this.units);
    if (inRoom !== null || inFile !== null) return noted.type === original.type && inRoom === inFile;
    // Neither can be converted, so the units themselves have to be the same.
    return JSON.stringify(declarationOf(noted)) === JSON.stringify(declarationOf(original));
  }

  private write(sourceId: number, set: string, name: string, quantity: Quantity | null): void {
    const value = quantity && !this.unitIsUnknown(quantity.type) ? inUnitOfFile(quantity, this.units) : null;
    const ownUnit = quantity && value === null ? this.writableUnit(quantity) : null;
    if (!quantity || (value === null && ownUnit === null)) this.omit(sourceId, set, name, UNKNOWN);
    else {
      this.view.setQuantity(sourceId, set, name, value ?? quantity.value, quantity.type, ownUnit);
      this.omissions.delete(keyOf(sourceId, set, name));
    }
  }

  /** The quantity's own unit, for a file with no known one of that kind. The export goes by its name, which therefore has to mean this size. */
  private writableUnit({ type, explicitUnit, explicitUnitSiScale }: Quantity): string | null {
    const kind = QUANTITY_TYPE_UNIT[type]?.unitType;
    if (!kind || this.units[kind] || explicitUnit === undefined || explicitUnitSiScale === undefined) return null;
    const scale = scaleOfNamedUnit(explicitUnit, type, this.namedUnits);
    return scale !== undefined && Math.abs(scale / explicitUnitSiScale - 1) < 1e-7 ? explicitUnit : null;
  }

  private unitIsUnknown(type: QuantityType): boolean {
    const kind = QUANTITY_TYPE_UNIT[type]?.unitType;
    return kind !== undefined && (this.units[kind] === null || !Object.values(this.units).some(Boolean));
  }

  private omit(sourceId: number, set: string, name: string, reason: OmissionReason): void {
    this.omissions.set(keyOf(sourceId, set, name), { sourceId, set, name, reason });
  }
}

const keyOf = (sourceId: number, set: string, name: string): string => JSON.stringify([sourceId, set, name]);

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
