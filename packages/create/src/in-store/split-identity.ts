/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { IfcDataStore } from '@ifc-lite/parser';
import type { IfcAttributeValue, StoreEditor } from '@ifc-lite/mutations';
import { createStyleEntityReader } from './style-entity-reader.js';

/** The descriptive attributes a new piece takes from its source, as the builders name them. */
export interface SplitIdentity { Name?: string; Description?: string; ObjectType?: string; Tag?: string; LongName?: string }

export interface SplitSource { attributes: readonly unknown[]; identity: SplitIdentity }

/** The source's attributes as export writes them. A rename is stored by attribute
 * name, which a reader of positional edits alone would miss (#14568). */
export function readSplitSource(store: IfcDataStore, editor: StoreEditor, id: number): SplitSource | null {
  const source = createStyleEntityReader(store, editor, 'exported')(id);
  if (!source) return null;
  const { type, attributes } = source, identity: SplitIdentity = {};
  // The eighth attribute of a space is its LongName; every other split element has its Tag there.
  const slots = [['Name', 2], ['Description', 3], ['ObjectType', 4], [type.toUpperCase() === 'IFCSPACE' ? 'LongName' : 'Tag', 7]] as const;
  for (const [name, index] of slots) {
    const value = attributes[index];
    if (typeof value === 'string') identity[name] = value;
  }
  return { attributes, identity };
}

/** The first attribute after the ones every element has: PredefinedType, or the CompositionType of a space. */
const FIRST_CLASS_ATTRIBUTE = 8;

/**
 * Give a new piece of the source's class what its builder decided on its own
 * (#14891): the attributes of the class, such as PredefinedType, and a name when
 * the source has none.
 */
export function carryClassAttributes(editor: StoreEditor, { attributes, identity }: SplitSource, addedId: number): void {
  if (identity.Name === undefined) editor.setPositionalAttribute(addedId, 2, null);
  attributes.slice(FIRST_CLASS_ATTRIBUTE).forEach((value, i) => {
    editor.setPositionalAttribute(addedId, FIRST_CLASS_ATTRIBUTE + i, (value ?? null) as IfcAttributeValue);
  });
}
