// SPDX-License-Identifier: MPL-2.0
/* This Source Code Form is subject to the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */
import { RelationshipType, isStoreyLikeSpatialTypeName } from '@ifc-lite/data';
import { iterateEffectiveEntityIds, type MutablePropertyView, type NewEntity } from '@ifc-lite/mutations';
import { resolveEffectiveRelationshipOverlay, type IfcDataStore } from '@ifc-lite/parser';

/** Candidate set combines the immutable source domain, indexed authored refs,
 * and sparse slot/type edits. A queued edit can introduce a reference absent
 * from the authored index, or remove one; callers always read effective slots. */
export function* sourceAssociationCandidates(store: IfcDataStore, view: MutablePropertyView | null, id: number, types: readonly string[]) {
  const seen = new Set<number>();
  for (const entity of iterateEffectiveEntityIds(store, null, types)) {
    seen.add(entity.expressId);
    const type = view?.getEntityTypeMutation(entity.expressId)?.newType ?? entity.type;
    if (!view?.isDeleted(entity.expressId) && types.includes(type.toUpperCase())) yield { expressId: entity.expressId, type };
  }
  if (!view) return;
  for (const candidate of sessionAssociationCandidates(store, view, id, types)) if (!seen.has(candidate.expressId)) yield candidate;
}

/** The part of {@link sourceAssociationCandidates} the session created or edited, without a walk over the file's own relations. */
export function* sessionAssociationCandidates(store: IfcDataStore, view: MutablePropertyView, id: number, types: readonly string[]) {
  const candidates = new Set(Array.from(view.getNewEntitiesReferencing?.(id)
    ?? view.readNewEntities?.() ?? view.getNewEntities(), e => e.expressId));
  for (const entityId of view.getAttributeOverrideEntityIds(types, id)) candidates.add(entityId);
  for (const expressId of candidates) {
    if (view.isDeleted(expressId)) continue;
    const type = view.getEntityTypeMutation(expressId)?.newType ?? view.getNewEntity(expressId)?.type ?? store.getEntity(expressId)?.type;
    if (type && types.includes(type.toUpperCase())) yield { expressId, type };
  }
}

/** Build only the overlay ancestor subgraph needed by effectiveStoreyId.
 * The immutable source graph already indexes its inverse edges. Created
 * relationships use the overlay's maintained reference buckets. The walk goes
 * on above a storey: only one the project holds counts (#14643), and a storey
 * added this session may hang on a relationship that is new as well. */
export function sourceSpatialContext(store: IfcDataStore, view: MutablePropertyView, sourceId: number) {
  const edited = view.getAttributeOverrideEntityIds(['IFCRELCONTAINEDINSPATIALSTRUCTURE', 'IFCRELAGGREGATES', 'IFCRELNESTS']);
  const created = new Map<number, NewEntity>();
  const reader = {
    createdEntities: () => [...created.values()],
    mutatedEntityIds: () => edited,
    namedAttributes: (id: number) => view.getAttributeMutationsForEntity(id).map(({ name, value }) => [name, value] as const),
    positionalAttributes: (id: number) => view.getPositionalMutationsForEntity(id) ?? [],
    entityType: (id: number) => view.getEntityTypeMutation(id)?.newType,
    isDeleted: (id: number) => view.isDeleted(id),
  };
  // Edited creations are also candidates even if their original refs differ.
  for (const id of edited) { const row = view.readNewEntity?.(id) ?? view.getNewEntity(id); if (row) created.set(id, row); }
  // Older views have no reference index. Resolve their complete authored graph
  // once; indexed views keep the narrow ancestor discovery below.
  if (!view.getNewEntitiesReferencing) {
    for (const row of view.readNewEntities?.() ?? view.getNewEntities()) created.set(row.expressId, row);
  }
  const typeName = (id: number) => view.getEntityTypeMutation(id)?.newType ?? view.getNewEntity(id)?.type ?? store.entities.getTypeName(id);
  const queue = [sourceId], visited = new Set(queue);
  let relationships = resolveEffectiveRelationshipOverlay(store, reader);
  for (let cursor = 0; cursor < queue.length; cursor++) {
    const id = queue[cursor], aboveStorey = isStoreyLikeSpatialTypeName(typeName(id));
    let added = false;
    for (const row of view.getNewEntitiesReferencing?.(id) ?? []) {
      const type = row.type.toUpperCase();
      // What a storey contains lies below it, and can be thousands of new relationships.
      if (!(aboveStorey ? type === 'IFCRELAGGREGATES' || type === 'IFCRELNESTS' : type.startsWith('IFCREL')) || created.has(row.expressId)) continue;
      created.set(row.expressId, row); added = true;
    }
    if (added) relationships = resolveEffectiveRelationshipOverlay(store, reader);
    const parents = store.relationships.inverse.getEdges(id, RelationshipType.ContainsElements)
      .concat(store.relationships.inverse.getEdges(id, RelationshipType.Aggregates),
        store.relationships.inverse.getEdges(id, RelationshipType.Nests)).map(edge => edge.target);
    for (const rel of relationships.relationships) {
      if (['IFCRELCONTAINEDINSPATIALSTRUCTURE', 'IFCRELAGGREGATES', 'IFCRELNESTS'].includes(rel.relationshipType.toUpperCase()) && rel.related.includes(id)) parents.push(...rel.relating);
    }
    for (const parent of parents) if (!visited.has(parent) && !view.isDeleted(parent)) { visited.add(parent); queue.push(parent); }
  }
  return { relationships, isDeleted: reader.isDeleted,
    typeName };
}
