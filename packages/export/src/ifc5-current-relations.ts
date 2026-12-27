/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { writtenAttributeEdits } from './effective-index-refs.js';
import { flattenRelationshipEdges, type RelationshipType } from '@ifc-lite/data';
import type { MutablePropertyView } from '@ifc-lite/mutations';
import { resolveEffectiveRelationshipOverlay, type IfcDataStore } from '@ifc-lite/parser';

/**
 * The pairs `[relating, related]` of the source's relations of some classes, with the edits of the session where `view`
 * is given. `records` are the classes in capitals, `edges` the same relations in the parsed graph.
 */
export function currentRelations(
  dataStore: IfcDataStore, view: MutablePropertyView | null, records: ReadonlySet<string>, edges: ReadonlySet<RelationshipType>,
): Array<[relating: number, related: number]> {
  const found: Array<[number, number]> = [];
  const add = (relating: number, related: number): void => {
    if (!view?.isDeleted?.(related) && !view?.isDeleted?.(relating)) found.push([relating, related]);
  };
  // A store without its source bytes keeps the relations it was parsed with.
  const readable = dataStore.source.byteLength ? dataStore : { ...dataStore, getEntity: () => null };
  // @raw-entity-enumeration-ok the class in the source; `isRecord` also looks at the one the session gave it
  const sourceType = (id: number): string | undefined => dataStore.entityIndex.byId.get(id)?.type;
  /** Only these relations are resolved: the values of others do not matter here. */
  const isRecord = (id: number, type?: string): boolean =>
    [type, view?.getEntityTypeMutation(id)?.newType].some((name) => records.has(name?.toUpperCase() ?? ''));
  const edited = typeof view?.getNewEntities === 'function' ? resolveEffectiveRelationshipOverlay(readable, {
    createdEntities: () => (view.readNewEntities?.() ?? view.getNewEntities()).filter(({ expressId, type }) => isRecord(expressId, type)),
    mutatedEntityIds: () => [...view.getEditedEntityIds?.() ?? []].filter((id) => isRecord(id, sourceType(id))),
    namedAttributes: (id) => writtenAttributeEdits(view, id,
      view.getEntityTypeMutation(id)?.newType ?? view.getNewEntityType?.(id) ?? sourceType(id) ?? '', dataStore.schemaVersion),
    positionalAttributes: (id) => view.getPositionalMutationsForEntity(id) ?? [],
    entityType: (id) => view.getEntityTypeMutation(id)?.newType,
    isDeleted: (id) => view.isDeleted(id),
  }) : null;
  // The relations of an IFCX file are numbered on their own, so those numbers are no entities.
  // @raw-entity-enumeration-ok asks whether the source has relation records; the edits to them are applied below
  const hasRecords = [...records].some((type) => dataStore.entityIndex.byType.get(type)?.length);
  if (dataStore.relationships) {
    for (const { sourceId, targetId, type, relationshipId } of flattenRelationshipEdges(dataStore.relationships.forward)) {
      if (!edges.has(type)) continue;
      if (hasRecords && (view?.isDeleted?.(relationshipId) || edited?.supersededSourceIds.has(relationshipId))) continue;
      add(sourceId, targetId);
    }
  }
  for (const { relationshipType, relating, related } of edited?.relationships ?? []) {
    if (records.has(relationshipType.toUpperCase())) for (const from of relating) for (const to of related) add(from, to);
  }
  return found;
}
