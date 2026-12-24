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

const PROPERTY = 'bsi::ifc::prop::';
/** The spelling of an attribute in EXPRESS. IFCX and USD names have a namespace or begin in lower case. */
const ATTRIBUTE_NAME = /^[A-Z][A-Za-z0-9]*$/;

/** Attributes that are text, in which `#51` is just that. */
const TEXT = new Set(['Name', 'Description', 'ObjectType', 'LongName', 'Tag']);
/** Anywhere else it is the record of that number in the sender's file, which says nothing in another model (#14773). */
const isForeignRecord = (name: string, value: string): boolean => !TEXT.has(name) && /^#\d+$/.test(value);

/** The value such an edit stands for: it is text, with `$` for no value. */
function editedValue(text: string, before: unknown): unknown {
  if (text === '$') return null;
  return typeof before === 'number' && text.trim() !== '' && Number.isFinite(Number(text)) ? Number(text) : text;
}

/** The attributes of an entity, with older edits in the place readers look at. `null` is an attribute without a value. */
export function withOlderAttributeEdits(attributes: Record<string, unknown>): Record<string, unknown> {
  if (attributes['bsi::ifc::class'] === undefined) return attributes;
  const edits = Object.keys(attributes).filter((name) => {
    const value = attributes[name];
    return typeof value === 'string' && ATTRIBUTE_NAME.test(name) && !isForeignRecord(name, value);
  });
  if (edits.length === 0) return attributes;
  const current = { ...attributes };
  for (const name of edits) {
    current[PROPERTY + name] = editedValue(current[name] as string, current[PROPERTY + name]);
    delete current[name];
  }
  return current;
}
