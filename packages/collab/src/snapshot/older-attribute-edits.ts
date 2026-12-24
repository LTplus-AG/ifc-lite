/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Attribute edits as older viewers sent them (#14822).
 *
 * The seed writes an attribute under `bsi::ifc::prop::Name`, where a rebuilt model reads it. Older viewers sent an edit
 * of it under the plain `Name`, which nothing reads. The document does not say which of the two is newer: a Y.Map entry
 * carries no time, and clocks of different clients do not compare. The plain one counts, since only an edit writes it,
 * and a current viewer removes it with every value it writes. So while it is there, no current viewer wrote after it.
 */

import { getAttributeXsdTypes } from '@ifc-lite/data';

const PROPERTY = 'bsi::ifc::prop::';
/** The spelling of an attribute in EXPRESS. IFCX and USD names have a namespace or begin in lower case. */
const ATTRIBUTE_NAME = /^[A-Z][A-Za-z0-9]*$/;

const RECORD = /^#\d+$/;
/** Text in some class or schema, and a reference in another, where the table of types does not tell the two apart. */
const EITHER = new Set(['ElectronicFormat', 'Location', 'Operator', 'Role', 'Usage']);

/** Whether the attribute is text, in which `#51` is just that. */
function isText(attributes: Record<string, unknown>, name: string): boolean {
  const before = attributes[PROPERTY + name];
  if (typeof before === 'string' && !RECORD.test(before)) return true;
  const { code } = attributes['bsi::ifc::class'] as { code?: unknown };
  return typeof code === 'string' && !EITHER.has(name)
    && (['IFC4X3', 'IFC4', 'IFC2X3'] as const).some((schema) => getAttributeXsdTypes(schema, code, name)?.includes('xs:string'));
}

/** Anywhere else it is the record of that number in the sender's file, which says nothing in another model (#14773). */
const isForeignRecord = (attributes: Record<string, unknown>, name: string, value: string): boolean =>
  RECORD.test(value) && !isText(attributes, name);

/** The value such an edit stands for: it is text, with `$` for no value. */
function editedValue(text: string, before: unknown): unknown {
  if (text === '$') return null;
  return typeof before === 'number' && text.trim() !== '' && Number.isFinite(Number(text)) ? Number(text) : text;
}

/** The attributes of an entity, with older edits in the place readers look at. `null` is an attribute without a value. */
export function withOlderAttributeEdits(attributes: Record<string, unknown>): Record<string, unknown> {
  if (!attributes['bsi::ifc::class']) return attributes;
  const edits = Object.keys(attributes).filter((name) => {
    const value = attributes[name];
    return typeof value === 'string' && ATTRIBUTE_NAME.test(name) && !isForeignRecord(attributes, name, value);
  });
  if (edits.length === 0) return attributes;
  const current = { ...attributes };
  for (const name of edits) {
    current[PROPERTY + name] = editedValue(current[name] as string, current[PROPERTY + name]);
    delete current[name];
  }
  return current;
}
