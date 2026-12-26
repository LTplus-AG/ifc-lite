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

const SPLIT_PRODUCT_TYPES = new Set([
  'IFCWALL', 'IFCWALLSTANDARDCASE', 'IFCBEAM', 'IFCMEMBER', 'IFCCOLUMN', 'IFCSLAB', 'IFCPLATE', 'IFCSPACE',
]);

/**
 * When a split source has no `Name`, write `null` directly into slot 2 of the
 * newly created product record instead of layering a positional override over
 * the builder's default `'Wall'`/`'Space'` name — so both STEP (`$`) and
 * `IfcxWriter` (omitted `Name`) agree without leaving an extra override (#14568).
 */
export function withSplitClearedName<T>(
  editor: StoreEditor,
  source: { identity: SplitIdentity } | null,
  run: (editor: StoreEditor) => T,
): T {
  if (!source || source.identity.Name !== undefined) return run(editor);
  let patched = false;
  const proxy = new Proxy(editor, {
    get(target, prop, receiver) {
      if (prop === 'addEntity') {
        return (type: string, attributes: Parameters<StoreEditor['addEntity']>[1]) => {
          if (!patched && SPLIT_PRODUCT_TYPES.has(type.toUpperCase()) && attributes.length > 2) {
            patched = true;
            const next = [...attributes];
            next[2] = null;
            return target.addEntity(type, next);
          }
          return target.addEntity(type, attributes);
        };
      }
      const value = Reflect.get(target, prop, receiver);
      return typeof value === 'function' ? value.bind(target) : value;
    },
  });
  return run(proxy);
}
