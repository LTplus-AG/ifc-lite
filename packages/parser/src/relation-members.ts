/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { strictRef } from './attribute-helpers.js';
import { convertedValues } from './effective-entity-record.js';
import { hasViewAttributeValue, type MetadataReadView } from './effective-metadata-record.js';

type Row = { readonly attributes: readonly unknown[] };

/** The two slots of a type relationship that name entities. */
const MEMBERS = [4, 'RelatedObjects'] as const;
const TYPE = [5, 'RelatingType'] as const;

/**
 * The rule for one member of a type or property relationship (`RelatedObjects`, slot 4),
 * and for the type it assigns (`RelatingType`, slot 5).
 * The on-demand readers of types, property sets and quantities use it, so they agree with
 * each other.
 *
 * A member counts only if it was authored as a positive integer or as `#` and digits. The
 * file quotes a `{ literal }` and writes a `{ typed }` as `IFCINTEGER(12)`; neither is a
 * reference. A real reference read from the file is a number, so `#12` as text from there
 * was quoted. Quoted text that looks like a reference is left out (undefined). Any other
 * value that cannot name an element is null, and the strict reader refuses the row for it.
 */
function memberReader(view: MetadataReadView, id: number, list: readonly unknown[], [slot, name]: typeof MEMBERS | typeof TYPE = MEMBERS): (value: unknown, index: number) => number | null | undefined {
  const converted = convertedValues.get(list);
  let edited: boolean | undefined;
  const fromFile = () => !(edited ??= hasViewAttributeValue(view, id, slot, name));
  // The parser reads IFCINTEGER(12) as its class and its value.
  const typed = list.length === 2 && typeof list[0] === 'string' && /^IFC\w+$/i.test(list[0]) && fromFile();
  return (value, index) => {
    const isText = typeof value === 'string';
    if (!(typed || converted?.has(index) || (isText && fromFile()))) return strictRef(value);
    return isText && /^#\d+$/.test(value) ? undefined : null;
  };
}

/** The elements a relationship names, or null when it has no list or an empty one. A list of
 * nothing but quoted references comes back empty. */
export function relationMembers(view: MetadataReadView, id: number, record: Row): Array<number | null> | null {
  const list = record.attributes[4];
  if (!Array.isArray(list) || list.length === 0) return null;
  return list.map(memberReader(view, id, list)).filter(member => member !== undefined);
}

/** Whether a relationship names `subject`. Builds no list, which matters when it has very many members. */
export function namesMember(view: MetadataReadView, id: number, record: Row, subject: number): boolean {
  const list = record.attributes[4];
  if (!Array.isArray(list)) return false;
  const read = memberReader(view, id, list);
  return list.some((value, index) => read(value, index) === subject);
}

/** The type a type relationship assigns, or null when it names none. A one-item list names
 * its item, as in the parser (#14448). Any other list names no type. */
export function relatingTypeId(view: MetadataReadView, id: number, record: Row): number | null {
  const target = record.attributes[5];
  const list = Array.isArray(target) ? target : [target];
  return list.length === 1 ? memberReader(view, id, list, TYPE)(list[0], 0) ?? null : null;
}
