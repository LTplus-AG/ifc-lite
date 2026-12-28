/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { IfcDataStore } from '@ifc-lite/parser';
import type { IfcAttributeValue, StoreEditor } from '@ifc-lite/mutations';
import { SPLITTABLE_ENTITY_TYPES } from './edit/split-target.js';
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
 * Run `build` with a `StoreEditor` view whose `addEntity` writes `source`'s
 * cleared Name (when absent) and class-specific attributes (slots 8+, such as
 * `PredefinedType`, `ShapeType`, or `IfcSpace`'s `CompositionType` /
 * `InteriorOrExteriorSpace` / `ElevationWithFlooring`) directly into the new
 * product's creation record instead of layering positional overrides on top
 * that would shadow a later `setEntityType` or named edit (#14891).
 */
export function withSplitProductAttributes<T>(
  editor: StoreEditor,
  source: SplitSource | null,
  build: (editor: StoreEditor) => T,
): T {
  if (!source) return build(editor);
  let applied = false;
  const patched = new Proxy(editor, {
    get(target, prop) {
      if (prop === 'addEntity') {
        return (type: string, attributes: IfcAttributeValue[]) => {
          if (!applied && SPLITTABLE_ENTITY_TYPES.has(type.toUpperCase())) {
            applied = true;
            const next = [...attributes];
            if (source.identity.Name === undefined) next[2] = null;
            source.attributes.slice(FIRST_CLASS_ATTRIBUTE).forEach((value, i) => {
              next[FIRST_CLASS_ATTRIBUTE + i] = (value ?? null) as IfcAttributeValue;
            });
            return target.addEntity(type, next);
          }
          return target.addEntity(type, attributes);
        };
      }
      const value = Reflect.get(target, prop, target);
      return typeof value === 'function' ? value.bind(target) : value;
    },
  });
  return build(patched);
}
