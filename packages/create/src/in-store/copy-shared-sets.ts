/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { iterateEffectiveEntityIds, type StoreEditor } from '@ifc-lite/mutations';
import { propertyDefinitionRefsOfValue } from '@ifc-lite/parser';
import { copiedUnits } from './copied-quantity-unit.js';
import type { CopyContext } from './copy-product.js';
import { asRef, refList } from './style-entity-reader.js';

/** Count each non-predefined property set, quantity set and their entries before deduplication. */
const MAX_SHARED_SET_WRITES = 50_000;
// Both public copy paths use runAtomic. Each call forks a fresh draft editor,
// shared by all products and transforms in that call, even on the same live editor.
const writesByEditor = new WeakMap<StoreEditor, number>();

/**
 * Give copies the property and quantity sets of their sources in a model rebuilt from a shared room (#14903).
 *
 * In a file, a copy joins the relationships that give its source these sets. A room has most sets as values on the
 * element, without a relationship or a record, so they are written again for the copy. What this session created or
 * edited is there already (`cloneEffectiveMetadata`), and so is what a relationship of the room brought along.
 */
export function carrySharedSets(ctx: CopyContext, copiedFrom: ReadonlyMap<number, number>): void {
  const { store, editor } = ctx, view = editor.getMutationView();
  if (!store.sharedFile) return;
  let related: ReturnType<typeof relatedSetNames> | undefined;
  for (const [copy, source] of copiedFrom) {
    if (view.getNewEntity(source)) continue;
    const properties = view.getForEntity(source, view.hasPropertyBase?.() === false ? base => store.properties.getForEntity(base) : undefined)
      .filter(set => !set.predefined);
    const quantities = view.getQuantitiesForEntity(source, view.hasQuantityBase?.() === false ? base => store.quantities.getForEntity(base) : undefined);
    if (properties.length + quantities.length === 0) continue;
    related ??= relatedSetNames(ctx, new Set(copiedFrom.values()));
    const presentProperties = new Set([
      ...(related.properties.get(source) ?? []),
      ...view.getForEntity(copy).filter(set => !set.predefined).map(set => set.name),
    ]);
    const presentQuantities = new Set([
      ...(related.quantities.get(source) ?? []),
      ...view.getQuantitiesForEntity(copy).map(set => set.name),
    ]);
    const total = (writesByEditor.get(editor) ?? 0) + properties.reduce((sum, set) => sum + 1 + set.properties.length, 0)
      + quantities.reduce((sum, set) => sum + 1 + set.quantities.length, 0);
    if (total > MAX_SHARED_SET_WRITES) throw new Error(`Copied property and quantity sets exceed ${MAX_SHARED_SET_WRITES} values in one operation`);
    writesByEditor.set(editor, total);
    const units = copiedUnits(store, view, source);
    for (const set of properties) {
      if (presentProperties.has(set.name)) continue;
      presentProperties.add(set.name);
      view.createPropertySet(copy, set.name, set.properties.map(property => ({
        name: property.name, value: property.value, type: property.type, unit: units.property(property),
      })));
      // As `cloneEffectiveMetadata` does: the ordinary writer keeps the declared IFC type of the value.
      for (const property of set.properties) if (property.dataType !== undefined) {
        view.setProperty(copy, set.name, property.name, property.value, property.type, units.property(property), false, property.dataType);
      }
    }
    for (const set of quantities) {
      if (presentQuantities.has(set.name)) continue;
      presentQuantities.add(set.name);
      view.createQuantitySet(copy, set.name, set.quantities.map(quantity => ({
        name: quantity.name, value: quantity.value, quantityType: quantity.type, unit: units.quantity(set, quantity) ?? undefined,
      })));
    }
  }
}

/** The names of the sets that relationships give each of `sources`, split by kind: their copies got those relationships too. */
function relatedSetNames({ store, editor, read }: CopyContext, sources: ReadonlySet<number>): {
  properties: Map<number, Set<string>>;
  quantities: Map<number, Set<string>>;
} {
  const properties = new Map<number, Set<string>>(), quantities = new Map<number, Set<string>>();
  for (const { expressId } of iterateEffectiveEntityIds(store, editor.getMutationView(), ['IFCRELDEFINESBYPROPERTIES'])) {
    const relation = read(expressId)?.attributes;
    const members = refList(relation?.[4]).filter(id => sources.has(id));
    if (members.length === 0) continue;
    for (const definitionId of propertyDefinitionRefsOfValue(relation?.[5], asRef)) {
      const definition = read(definitionId);
      const name = definition?.attributes[2];
      if (typeof name !== 'string') continue;
      const type = definition?.type.toUpperCase();
      const bucket = type === 'IFCELEMENTQUANTITY' ? quantities : type === 'IFCPROPERTYSET' ? properties : null;
      if (!bucket) continue;
      for (const id of members) {
        let names = bucket.get(id);
        if (!names) bucket.set(id, names = new Set<string>());
        names.add(name);
      }
    }
  }
  return { properties, quantities };
}
