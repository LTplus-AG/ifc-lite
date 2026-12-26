/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** Whether pending edits can change which elements use a material, or their quantities. */

import type { MutablePropertyView } from '@ifc-lite/mutations';
import { getInheritanceChainAcrossSchemas, type IfcDataStore } from '@ifc-lite/parser';

/** Labels of an element, which material usage does not read. */
const OWN_LABELS: ReadonlySet<string> = new Set(['Name', 'Description', 'ObjectType', 'LongName', 'Tag']);
/** Changes of property sets. Material usage reads quantity sets only. */
const PROPERTY_KINDS: ReadonlySet<string> = new Set(['property', 'pset-added', 'pset-deleted']);

/**
 * False only if every pending edit is a property, a property set or a label of
 * an occurrence (`IfcObject`) in the file. Then the material tree and the
 * material totals read the same from the file as from a copy with the edits
 * written in (#15259). Anything else may reach them: a quantity, a class, a
 * relationship, a material or a type, an added or deleted element.
 */
export function editsCanReachMaterials(store: IfcDataStore, view: MutablePropertyView): boolean {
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
    if (!occurrence) return true;
  }
  return view.getEffectiveChanges().some(({ kind }) => kind !== 'attribute' && !PROPERTY_KINDS.has(kind));
}
