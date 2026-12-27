/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { MutablePropertyView } from '@ifc-lite/mutations';
import { EntityExtractor, type IfcDataStore } from '@ifc-lite/parser';
import { readEffectiveClassificationSystems } from '@/store/slices/mutationRuntimeBridge.entry';

/** Metadata and native query consumers share one effective classification reader (#7131). */
export function effectiveClassificationSystems(
  store: IfcDataStore,
  view: MutablePropertyView | null | undefined,
): { names: string[]; unresolved: boolean } {
  if (view?.hasPendingChanges()) {
    return readEffectiveClassificationSystems(store, view);
  }
  // Cold/unedited path: read IfcClassification.Name (slot 3) directly without
  // pulling `classification-overlay` / `schema-tables` / `parser-lazy`.
  // @raw-entity-enumeration-ok source classification entities are read directly when no overlay edits exist
  const ids = store.entityIndex?.byType?.get('IFCCLASSIFICATION');
  if (!ids || ids.length === 0) return { names: [], unresolved: false };
  if (!store.source?.length) return { names: [], unresolved: true };
  const extractor = new EntityExtractor(store.source);
  const names = new Set<string>();
  let unresolved = false;
  for (const id of ids) {
    // @raw-entity-enumeration-ok point lookup of each source IfcClassification record's byte span
    const ref = store.entityIndex.byId.get(id);
    if (!ref) continue;
    const entity = extractor.extractEntity(ref);
    if (!entity) { unresolved = true; continue; }
    const name = entity.attributes?.[3];
    if (typeof name === 'string' && name.length > 0) names.add(name);
  }
  return { names: Array.from(names).sort(), unresolved };
}

const CLASSIFICATION_TYPES = new Set(['IFCCLASSIFICATION', 'IFCCLASSIFICATIONREFERENCE', 'IFCRELASSOCIATESCLASSIFICATION', 'IFCRELDEFINESBYTYPE']);

/** Current classification edits, shared by discovery and availability checks (#7131). */
export function hasClassificationEdits(
  store: IfcDataStore | null | undefined,
  view: MutablePropertyView | null | undefined,
): boolean {
  if (!store || !view) return false;
  // Effective changes are current; append-only history would incorrectly
  // report an unavailable edit after undo restored the source value.
  return view.getEffectiveChanges().some(change => {
    // @raw-entity-enumeration-ok Immutable indexed kind identifies a current effective edit when columns are sparse; current classification membership uses the effective reader.
    const types = [store.entities.getTypeName(change.entityId), store.entityIndex.byId.get(change.entityId)?.type, view.getNewEntity(change.entityId)?.type, view.getEntityTypeMutation(change.entityId)?.newType];
    return types.some(type => type !== undefined && CLASSIFICATION_TYPES.has(type.toUpperCase()));
  });
}

/** Missing source membership inputs or edits cannot prove a complete population (#7131). */
export function classificationPopulationUnavailable(
  store: IfcDataStore | null | undefined,
  view: MutablePropertyView | null | undefined,
): boolean {
  return Boolean(store && !store.source?.length && (
    (!store.onDemandClassificationMap && !store.relationships) || hasClassificationEdits(store, view)
  ));
}
