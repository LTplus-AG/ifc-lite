/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { RelationshipType } from '@ifc-lite/data';
import { extractExactRelatedIds, QUERY_REL_TYPE_MAP, type IfcDataStore } from '@ifc-lite/parser';
import type { EntityData, EntityRef, EntityRelationshipsData } from '../index.js';
import type { PendingOverlay } from './overlay.js';

/** Apply queued relationship creates/deletes and endpoint metadata edits. */
export function foldRelationshipRows(
  result: EntityRelationshipsData,
  pending: PendingOverlay,
  ref: EntityRef,
  entityData: (ref: EntityRef) => EntityData | null,
): EntityRelationshipsData {
  if (pending.deleted.has(ref.expressId)) {
    return { voids: [], fills: [], groups: [], connections: [], relations: [] };
  }
  const seen = new Set<string>();
  const relations = (result.relations ?? []).flatMap((edge) => {
    if (pending.deleted.has(edge.relationshipId) || pending.supersededRelationshipIds.has(edge.relationshipId)
      || pending.deleted.has(edge.entity.id)) return [];
    const target = entityData({ modelId: ref.modelId, expressId: edge.entity.id });
    if (!target) return [];
    const key = `${edge.direction}:${edge.relationshipId}:${edge.entity.id}`;
    if (seen.has(key)) return [];
    seen.add(key);
    // Parsed rows carry the exact subtype (IfcDoorStandardCase); only a queued retype replaces it.
    const type = pending.effectiveType(edge.entity.id) ?? edge.entity.type;
    return [{ ...edge, entity: { id: edge.entity.id, name: target.name || undefined, type } }];
  });
  for (const edge of pending.relationshipEdges(ref.expressId)) {
    const key = `${edge.direction}:${edge.relationshipId}:${edge.targetId}`;
    if (seen.has(key)) continue;
    const target = entityData({ modelId: ref.modelId, expressId: edge.targetId });
    if (!target) continue;
    seen.add(key);
    relations.push({
      relationshipId: edge.relationshipId,
      relationshipType: edge.relationshipType,
      direction: edge.direction,
      entity: { id: edge.targetId, name: target.name || undefined, type: target.type },
    });
  }
  const entities = (types: readonly string[], directions: readonly ('forward' | 'inverse')[]) => relations
    .filter(edge => types.includes(edge.relationshipType.toUpperCase()) && directions.includes(edge.direction))
    .map(edge => edge.entity);
  return {
    voids: entities(['IFCRELVOIDSELEMENT'], ['forward'])
      .filter((entity, index, all) => all.findIndex(other => other.id === entity.id) === index),
    fills: entities(['IFCRELFILLSELEMENT'], ['inverse'])
      .filter((entity, index, all) => all.findIndex(other => other.id === entity.id) === index),
    groups: entities(['IFCRELASSIGNSTOGROUP', 'IFCRELASSIGNSTOGROUPBYFACTOR'], ['inverse'])
      .filter((entity, index, all) => all.findIndex(other => other.id === entity.id) === index),
    connections: entities(['IFCRELCONNECTSPATHELEMENTS'], ['forward', 'inverse'])
      .filter((entity, index, all) => entity.id !== ref.expressId && all.findIndex(other => other.id === entity.id) === index),
    relations,
  };
}

/**
 * Return `IfcRelAggregates` and `IfcRelNests` opposite-end refs in exact
 * declaration order (file scan order followed by overlay creation order),
 * matching `computeCanonicalParent` in `@ifc-lite/parser`.
 */
export function relatedDecompositionRefs(
  store: IfcDataStore,
  pending: PendingOverlay | null,
  ref: EntityRef,
  direction: 'forward' | 'inverse',
): EntityRef[] {
  if (pending?.deleted.has(ref.expressId)) return [];
  const out: number[] = [];
  const seen = new Set<number>();
  const take = (expressId: number): void => {
    if (pending?.deleted.has(expressId) || seen.has(expressId)) return;
    seen.add(expressId);
    out.push(expressId);
  };
  const isDeleted = pending
    ? (id: number) => pending.deleted.has(id) || pending.supersededRelationshipIds.has(id)
    : () => false;
  const graph = direction === 'forward' ? store.relationships?.forward : store.relationships?.inverse;
  if (graph) {
    for (const edge of graph.getEdges(ref.expressId)) {
      if (edge.type !== RelationshipType.Aggregates && edge.type !== RelationshipType.Nests) continue;
      const alive = !isDeleted(edge.relationshipId)
        || (edge.shadowedRelationshipIds?.some((id) => !isDeleted(id)) ?? false);
      if (alive) take(edge.target);
    }
  }
  if (pending) {
    const agg = pending.relationshipEdges(ref.expressId, 'IfcRelAggregates');
    const nests = pending.relationshipEdges(ref.expressId, 'IfcRelNests');
    const hasAgg = agg.some((edge) => edge.direction === direction);
    const hasNests = nests.some((edge) => edge.direction === direction);
    const edges = hasAgg && hasNests
      ? pending.relationshipEdges(ref.expressId)
      : hasAgg ? agg : hasNests ? nests : [];
    for (const edge of edges) {
      if (edge.direction === direction && (edge.relationshipType === 'IfcRelAggregates' || edge.relationshipType === 'IfcRelNests')) {
        take(edge.targetId);
      }
    }
  }
  return out.map((expressId) => ({ modelId: ref.modelId, expressId }));
}

/** Resolve one IFC relationship type with tombstones, retypes, and overlay edges folded in. */
export function relatedEntityRefs(
  store: IfcDataStore,
  pending: PendingOverlay | null,
  ref: EntityRef,
  relType: string,
  direction: 'forward' | 'inverse',
): EntityRef[] {
  const relEnum = QUERY_REL_TYPE_MAP[relType];
  if (relEnum === undefined) return [];
  // A deleted entity relates to nothing (#2014 review).
  if (pending?.deleted.has(ref.expressId)) return [];
  const out: number[] = [];
  const seen = new Set<number>();
  const take = (expressId: number): void => {
    if (pending?.deleted.has(expressId) || seen.has(expressId)) return;
    seen.add(expressId);
    out.push(expressId);
  };
  const isDeleted = pending
    ? (id: number) => pending.deleted.has(id) || pending.supersededRelationshipIds.has(id)
    : () => false;
  for (const id of extractExactRelatedIds(store, ref.expressId, relType, direction, isDeleted)) take(id);
  for (const edge of pending?.relationshipEdges(ref.expressId, relType) ?? []) {
    if (edge.direction === direction) take(edge.targetId);
  }
  return out.map((expressId: number) => ({ modelId: ref.modelId, expressId }));
}
