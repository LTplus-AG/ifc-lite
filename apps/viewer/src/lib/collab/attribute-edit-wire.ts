/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * How an attribute edited by name goes into the room (#14822).
 *
 * The seed writes attributes under `bsi::ifc::prop::<Name>`, and a rebuilt model reads them there and nowhere else. An
 * edit goes to the same place, as the value the seed would write: such an edit is text, with `$` for no value.
 */

import type { IfcDataStore } from '@ifc-lite/parser';
import { encodeRoomAttributeEdit } from './entity-reference-wire';
import { attributeNamesForStore, numberAttributeSlotsForStore } from './schema-attribute-names';

const PROPERTY = 'bsi::ifc::prop::';

export interface RoomAttributeEdit {
  key: string;
  value: unknown;
  /** Where older viewers wrote this attribute. Readers prefer it, so it goes with every new value. */
  olderKey?: string;
}

function namedValue(store: IfcDataStore, type: string, name: string, value: unknown): unknown {
  if (typeof value !== 'string') return value;
  if (value === '$') return null;
  const index = attributeNamesForStore(store, type).indexOf(name);
  const isNumber = index >= 0 && (numberAttributeSlotsForStore(store, type)[index] ?? false);
  return isNumber && value.trim() !== '' && Number.isFinite(Number(value)) ? Number(value) : value;
}

/** `attrName` is a plain attribute name, or a room key, whose value is taken as it is. `type` is the element's class. */
export function roomAttributeEdit(store: IfcDataStore, entityId: number, type: string, attrName: string, value: unknown): RoomAttributeEdit {
  if (attrName.startsWith(PROPERTY)) {
    return { key: attrName, olderKey: attrName.slice(PROPERTY.length), value: encodeRoomAttributeEdit(store, entityId, attrName, value === '$' ? null : value) };
  }
  if (attrName.includes('::')) return { key: attrName, value: encodeRoomAttributeEdit(store, entityId, attrName, value) };
  const own = namedValue(store, type, attrName, value);
  return { key: `${PROPERTY}${attrName}`, olderKey: attrName, value: encodeRoomAttributeEdit(store, entityId, attrName, own) };
}
