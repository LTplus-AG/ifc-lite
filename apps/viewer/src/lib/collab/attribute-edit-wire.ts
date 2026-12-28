/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * How an attribute edited by name goes into the room (#14822).
 *
 * Use the seed's `bsi::ifc::prop::<Name>` key for edits too. References travel
 * as room paths. Refused reference-list edits carry the original text for
 * diagnostics without presenting that text as the slot's new references.
 */

import type { MutablePropertyView, Mutation } from '@ifc-lite/mutations';
import type { IfcDataStore } from '@ifc-lite/parser';
import { encodeRoomAttributeEdit } from './entity-reference-wire';
import {
  attributeNamesForStore, listAttributeSlotsForStore, numberAttributeSlotsForStore,
  referenceAttributeSlotsForStore, referenceOnlyAttributeSlotsForStore,
} from './schema-attribute-names';

const PROPERTY = 'bsi::ifc::prop::';

// A raw #N on the wire belongs to the original STEP file. A path that
// decodes to the identical #N belongs to the room. Track each member by edit
// id because the journal replaces row objects when undo marks change.
const sourceMembers = new WeakMap<MutablePropertyView, Map<string, readonly boolean[]>>();

export function rememberRoomList(view: MutablePropertyView, edit: Mutation, wire: unknown): void {
  const items = Array.isArray(wire) ? wire : typeof wire === 'string' ? referenceList(wire.trim()) : undefined;
  if (!items?.some(item => typeof item === 'string' && item.startsWith('#'))) return;
  const members = sourceMembers.get(view) ?? new Map<string, readonly boolean[]>();
  members.set(edit.id, items.map(item => typeof item === 'string'));
  sourceMembers.set(view, members);
}

export function roomListSourceMembers(view: MutablePropertyView | undefined, row: Mutation): readonly boolean[] | undefined {
  return view && sourceMembers.get(view)?.get(row.id);
}

export interface RoomAttributeEdit {
  key: string;
  value: unknown;
  /** Where older viewers wrote this attribute. Readers prefer it, so it goes with every new value. */
  olderKey?: string;
}

/** A nonempty, flat list, or a single reference. The writer checks
 * whether an empty list or a clear is legal for this particular slot. */
export function referenceList(text: string): string[] | undefined {
  const items = text.startsWith('(') && text.endsWith(')') ? text.slice(1, -1).split(',') : [text];
  if (!items.every(item => /^#\d+$/.test(item.trim()))) return;
  return items.map(item => item.trim().replace(/^#0+(?=\d)/, '#'));
}

// A refusal is an edit for the named writer, never an IFC slot value. A peer
// must establish that the text cannot write this slot before recording it.
const REFUSAL = 'ifc-lite::refusedReferenceList';

function isRefusal(store: IfcDataStore, type: string, index: number, text: string): boolean {
  const list = listAttributeSlotsForStore(store, type)[index];
  const shape = referenceOnlyAttributeSlotsForStore(store, type)[index];
  if (!list || (shape !== 'list' && shape !== 'nonempty-list')) return false;
  if (text === '' || text === '$') return !list.optional;
  if (/^\(\s*\)$/.test(text)) return shape === 'nonempty-list';
  return text !== '*' && referenceList(text) === undefined;
}

export function refusedReferenceListText(store: IfcDataStore, type: string, index: number, value: unknown): string | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value) || !(REFUSAL in value)
    || Object.keys(value).length !== 1 || !Object.hasOwn(value, REFUSAL)) return;
  const text = value[REFUSAL];
  if (typeof text === 'string' && isRefusal(store, type, index, text.trim())) return text;
}

function namedValue(store: IfcDataStore, type: string, name: string, value: unknown): unknown {
  if (typeof value !== 'string') return value;
  const index = attributeNamesForStore(store, type).indexOf(name);
  const list = listAttributeSlotsForStore(store, type)[index];
  if (list) {
    const text = value.trim();
    if (list.optional && (!text || text === '$')) return null;
    // Send references through the existing path encoder, never a string
    // containing the sender's local ids. Keep refusals intact for the writer.
    if (referenceAttributeSlotsForStore(store, type)[index] && type.toUpperCase() !== 'IFCOFFSETCURVEBYDISTANCES') {
      const refs = referenceList(text);
      if (refs) return refs;
      if (isRefusal(store, type, index, text)) return { [REFUSAL]: value };
      if (referenceOnlyAttributeSlotsForStore(store, type)[index] === 'list' && /^\(\s*\)$/.test(text)) return [];
      return value;
    }
    return value;
  }
  if (value === '$') return null;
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
