/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { IfcDataStore } from '@ifc-lite/parser';
import type { StoreEditor } from '@ifc-lite/mutations';
import { createStyleEntityReader } from './style-entity-reader.js';

/** The descriptive attributes a new piece takes from its source, as the builders name them. */
export interface SplitIdentity { Name?: string; Description?: string; ObjectType?: string; Tag?: string; LongName?: string }

/** The source's attributes as export writes them. A rename is stored by attribute
 * name, which a reader of positional edits alone would miss (#14568). */
export function readSplitSource(store: IfcDataStore, editor: StoreEditor, id: number): { attributes: readonly unknown[]; identity: SplitIdentity } | null {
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
