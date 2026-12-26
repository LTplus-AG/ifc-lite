/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** Whether pending edits can change which elements use a material, or their quantities. */

import { MutablePropertyView } from '@ifc-lite/mutations';
import { getInheritanceChainAcrossSchemas, type IfcDataStore } from '@ifc-lite/parser';
import { mutationViewBaseStore, rebindConfiguredMutationView } from '@/utils/mutation-view-hooks';

/** Labels of an element, which material usage does not read. */
const OWN_LABELS: ReadonlySet<string> = new Set(['Name', 'Description', 'ObjectType', 'LongName', 'Tag']);

/** A view without edits per model. Kept, because it holds the records it has read (#15357). */
const uneditedViews = new WeakMap<IfcDataStore, MutablePropertyView>();

function uneditedView(store: IfcDataStore): MutablePropertyView {
  let view = uneditedViews.get(store);
  if (!view) {
    view = new MutablePropertyView(store.properties ?? null, 'material-edits');
    rebindConfiguredMutationView(view, store);
    uneditedViews.set(store, view);
  }
  return view;
}

/**
 * False only if every pending edit is a property, a property set or a label of
 * an occurrence (`IfcObject`) in the file. Then the material tree and the
 * material totals read the same from the file as from a copy with the edits
 * written in (#15259). Anything else may reach them: a quantity, a class, a
 * relationship, a material or a type, an added or deleted element.
 *
 * Quantities are compared as read, with their kind and unit: the list of
 * changes leaves out an edit that keeps the number (`12 m³` to `12 kg`).
 */
export function editsCanReachMaterials(store: IfcDataStore, view: MutablePropertyView): boolean {
  if (mutationViewBaseStore(view) !== store) return true;
  const unedited = uneditedView(store);
  const quantities = (from: MutablePropertyView, id: number) => JSON.stringify(from.getQuantitiesForEntity(id));
  const sameQuantities = (id: number): boolean => {
    try {
      return quantities(view, id) === quantities(unedited, id);
    } catch {
      // swallow-ok: quantities that cannot be read cannot be compared; the copy reads and reports them as always
      return false;
    }
  };
  const occurrences = new Map<string, boolean>();
  for (const id of view.getEditedEntityIds()) {
    if (view.hasNewEntity(id) || view.isDeleted(id) || view.getEntityTypeMutation(id) || view.getEntityAlias(id) !== null
      || view.getPositionalMutationsForEntity(id) !== null
      || view.getAttributeMutationsForEntity(id).some(({ name }) => !OWN_LABELS.has(name))) return true;
    // @raw-entity-enumeration-ok the class in the file; created, deleted and retyped ids returned above
    const type = store.entityIndex.byId.get(id)?.type;
    if (!type) return true;
    let occurrence = occurrences.get(type);
    if (occurrence === undefined) occurrences.set(type, occurrence = getInheritanceChainAcrossSchemas(type).includes('IfcObject'));
    if (!occurrence || !sameQuantities(id)) return true;
  }
  return false;
}
