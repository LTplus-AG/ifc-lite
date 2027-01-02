/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The members of a property or quantity set as the room holds them (#14874): with the declared type and the unit, a
 * quantity in the unit of its file, and a list as its text. A model that was built again from the room gives the same as
 * the one that sent the values, so the two can be compared, and values of one written into the other.
 */

import { PropertyValueType, type Property, type Quantity } from '@ifc-lite/data';
import { validatePropertyDataType } from '@ifc-lite/export';
import type { MutablePropertyView } from '@ifc-lite/mutations';
import type { FileUnit, IfcDataStore } from '@ifc-lite/parser';
import type { SlotUnits } from '@ifc-lite/collab';
import { namedUnitsOf } from './quantity-declaration.js';
import { normalizedUnit, PROPERTY_TYPE_NAMES, quantityForRoom, toScalar } from './quantity-set-send.js';
import { roomUnitsOf } from './room-units.js';

export interface RoomMember {
  value: string | number | boolean | null;
  /** The `PropertyValueType` or `QuantityType`. */
  type: number;
  /** The IFC type the room declares. */
  declared: string | null;
  unit?: string;
  unitSiScale?: number;
  /** The room says that the unit is not known, so the value cannot be written again as it was. */
  unknownUnit?: true;
}
export type RoomMembers = ReadonlyMap<string, RoomMember>;

const sameMember = (a: RoomMember | undefined, b: RoomMember | undefined): boolean => a === undefined || b === undefined ? a === b
  : a.value === b.value && a.declared?.toUpperCase() === b.declared?.toUpperCase()
    && a.unit === b.unit && a.unitSiScale === b.unitSiScale && a.unknownUnit === b.unknownUnit;

export const sameMembers = (a: RoomMembers, b: RoomMembers): boolean => a.size === b.size && [...a].every(([name, member]) => sameMember(member, b.get(name)));

/** The IFC type a value is sent with. One that does not fit its type is in the room all the same, so it is not refused. */
export function declaredInRoom(value: RoomMember['value'], type: number, dataType: string | undefined): string {
  if (dataType === undefined) return PROPERTY_TYPE_NAMES[type] ?? 'IfcLabel';
  try { return validatePropertyDataType(value, dataType).dataType; }
  catch { return dataType; }
}

function propertyInRoom({ value, type, dataType, unit }: Property): RoomMember {
  const scalar = toScalar(value), named = normalizedUnit(unit);
  return {
    value: scalar, type: type === PropertyValueType.List ? PropertyValueType.Text : type,
    declared: declaredInRoom(scalar, type, dataType),
    ...(named !== undefined && { unit: named }),
  };
}

/** Reads sets of one model. The units of its file are looked up once, and only for a quantity. */
export class RoomSetReader {
  private units: { slot: SlotUnits | undefined; named: readonly FileUnit[] } | undefined;
  constructor(private readonly view: MutablePropertyView, private readonly store: IfcDataStore) {}

  /** Null for a set that no edit can write. Of several members with one name the room has the first. */
  read(kind: 'property' | 'quantity', entityId: number, set: string): RoomMembers | null {
    const members = new Map<string, RoomMember>();
    if (kind === 'property') {
      const sets = this.view.getForEntity(entityId).filter(({ name }) => name === set);
      if (sets.some(({ predefined }) => predefined)) return null;
      for (const property of sets.flatMap(({ properties }) => properties)) {
        if (property.value !== undefined && !members.has(property.name)) members.set(property.name, propertyInRoom(property));
      }
      return members;
    }
    for (const { quantities } of this.view.getQuantitiesForEntity(entityId).filter(({ name }) => name === set)) {
      for (const quantity of quantities) if (!members.has(quantity.name)) members.set(quantity.name, this.quantityInRoom(entityId, set, quantity));
    }
    return members;
  }

  private quantityInRoom(entityId: number, set: string, quantity: Quantity): RoomMember {
    const { slot, named } = this.units ??= { slot: roomUnitsOf(this.store), named: namedUnitsOf(this.store) };
    const { roomValue, declaration: { type, unit } } = quantityForRoom(quantity, slot, named, this.view.getQuantityMutation(entityId, set, quantity.name)?.unitSiScale);
    return {
      value: roomValue, type: quantity.type, declared: type,
      ...(unit ? { unit: unit.symbol, unitSiScale: unit.siScale } : unit === null && { unknownUnit: true as const }),
    };
  }
}
