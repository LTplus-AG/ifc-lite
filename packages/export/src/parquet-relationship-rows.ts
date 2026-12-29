/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { writtenAttributeEdits } from './effective-index-refs.js';
import { flattenRelationshipEdges, relationshipTypeName } from '@ifc-lite/data';
import type { MutablePropertyView } from '@ifc-lite/mutations';
import { resolveEffectiveRelationshipOverlay, type EffectiveRelationshipOverlay, type IfcDataStore } from '@ifc-lite/parser';
import type { EffectiveEntityIndex } from './effective-index.js';

/** The relationships this session created or changed, as the relationship and spatial tables read them. */
export function parquetRelationshipOverlay(
  store: IfcDataStore,
  view: MutablePropertyView,
  effective: EffectiveEntityIndex | null,
): EffectiveRelationshipOverlay {
  return resolveEffectiveRelationshipOverlay(store, {
    createdEntities: () => view.readNewEntities?.() ?? view.getNewEntities(),
    mutatedEntityIds: () => {
      const ids = new Set<number>([
        ...view.getTypeMutations().keys(),
        ...view.getAttributeMutationsByEntity().keys(),
      ]);
      // Positional edits may deliberately skip undo history. Ask the live
      // overlay for each effective IfcRel record rather than replaying history.
      for (const [type, relationIds] of effective?.byType ?? []) {
        if (!type.startsWith('IFCREL')) continue;
        for (const id of relationIds) {
          if (view.getPositionalMutationsForEntity(id)?.size) ids.add(id);
        }
      }
      return [...ids].filter(id => !view.isDeleted(id));
    },
    namedAttributes: id => writtenAttributeEdits(view, id,
      effective?.typeOf(id) ?? view.getEntityTypeMutation(id)?.newType ?? view.getNewEntityType?.(id) ?? store.entities.getTypeName(id), store.schemaVersion),
    positionalAttributes: id => view.getPositionalMutationsForEntity(id) ?? [],
    entityType: id => view.getEntityTypeMutation(id)?.newType,
    isDeleted: id => view.isDeleted(id),
  });
}

/** The four columns of the BOS relationship table, one row per relationship edge. */
export function parquetRelationshipRows(
  store: IfcDataStore,
  view: MutablePropertyView | null,
  effective: EffectiveEntityIndex | null,
  overlay: EffectiveRelationshipOverlay | null = view && parquetRelationshipOverlay(store, view, effective),
): { SourceId: number[]; TargetId: number[]; RelType: string[]; RelId: number[] } {
  const rows = { SourceId: [] as number[], TargetId: [] as number[], RelType: [] as string[], RelId: [] as number[] };
  const add = (source: number, target: number, type: string, relation: number): void => {
    if (effective && (effective.isDeleted(source) || effective.isDeleted(target) || effective.isDeleted(relation))) return;
    rows.SourceId.push(source);
    rows.TargetId.push(target);
    rows.RelType.push(type);
    rows.RelId.push(relation);
  };

  // The parsed graph preserves distinct IfcRel records that name the same
  // endpoints. Suppress only records whose effective payload was rebuilt.
  for (const edge of flattenRelationshipEdges(store.relationships.forward)) {
    if (overlay?.supersededSourceIds.has(edge.relationshipId)) continue;
    add(edge.sourceId, edge.targetId, relationshipTypeName(edge.type), edge.relationshipId);
  }
  for (const relation of overlay?.relationships ?? []) {
    for (const source of relation.relating) {
      for (const target of relation.related) {
        add(source, target, relation.relationshipType, relation.relationshipId);
      }
    }
  }
  return rows;
}
